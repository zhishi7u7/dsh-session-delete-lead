/**
 * 宿主半侧：dsh-session-delete-lead
 *
 * 这一层只做适配：读 DSH 运行时状态、跑准入闸门、调 core 的删除引擎、
 * 最后把客户端的侧栏行摘掉。真正的文件操作全在 ./core.js，那里不依赖 DSH。
 *
 * 删除顺序经过刻意安排：
 *   1. 准入闸门（会话必须空闲）
 *   2. 写墓碑（先立字据：即使后面失败，重启时也会补删）
 *   3. 正文目录 → 逐条投影缓存（失败即回滚墓碑并中止）
 *   4. 旧版聚合投影缓存里的那个键
 *   5. workspaceRegistry.detachSession + 关掉内存里的会话对象
 *
 * 第 2 步和第 5 步是 0.2.0 缺的、也是"删了重启又回来"的根因：
 * 宿主在内存里长期持有会话对象，删完文件后下一次落盘就会把日志写回来。
 * 留墓碑 + 关对象，才能让删除真正生效并挡住回写。
 *
 * 每步都写一行 JSON 到 <DSH_HOME>/dsh-session-delete-lead.log，便于事后排查。
 */
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  clearTombstone,
  parseSessionId,
  projectWorkspaces,
  readTombstones,
  pruneLegacyProjection,
  removePayload,
  resolveDshHome,
  sweepTombstones,
  writeTombstone,
} from './core.js'

/** 磁盘上的会话目录名，用来在 scrubbing 里认出一个会话。 */
const SESSION_SHAPE = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const name = 'dsh-session-delete-lead'
export const inject = ['typert', 'workspaceRegistry', 'sessions']

/** 活动族到中文描述的映射；未知族原样显示，避免吞掉信息。 */
const ACTIVITY_LABELS = {
  turn: '正在生成的回合',
  approval: '待批准的审批',
  question: '待回答的提问',
}

function describeActivity(activity) {
  return activity.map(entry => ACTIVITY_LABELS[entry.kind] ?? entry.kind).join('、')
}

const codec = (typeName, parse) => ({
  mode: 'strict',
  typeSymbol: `dsh-session-delete-lead#${typeName}`,
  create: () => ({ parse }),
})

export const DESCRIPTORS = Object.freeze([
  {
    id: 'dsh-session-delete-lead#leadSessionDelete/deleteSession',
    service: 'leadSessionDelete',
    namespace: 'leadSessionDelete',
    method: 'deleteSession',
    invocation: { kind: 'direct' },
    result: codec('DeleteResult', value => value),
    parameters: [
      { name: 'sessionId', wire: 'sessionId', source: 'json', codec: codec('SessionId', parseSessionId) },
    ],
  },
  {
    id: 'dsh-session-delete-lead#leadSessionDelete/listKnown',
    service: 'leadSessionDelete',
    namespace: 'leadSessionDelete',
    method: 'listKnown',
    invocation: { kind: 'direct' },
    result: codec('KnownList', value => value),
    parameters: [],
  },
  {
    id: 'dsh-session-delete-lead#leadSessionDelete/listWorkspaces',
    service: 'leadSessionDelete',
    namespace: 'leadSessionDelete',
    method: 'listWorkspaces',
    invocation: { kind: 'direct' },
    result: codec('WorkspaceList', value => value),
    parameters: [],
  },
])

/** 追加一行诊断；日志本身绝不能成为删除失败的理由。 */
async function trace(entry, home) {
  try {
    await appendFile(join(home, 'dsh-session-delete-lead.log'), JSON.stringify({ t: new Date().toISOString(), ...entry }) + '\n')
  } catch {
    /* 诊断属于尽力而为 */
  }
}

class SessionDeleteService {
  typertRemote = Object.freeze({ service: this, serviceKey: 'leadSessionDelete', namespace: 'leadSessionDelete' })

  ctx

  constructor(ctx) {
    this.ctx = ctx
  }

