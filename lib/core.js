/**
 * dsh-session-delete-lead — 删除引擎（纯 Node，不依赖 DSH 运行时）
 *
 * 这一层只认路径与 JSON，不 import 任何 cordis / DSH 模块，
 * 因此可以在宿主机上用 `node --test` 直接验证，也让适配层保持极薄。
 *
 * 一条会话在磁盘上的痕迹：
 *   1. <home>/sessions/<工作区 slug>/session-<id>/        会话正文
 *   2. <home>/storages/session_projcache/sessions/<id>.json  逐条投影缓存（当前布局）
 *   3. <home>/storages/session_projcache.json                旧版聚合投影缓存（遗留）
 *   4. <home>/storages/workspace.json 的 archived/pinned 集合  登记表中的悬挂 id
 *
 * 1、2 由 `removePayload` 删除；3、4 只会被本文件里的 prune* 摘掉对应的那一个键，
 * 且写入一律走「临时文件 + rename」，保证读到的永远是完整文档。
 */
import { copyFile, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 会话 id 的严格形状；只接受这一个形状，绝不接受路径片段。 */
export const SESSION_ID_PATTERN = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 校验并取出会话 id。
 * @param value - 裸 id 字符串，或 `{ sessionId }`（typert 的 direct 调用按值传入裸字符串）。
 */
export function parseSessionId(value) {
  const id = typeof value === 'string' ? value : value?.sessionId
  if (typeof id !== 'string' || !SESSION_ID_PATTERN.test(id))
    throw new Error('会话 id 不合法：期望形如 session-<uuid> 的标识，本次未做任何删除。')
  return id
}

/** DSH_HOME 优先，缺省回落到 ~/.dsh。 */
export function resolveDshHome(env = process.env) {
  const configured = env.DSH_HOME
  return configured !== undefined && configured.length > 0 ? configured : join(homedir(), '.dsh')
}

export function sessionsRoot(home) { return join(home, 'sessions') }
export function projectionRecordPath(home, sessionId) {
  return join(home, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
}
export function legacyProjectionPath(home) { return join(home, 'storages', 'session_projcache.json') }
export function workspaceRegistryPath(home) { return join(home, 'storages', 'workspace.json') }

async function exists(path) {
  try { await stat(path); return true } catch { return false }
}

/** 列出这条会话在磁盘上出现的所有工作区目录（同一 id 理论上只在一处，但不假设）。 */
export async function listSessionDirs(home, sessionId) {
  let slugs
  try {
    slugs = await readdir(sessionsRoot(home))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw new Error(`无法读取会话目录 ${sessionsRoot(home)}：${error.message}`)
  }
  const found = []
  for (const slug of slugs) {
    const dir = join(sessionsRoot(home), slug, sessionId)
    if (await exists(dir)) found.push(dir)
  }
  return found
}

/**
 * 把 workspaceRegistry.list() 投影成可跨远程传输的纯 JSON，
 * 供设置里的多选删除列出「工作区 → 对话」。
 */
export function projectWorkspaces(workspaces) {
  return workspaces.map(entry => {
    const createdAt = {}
    try {
      for (const header of entry.getSessionHeaders?.() ?? []) {
        if (typeof header?.id === 'string') createdAt[header.id] = header.createdAt
      }
    } catch { /* 单个工作区读头失败不影响列表 */ }
    return {
      id: entry.id,
      title: entry.title,
      path: entry.path,
      sessionIds: [...(entry.sessionIds ?? [])],
      createdAt,
    }
  })
}

/**
 * 删除会话正文与逐条投影缓存。删完立即复查：路径还在就抛错，绝不谎报成功。
 * @returns 实际删掉的绝对路径
 */
/**
 * 删除会话正文与逐条投影缓存。
 *
 * 反复删几轮是有原因的：宿主的持久化 writer 与投影缓存在 `session/disposed`
 * 时都是「先 drain、后落盘」，而这条链路无法被外部 await（disposed 监听器里是
 * fire-and-forget 的 `close().catch(...)`）。如果它们恰好在 rm 之后才写完，
 * 文件就会被重建。所以这里删完复查，发现复活就再删一次，最多 retries 轮。
 *
 * @returns 实际删掉的绝对路径（去重）
 */
export async function removePayload({ home, sessionId, retries = 6, retryDelayMs = 60 }) {
  const removed = new Set()
  for (let round = 0; round <= retries; round++) {
    const targets = [...await listSessionDirs(home, sessionId)]
    const record = projectionRecordPath(home, sessionId)
    if (await exists(record)) targets.push(record)
    if (targets.length === 0) {
      // 本轮已无残留；第一轮就没有东西可删，交给调用方判断是否"本来就不在"。
      if (round === 0) return []
      break
    }
    for (const target of targets) {
      try {
        await rm(target, { recursive: true, force: true })
      } catch (error) {
        throw new Error(`无法删除「${target}」：${error.code ?? ''} ${error.message}`)
      }
      removed.add(target)
    }
    // 复查前必须先等一拍。writer 的 close() 是异步的（disposed 监听器里
    // fire-and-forget），它的 drain 可能发生在 rm 之后几毫秒。立刻复查会
    // 看到"空的"而提前 break，正好漏掉这次回写。
    await new Promise(resolve => setTimeout(resolve, retryDelayMs))
    const survivors = []
    for (const target of targets) if (await exists(target)) survivors.push(target)
    if (survivors.length === 0) break
    if (round === retries)
      throw new Error(`「${survivors[0]}」在删除后仍然存在，文件可能仍被占用；请完全退出 DSH 后重试。`)
  }
  return [...removed]
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

/** 首次改动前留一份 .bak（不覆盖已有备份），再用临时文件 + rename 原子替换。 */
async function writeJsonAtomic(path, value) {
  const backup = `${path}.bak`
  if (!(await exists(backup))) await copyFile(path, backup)
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  await rename(tmp, path)
  return backup
}

/**
 * 从旧版聚合投影缓存（storages/session_projcache.json）里摘掉这条会话。
 * 当前布局已改为逐条文件，这个聚合文档是遗留物；只删除本会话对应的那一个键。
 */
export async function pruneLegacyProjection({ home, sessionId }) {
  const path = legacyProjectionPath(home)
  if (!(await exists(path))) return { path, changed: false, reason: 'missing' }
  let doc
  try {
    doc = await readJson(path)
  } catch (error) {
    return { path, changed: false, reason: `unparsable: ${error.message}` }
  }
  const table = doc?.tables?.sessions
  if (table === null || typeof table !== 'object' || !Object.hasOwn(table, sessionId))
    return { path, changed: false, reason: 'absent' }
  delete table[sessionId]
  const backup = await writeJsonAtomic(path, doc)
  return { path, changed: true, backup }
}

const REGISTRY_SETS = ['archivedSessionIds', 'pinnedSessionIds']

/**
 * 从 workspace.json 的归档 / 置顶集合里摘掉这条会话。
 *
 * ⚠️ 只在 DSH 完全退出时调用（CLI 的 gc 子命令）。运行中的宿主持有
 * workspaceRegistry 的内存副本，下一次落盘会把这里的改动覆盖掉。
 */
export async function pruneRegistryId({ home, sessionId }) {
  const path = workspaceRegistryPath(home)
  if (!(await exists(path))) return { path, changed: false, reason: 'missing', sets: [] }
  let doc
  try {
    doc = await readJson(path)
  } catch (error) {
    return { path, changed: false, reason: `unparsable: ${error.message}`, sets: [] }
  }
  const global = doc?.global
  if (global === null || typeof global !== 'object')
    return { path, changed: false, reason: 'no-global', sets: [] }

  const sets = []
  for (const key of REGISTRY_SETS) {
    const list = global[key]
    if (Array.isArray(list) && list.includes(sessionId)) {
      global[key] = list.filter(item => item !== sessionId)
      sets.push(key)
    }
  }
  let workspaces = 0
  const table = doc?.tables?.workspaces
  if (table !== null && typeof table === 'object') {
    for (const entry of Object.values(table)) {
      if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.sessionIds)) continue
      if (!entry.sessionIds.includes(sessionId)) continue
      entry.sessionIds = entry.sessionIds.filter(id => id !== sessionId)
      workspaces += 1
    }
  }
  if (sets.length === 0 && workspaces === 0)
    return { path, changed: false, reason: 'absent', sets: [] }
  const backup = await writeJsonAtomic(path, doc)
  return { path, changed: true, backup, sets, workspaces }
}

/** 只读探测：报告这条会话在盘上还剩哪些痕迹，供删除后复查与 gc 使用。 */
export async function inspectResidue({ home, sessionId }) {
  const dirs = await listSessionDirs(home, sessionId)
  const record = await exists(projectionRecordPath(home, sessionId))

  let legacy = false
  const legacyPath = legacyProjectionPath(home)
  if (await exists(legacyPath)) {
    try {
      const doc = await readJson(legacyPath)
      legacy = doc?.tables?.sessions !== null
        && typeof doc?.tables?.sessions === 'object'
        && Object.hasOwn(doc.tables.sessions, sessionId)
    } catch { /* 解析不了就不算残留，交给报告的人判断 */ }
  }

  const registrySets = []
  const registryPath = workspaceRegistryPath(home)
  if (await exists(registryPath)) {
    try {
      const doc = await readJson(registryPath)
      for (const key of REGISTRY_SETS)
        if (Array.isArray(doc?.global?.[key]) && doc.global[key].includes(sessionId)) registrySets.push(key)
    } catch { /* 同上 */ }
  }

  return { sessionDirs: dirs, projectionRecord: record, legacyAggregate: legacy, registrySets }
}

// ── 墓碑：挡住宿主把已删会话写回来 ──────────────────────────────────────────
//
// 0.2.0 漏掉的就是这一步。宿主在内存里长期持有会话对象；删完文件后，只要那个
// 对象还活着，下一次落盘（节流写回、切换标签页、退出程序）就会把日志重新写
// 出来 —— 用户看到的就是"删了，重启又回来了"，而且侧栏那一行也回来了。
//
// 对策分两层：
//   1. 删除时留下墓碑（持久记录）。插件启动时按墓碑再清一遍，把已经复活的
//      会话重新删掉，并把内存里的会话对象关掉，阻断下一次回写。
//   2. 墓碑不过期。除非用户明确要求恢复，否则已删会话永远是已删。

export function tombstonePath(home) { return join(home, 'storages', 'session-delete-tombstones.json') }

const TOMBSTONE_UNIT = { name: 'session-delete-tombstones', version: 1 }

/** 读取全部墓碑。文件损坏时返回空表而不是抛错——它绝不能成为删除失败的理由。 */
export async function readTombstones(home) {
  const path = tombstonePath(home)
  if (!(await exists(path))) return {}
  try {
    const doc = await readJson(path)
    return doc?.tombstones !== null && typeof doc?.tombstones === 'object' ? doc.tombstones : {}
  } catch {
    return {}
  }
}

async function persistTombstones(home, tombstones) {
  const path = tombstonePath(home)
  // 原子写：墓碑是「已删」的唯一凭据，写坏一次就等于永久失效
  // （readTombstones 对损坏文件返回空表，自愈从此不再生效）。
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tmp, JSON.stringify({ unit: TOMBSTONE_UNIT, tombstones }, null, 2) + '\n', 'utf8')
  await rename(tmp, path)
  return path
}

