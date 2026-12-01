#!/usr/bin/env node
/**
 * dsh-session-delete-lead 的命令行工具。
 *
 *   dsh-session-delete-lead residue <session-id>   查看：这条会话在盘上还剩什么（只读）
 *   dsh-session-delete-lead gc <session-id>        清聚合缓存 / 归档 / 置顶里的悬挂 id
 *   dsh-session-delete-lead panic <session-id>     彻底删除：内容 + 残留 + 墓碑
 *   dsh-session-delete-lead sweep                  按现有墓碑清扫一遍（启动自愈的离线版）
 *
 * 用 panic 处理"删了又回来"：它除了删文件，还会立墓碑。宿主持有的会话对象在
 * 下次落盘时再写出来，插件启动自愈（或下一次 sweep）就会把它重新删掉。
 *
 * 最稳妥的用法仍然是先完全退出 DSH 再跑 panic。
 */
import {
  clearTombstone,
  inspectResidue,
  parseSessionId,
  pruneLegacyProjection,
  pruneRegistryId,
  readTombstones,
  removePayload,
  resolveDshHome,
  sweepTombstones,
  writeTombstone,
} from '../lib/core.js'

const USAGE = `用法：
  dsh-session-delete-lead residue <session-id>   查看残留（只读）
  dsh-session-delete-lead gc <session-id>        清理聚合缓存与登记集合里的悬挂 id
  dsh-session-delete-lead panic <session-id>     彻底删除并立墓碑
  dsh-session-delete-lead sweep                  按墓碑清扫一遍

环境变量 DSH_HOME 可覆盖 ~/.dsh。`

function fail(message) {
  process.stderr.write(`错误：${message}\n`)
  process.exitCode = 1
}

async function main(argv) {
  const [command, rawId] = argv
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write(USAGE + '\n')
    return
  }

  const home = resolveDshHome()

  if (command === 'sweep') {
    const result = await sweepTombstones(home)
    process.stdout.write(JSON.stringify({ home, ...result, tombstones: Object.keys(await readTombstones(home)).length }, null, 2) + '\n')
    return
  }

  if (command !== 'residue' && command !== 'gc' && command !== 'panic') return fail(`未知命令「${command}」。\n${USAGE}`)

  let sessionId
  try {
    sessionId = parseSessionId(rawId)
  } catch (error) {
    return fail(error.message)
  }

  if (command === 'residue') {
    process.stdout.write(JSON.stringify({ home, sessionId, residue: await inspectResidue({ home, sessionId }) }, null, 2) + '\n')
    return
  }

  if (command === 'gc') {
    const projection = await pruneLegacyProjection({ home, sessionId })
    const registry = await pruneRegistryId({ home, sessionId })
    const after = await inspectResidue({ home, sessionId })
    process.stdout.write(JSON.stringify({
      home, sessionId,
      projection: { changed: projection.changed, reason: projection.reason, backup: projection.backup },
      registry: { changed: registry.changed, reason: registry.reason, sets: registry.sets, workspaces: registry.workspaces, backup: registry.backup },
      residueAfter: after,
    }, null, 2) + '\n')
    return
  }

  // panic：先立墓碑，再删内容与残留。墓碑先写是有意的——
  // 即便后续步骤被打断，下次启动自愈也会把这条会话补删干净。
  const before = await inspectResidue({ home, sessionId })
  const tombstone = await writeTombstone({ home, sessionId, reason: 'panic-cli' })
  let removed
  try {
    removed = await removePayload({ home, sessionId })
  } catch (error) {
    await clearTombstone({ home, sessionId })
    return fail(error.message)
  }
  const projection = await pruneLegacyProjection({ home, sessionId })
  const registry = await pruneRegistryId({ home, sessionId })
  const after = await inspectResidue({ home, sessionId })

  process.stdout.write(JSON.stringify({
    home, sessionId,
    tombstoned: tombstone.changed,
    removed,
    projection: projection.changed,
    registry: { sets: registry.sets, workspaces: registry.workspaces },
    residueBefore: before,
    residueAfter: after,
  }, null, 2) + '\n')

  if (after.sessionDirs.length > 0 || after.projectionRecord || after.legacyAggregate || after.registrySets.length > 0)
    fail('仍有残留，见 residueAfter。')
  else if (before.sessionDirs.length === 0)
    process.stdout.write('（这条会话本来就不在盘上，已留下墓碑，宿主再写回来会被自动清掉。）\n')
}

await main(process.argv.slice(2))