  /**
   * 删除一条会话。
   * @param params - 会话 id，或 `{ sessionId }`；typert 的 direct 调用把唯一的声明参数按值传入。
   */
  async deleteSession(params) {
    const home = resolveDshHome()
    await trace({ phase: 'enter', params }, home)
    try {
      const result = await this.run(params, home)
      await trace({ phase: 'done', ok: true, ...result }, home)
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await trace({ phase: 'done', ok: false, message }, home)
      throw error
    }
  }

  /** 这个会话还挂着未完成的工作吗？返回中文描述，空闲则返回 null。 */
  async pendingActivity(sessionId) {
    const activity = await this.ctx.waterfall(
      'workspace/session-activity', { sessionId }, () => Promise.resolve([]),
    )
    return activity.length > 0 ? describeActivity(activity) : null
  }

  /** 给设置页的多选删除列出全部工作区及其对话 id。 */
  listWorkspaces() {
    const home = resolveDshHome()
    const entries = this.ctx.workspaceRegistry?.list?.() ?? []
    const workspaces = projectWorkspaces(entries)
    void trace({ phase: 'list-workspaces', count: workspaces.length, ids: workspaces.map(ws => ws.id) }, home)
    return { workspaces }
  }

  async run(params, home) {
    const sessionId = parseSessionId(params)

    // 闸门 1：还有未完成的工作就不动，否则删到一半才发现占用就晚了。
    const busy = await this.pendingActivity(sessionId)
    if (busy !== null) {
      throw new Error(
        `这条对话还有未完成的工作（${busy}），现在删除会留下半截数据。`
        + '请先停止它（点停止按钮或关闭它的标签页），等状态变成空闲后再删。',
      )
    }

    // 宿主内存里还留着这条会话（live）只记一笔，不作为阻断条件。
    //
    // 早先的版本尝试过"live 就拒绝"，但实测证伪了这个判断：那条被删的会话
    // 同样 live:true，删除却干净完成、宿主也没有把文件重建出来 —— 因为
    // session-activity 已经回答了"它没有在跑"。把 live 当阻断条件会把正常
    // 场景误判成失败。真正的风险信号是 pendingActivity，那是闸门 1 的事。
    const live = this.ctx.sessions.get(sessionId) !== undefined

    // 先立墓碑：即使下面某一步失败，重启时的清扫也会把这条会话补删干净。
    const tombstone = await writeTombstone({ home, sessionId })

    // ── 顺序至关重要 ───────────────────────────────────────────────
    // 必须在删文件**之前**把会话从内存 store 里摘掉。
    // 摘掉会 emit `session/disposed`，持久化 writer 收到后调 close()，而
    // close() 的第一件事是 drainLive() —— 把缓冲区里还没落盘的事件写出去。
    // 如果先删文件再摘会话，这次 drain 就会把刚删掉的日志原样重建，
    // 表现为"删了又回来"。先摘、等它关干净、再删，才不会被写回。
    const dropped = this.dropSession(sessionId)
    if (dropped) await this.settleWriter(sessionId)

    let removed
    try {
      removed = await removePayload({ home, sessionId })
    } catch (error) {
      // 没删成就不该留下墓碑，否则会一直误删同名 id（虽然极不可能）。
      await clearTombstone({ home, sessionId })
      throw error
    }
    if (removed.length === 0 && !tombstone.changed)
      throw new Error(`在 ${home} 下没有找到这条对话的任何数据，可能它已经被删过了。`)

    const projection = await pruneLegacyProjection({ home, sessionId })

    // 归属摘除走 registry 的正规写链，宿主内存与 workspace.json 同步更新。
    const registry = this.ctx.workspaceRegistry
    const workspace = registry.list().find(entry => entry.sessionIds?.includes(sessionId))
    if (workspace !== undefined) await workspace.detachSession(sessionId)

    // 置顶 / 归档集合也各存了一份 id。不摘的话，删除后它们会变成悬挂条目：
    // 重启后宿主按 pinnedSessionIds 去索引一条已经不存在的会话，表现为
    // 「置顶区出现一条空白行」或自愈时反复报 missing。
    // 这两个是 registry-global 的方法，走正规写链、同步内存。
    let unpinned = false
    let unarchived = false
    try {
      if (registry.pinnedSessionIds?.includes?.(sessionId) === true) {
        await registry.unpinSession(sessionId)
        unpinned = true
      }
    } catch (error) {
      void trace({ phase: 'unpin-failed', sessionId, message: error instanceof Error ? error.message : String(error) }, home)
    }
    try {
      if (registry.archivedSessionIds?.includes?.(sessionId) === true) {
        await registry.unarchiveSession(sessionId)
        unarchived = true
      }
    } catch (error) {
      void trace({ phase: 'unarchive-failed', sessionId, message: error instanceof Error ? error.message : String(error) }, home)
    }

    // 广播「这条会话没了」。宿主只在 session/disposed 时才发 api-session/removed，
    // 而 detachEntered 在 announce 之前不会 emit disposed（pending 时静默摘除），
    // 所以这里补一发，确保侧栏那一行跟着消失、不会掉进「未分组」。
    try { this.ctx.emit('api-session/removed', sessionId) } catch { /* 客户端不在线也不影响删除 */ }

    await trace({
      phase: 'scan',
      home,
      removed: removed.length,
      projection: projection.changed ? 'pruned' : projection.reason,
      detached: workspace !== undefined,
      unpinned,
      unarchived,
      live,
      dropped,
    }, home)

    return {
      deleted: true,
      sessionId,
      removed,
      detached: workspace !== undefined,
      projectionPruned: projection.changed,
      sessionDropped: dropped,
      unpinned,
      unarchived,
    }
  }

