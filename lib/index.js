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
  isTombstoned,
  parseSessionId,
  pruneLegacyProjection,
  removePayload,
  resolveDshHome,
  sweepTombstones,
  writeTombstone,
} from './core.js'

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
    const workspace = this.ctx.workspaceRegistry.list().find(entry => entry.sessionIds?.includes(sessionId))
    if (workspace !== undefined) await workspace.detachSession(sessionId)

    // 把内存里的会话对象关掉。不关的话它会在下一次落盘时把刚删掉的日志写回来
    // —— 这正是用户报告"重启后对话又回来了"的原因。
    const dropped = this.dropSession(sessionId)

    await trace({
      phase: 'scan',
      home,
      removed: removed.length,
      projection: projection.changed ? 'pruned' : projection.reason,
      detached: workspace !== undefined,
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
    }
  }

  /**
   * 关掉宿主内存里的会话对象。
   * 宿主自己的删除路径就是 `sessions.get(id)?.close(); sessions.delete(id)`，
   * 这里照做；接口形状变了也不会让删除失败，只是记一笔警告。
   */
  dropSession(sessionId) {
    try {
      const sessions = this.ctx.sessions
      if (sessions === undefined || sessions === null) return false
      const live = sessions.get?.(sessionId)
      if (live === undefined) return false
      if (typeof live?.close === 'function') live.close()
      const store = sessions.map
      if (store !== null && typeof store?.delete === 'function') store.delete(sessionId)
      return true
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
      const { swept } = await sweepTombstones(home)
      for (const sessionId of swept) {
        try { service.dropSession(sessionId) } catch { /* 尽力而为 */ }
      }
      if (swept.length > 0) await trace({ phase: 'heal', swept, count: swept.length }, home)
    } catch (error) {
      await trace({ phase: 'heal-failed', message: error instanceof Error ? error.message : String(error) }, home)
    }
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => { void heal() }, 'dsh-session-delete-lead: startup sweep')
  else void heal()
  ctx.typert.register({
    package: 'dsh-session-delete-lead',
    face: 'host',
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: DESCRIPTORS,
  })
}