/** 记一条墓碑；已存在则保留最早的删除时间（重复删除不会刷新时间）。 */
export async function writeTombstone({ home, sessionId, reason = 'deleted' }) {
  const tombstones = await readTombstones(home)
  if (Object.hasOwn(tombstones, sessionId)) return { changed: false, tombstones }
  tombstones[sessionId] = { deletedAt: new Date().toISOString(), reason }
  await persistTombstones(home, tombstones)
  return { changed: true, tombstones }
}

/** 撤销墓碑。删除失败时回滚用，避免"没删成却留下墓碑"。 */
export async function clearTombstone({ home, sessionId }) {
  const tombstones = await readTombstones(home)
  if (!Object.hasOwn(tombstones, sessionId)) return { changed: false }
  delete tombstones[sessionId]
  await persistTombstones(home, tombstones)
  return { changed: true }
}

export async function isTombstoned(home, sessionId) {
  return Object.hasOwn(await readTombstones(home), sessionId)
}

/**
 * 按墓碑清扫：把宿主写回来的会话再删一次。
 * 插件启动时调用一次；删除时也会对单条调用。
 * @returns {{ swept: string[], details: object[] }}
 */
export async function sweepTombstones(home) {
  const tombstones = await readTombstones(home)
  const swept = []
  const details = []
  for (const sessionId of Object.keys(tombstones)) {
    if (!SESSION_ID_PATTERN.test(sessionId)) continue
    let removed
    try {
      removed = await removePayload({ home, sessionId })
      await pruneLegacyProjection({ home, sessionId })
    } catch (error) {
      details.push({ sessionId, error: error.message })
      continue
    }
    if (removed.length > 0) {
      swept.push(sessionId)
      details.push({ sessionId, removed })
    }
  }
  return { swept, details }
}