  /**
   * 返回宿主「此刻确实存在」的全部会话 id —— 三路并集：
   *   1. 工作区登记表里的归属 id
   *   2. 宿主内存里活着的会话
   *   3. 磁盘上还有会话目录的 id
   *
   * 浏览器半侧拿这份名单去校对客户端镜像：**不在这份名单里、镜像却还留着的行**，
   * 就是已经删干净、只余镜像残影的那一行——它在侧栏没有工作区可挂，只能显示成
   * 「未分组」。判据取「不存在」而不是「未登记」：未登记但磁盘还在的会话是真实数据，
   * 不能顺手摘掉。
   */
  async listKnown() {
    const home = resolveDshHome()
    const known = new Set()
    try {
      for (const entry of this.ctx.workspaceRegistry.list()) {
        for (const id of entry.sessionIds ?? []) known.add(id)
      }
    } catch { /* registry 未就绪时按「无登记」处理 */ }
    try {
      // SessionStore 的公开枚举是 list()，不是 values()（后者是内部 store 的接口）。
      for (const session of this.ctx.sessions?.list?.() ?? []) known.add(session.id)
    } catch { /* 同上 */ }
    const { readdir } = await import('node:fs/promises')
    try {
      for (const entry of await readdir(join(home, 'sessions'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        let children = []
        try { children = await readdir(join(home, 'sessions', entry.name)) } catch { continue }
        for (const child of children) known.add(child)
      }
    } catch { /* 没有 sessions 目录就视为没有会话 */ }
    return { known: [...known] }
  }

  /**
   * 等持久化 writer 把 close() 做完（它要先 drain 缓冲、再释放写锁）。
   * 不做这一步就直接删文件，writer 的 drain 会把文件重建出来。
   * 等不到也不算失败：文件删除后还有一次复查兜底。
   */
  async settleWriter(sessionId) {
    try {
      // close() 挂在 writer 的 chain 上；给事件循环几拍把它跑完。
      for (let i = 0; i < 20; i++) {
        await new Promise(resolve => setTimeout(resolve, 25))
        if (this.ctx.sessions.get(sessionId) === undefined) break
      }
      // 再让出两拍，确保 close() 的 drain 分支也已结束。
      await new Promise(resolve => setTimeout(resolve, 50))
    } catch (error) {
      void trace({ phase: 'settle-failed', sessionId, message: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * 把会话从宿主内存的 SessionStore 里真正摘掉。
   *
   * 早先的实现写的是 `sessions.get(id)?.close()` + `sessions.map.delete(id)`，
   * 但 DSH 的 SessionStore 里根本没有 `close()` 和 `map` 这两个成员：
   * 前者是 undefined（可选链直接跳过），后者是 undefined 而判断写的是
   * `!== null`，于是照样往下走、最后 return true —— **什么都没做，却报告成功**。
   * 会话因此一直留在内存里，继续被列进侧栏、继续被落盘。
   *
   * 真正管用的路径是 store 自己的 detach：
   *   store.get(id) -> entry，再 detachEntered(entry)
   * 它会 store.delete(id)、清 attachments，并 emit `session/disposed`。
   * 这一发很关键：持久化 writer 与投影缓存都监听它，收到后才会 close / flush
   * 并停止回写。
   */
  dropSession(sessionId) {
    try {
      const sessions = this.ctx.sessions
      if (sessions === undefined || sessions === null) return false
      const store = sessions.store
      const entry = store?.get?.(sessionId)
      if (entry === undefined || entry === null) return false
      if (typeof sessions.detachEntered === 'function') {
        sessions.detachEntered(entry)
      } else if (typeof entry.detach === 'function') {
        entry.detach()
      } else {
        return false
      }
      // 复查：还查得到就说明没摘干净，不要谎报成功。
      return store.get(sessionId) === undefined
    } catch (error) {
      void trace({ phase: 'drop-failed', sessionId, message: error instanceof Error ? error.message : String(error) })
      return false
    }
  }
}

export function apply(ctx) {
  const home = resolveDshHome()
  void trace({ phase: 'apply', package: 'dsh-session-delete-lead', home, pid: process.pid }, home)
  const service = new SessionDeleteService(ctx)
  ctx.provide('leadSessionDelete', service)

  // 启动自愈：宿主可能在上次运行里把已删会话写回来了（内存对象还没释放就落盘）。
  // 按墓碑再清一遍，并把内存里对应的会话对象关掉，挡住下一次回写。
  // 故意延后一拍：此时 workspaceRegistry / sessions 可能还没就绪。
  const heal = async () => {
    try {
      const tombstones = await readTombstones(home)
      const ids = Object.keys(tombstones).filter(id => SESSION_SHAPE.test(id))

      // 先摘内存、再删文件——顺序与 run() 一致，理由也一致：
      // 持久化 writer 在 session/disposed 时要 drain，先删文件会被它重建。
      const dropped = []
      for (const sessionId of ids) {
        try { if (service.dropSession(sessionId)) dropped.push(sessionId) } catch { /* 尽力而为 */ }
      }
      if (dropped.length > 0) await new Promise(resolve => setTimeout(resolve, 120))

      const { swept } = await sweepTombstones(home)
      if (swept.length > 0 || dropped.length > 0)
        await trace({ phase: 'heal', swept, dropped, count: swept.length }, home)
    } catch (error) {
      await trace({ phase: 'heal-failed', message: error instanceof Error ? error.message : String(error) }, home)
    }
  }
  // 延后执行：插件 apply 时 workspaceRegistry / sessions 往往还没就绪，
  // 立刻跑会拿到空 registry、漏掉该摘的内存会话。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      const timer = setTimeout(() => { void heal() }, 2000)
      return () => { clearTimeout(timer) }
    }, 'dsh-session-delete-lead: startup sweep')
  } else {
    setTimeout(() => { void heal() }, 2000)
  }
  ctx.typert.register({
    package: 'dsh-session-delete-lead',
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: DESCRIPTORS,
  })
}
