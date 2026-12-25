import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  SESSION_ID_PATTERN,
  clearTombstone,
  inspectResidue,
  isTombstoned,
  listSessionDirs,
  parseSessionId,
  projectWorkspaces,
  projectionRecordPath,
  pruneLegacyProjection,
  pruneRegistryId,
  readTombstones,
  removePayload,
  resolveDshHome,
  sweepTombstones,
  writeTombstone,
} from '../lib/core.js'

const SID = 'session-efcf923e-de38-49f4-9935-8517669ead07'
const OTHER = 'session-11111111-2222-3333-4444-555555555555'

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'dsd-test-'))
  await mkdir(join(home, 'sessions', '--slug-a--', SID), { recursive: true })
  await mkdir(join(home, 'sessions', '--slug-a--', OTHER), { recursive: true })
  await mkdir(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  await writeFile(join(home, 'sessions', '--slug-a--', SID, 'session.v4.jsonl.zstd'), 'x')
  await writeFile(projectionRecordPath(home, SID), '{"a":1}')
  await writeFile(projectionRecordPath(home, OTHER), '{"b":2}')
  await writeFile(join(home, 'storages', 'session_projcache.json'), JSON.stringify({
    unit: { name: 'session_projcache', version: 3 },
    tables: { sessions: { [SID]: { rows: {} }, [OTHER]: { rows: {} } } },
  }))
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { archivedSessionIds: [SID, OTHER], pinnedSessionIds: [SID] },
    tables: { workspaces: { w1: { sessionIds: [SID, OTHER] } } },
  }))
  return home
}

test('会话 id 正则只接受 session-<uuid>', () => {
  assert.ok(SESSION_ID_PATTERN.test(SID))
  assert.equal(SESSION_ID_PATTERN.test('session-../../etc'), false)
  assert.equal(SESSION_ID_PATTERN.test('../../etc/passwd'), false)
  assert.equal(SESSION_ID_PATTERN.test('session-'), false)
})

test('parseSessionId 接受裸字符串与对象两种入参', () => {
  assert.equal(parseSessionId(SID), SID)
  assert.equal(parseSessionId({ sessionId: SID }), SID)
  assert.throws(() => parseSessionId(undefined), /会话 id 不合法/)
  assert.throws(() => parseSessionId({}), /会话 id 不合法/)
  assert.throws(() => parseSessionId('../x'), /会话 id 不合法/)
})

test('resolveDshHome 优先 DSH_HOME', () => {
  assert.equal(resolveDshHome({ DSH_HOME: '/tmp/x' }), '/tmp/x')
  assert.equal(resolveDshHome({ DSH_HOME: '' }).endsWith('.dsh'), true)
})

test('removePayload 只删目标会话，邻居不受影响', async () => {
  const home = await makeHome()
  try {
    assert.deepEqual(await listSessionDirs(home, SID), [join(home, 'sessions', '--slug-a--', SID)])
    const removed = await removePayload({ home, sessionId: SID })
    assert.equal(removed.length, 2, '正文目录 + 逐条投影缓存')
    assert.deepEqual(await listSessionDirs(home, SID), [])
    assert.deepEqual(await listSessionDirs(home, OTHER), [join(home, 'sessions', '--slug-a--', OTHER)])
    const residue = await inspectResidue({ home, sessionId: SID })
    assert.deepEqual(residue.sessionDirs, [])
    assert.equal(residue.projectionRecord, false)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('removePayload 对不存在的会话返回空数组而不是抛错', async () => {
  const home = await makeHome()
  try {
    assert.deepEqual(await removePayload({ home, sessionId: OTHER.replace('1111', '9999') }), [])
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('removePayload 在 sessions 目录缺失时也安全', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsd-empty-'))
  try {
    assert.deepEqual(await listSessionDirs(home, SID), [])
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('pruneLegacyProjection 只摘掉目标键并留备份', async () => {
  const home = await makeHome()
  try {
    const result = await pruneLegacyProjection({ home, sessionId: SID })
    assert.equal(result.changed, true)
    const doc = JSON.parse(await readFile(join(home, 'storages', 'session_projcache.json'), 'utf8'))
    assert.equal(Object.hasOwn(doc.tables.sessions, SID), false)
    assert.equal(Object.hasOwn(doc.tables.sessions, OTHER), true, '邻居必须保留')
    const backup = JSON.parse(await readFile(result.backup, 'utf8'))
    assert.equal(Object.hasOwn(backup.tables.sessions, SID), true, '备份是改动前的原文')
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('pruneLegacyProjection 幂等：第二次无改动', async () => {
  const home = await makeHome()
  try {
    await pruneLegacyProjection({ home, sessionId: SID })
    const again = await pruneLegacyProjection({ home, sessionId: SID })
    assert.equal(again.changed, false)
    assert.equal(again.reason, 'absent')
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('pruneRegistryId 清掉归档、置顶与工作区归属', async () => {
  const home = await makeHome()
  try {
    const result = await pruneRegistryId({ home, sessionId: SID })
    assert.equal(result.changed, true)
    assert.deepEqual(result.sets.sort(), ['archivedSessionIds', 'pinnedSessionIds'])
    assert.equal(result.workspaces, 1)
    const doc = JSON.parse(await readFile(join(home, 'storages', 'workspace.json'), 'utf8'))
    assert.deepEqual(doc.global.archivedSessionIds, [OTHER])
    assert.deepEqual(doc.global.pinnedSessionIds, [])
    assert.deepEqual(doc.tables.workspaces.w1.sessionIds, [OTHER])
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('inspectResidue 能报出全部三类残留', async () => {
  const home = await makeHome()
  try {
    const before = await inspectResidue({ home, sessionId: SID })
    assert.equal(before.sessionDirs.length, 1)
    assert.equal(before.projectionRecord, true)
    assert.equal(before.legacyAggregate, true)
    assert.equal(before.registrySets.length, 2)

    await removePayload({ home, sessionId: SID })
    await pruneLegacyProjection({ home, sessionId: SID })
    await pruneRegistryId({ home, sessionId: SID })

    const after = await inspectResidue({ home, sessionId: SID })
    assert.deepEqual(after.sessionDirs, [])
    assert.equal(after.projectionRecord, false)
    assert.equal(after.legacyAggregate, false)
    assert.deepEqual(after.registrySets, [])
  } finally { await rm(home, { recursive: true, force: true }) }
})

// ── 墓碑与启动清扫：修"删了重启又回来" ────────────────────────────────────

test('writeTombstone 记下删除，且重复写入不改时间', async () => {
  const home = await makeHome()
  try {
    const first = await writeTombstone({ home, sessionId: SID })
    assert.equal(first.changed, true)
    const stamp = first.tombstones[SID].deletedAt

    const again = await writeTombstone({ home, sessionId: SID })
    assert.equal(again.changed, false, '重复删除不该刷新时间')
    assert.equal(again.tombstones[SID].deletedAt, stamp)

    assert.equal(await isTombstoned(home, SID), true)
    assert.equal(await isTombstoned(home, OTHER), false)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('clearTombstone 能回滚（删除失败时不该留下墓碑）', async () => {
  const home = await makeHome()
  try {
    await writeTombstone({ home, sessionId: SID })
    assert.equal((await clearTombstone({ home, sessionId: SID })).changed, true)
    assert.equal(await isTombstoned(home, SID), false)
    assert.equal((await clearTombstone({ home, sessionId: SID })).changed, false, '幂等')
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('sweepTombstones 会删掉被宿主写回来的会话', async () => {
  const home = await makeHome()
  try {
    await writeTombstone({ home, sessionId: SID })
    await removePayload({ home, sessionId: SID })

    // 模拟宿主把会话写回来
    await mkdir(join(home, 'sessions', '--slug-a--', SID), { recursive: true })
    await writeFile(join(home, 'sessions', '--slug-a--', SID, 'session.v4.jsonl.zstd'), 'resurrected')
    await writeFile(projectionRecordPath(home, SID), '{"resurrected":true}')
    assert.equal((await inspectResidue({ home, sessionId: SID })).sessionDirs.length, 1, '先确认它真的回来了')

    const { swept } = await sweepTombstones(home)
    assert.deepEqual(swept, [SID])

    const after = await inspectResidue({ home, sessionId: SID })
    assert.deepEqual(after.sessionDirs, [], '清扫后必须再删掉')
    assert.equal(after.projectionRecord, false)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('sweepTombstones 只清有墓碑的会话，邻居原样保留', async () => {
  const home = await makeHome()
  try {
    await writeTombstone({ home, sessionId: SID })
    // SID 有墓碑且文件仍在 → 清扫必须删它；OTHER 没有墓碑 → 一根汗毛都不动
    const { swept } = await sweepTombstones(home)
    assert.deepEqual(swept, [SID])
    assert.deepEqual(await listSessionDirs(home, SID), [])
    assert.deepEqual(await listSessionDirs(home, OTHER), [join(home, 'sessions', '--slug-a--', OTHER)])

    // 再扫一次应该什么都不做（幂等）
    assert.deepEqual((await sweepTombstones(home)).swept, [])
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('墓碑文件损坏时 readTombstones 返回空表而不抛错', async () => {
  const home = await makeHome()
  try {
    await writeFile(join(home, 'storages', 'session-delete-tombstones.json'), '{ not json')
    assert.deepEqual(await readTombstones(home), {})
    assert.equal(await isTombstoned(home, SID), false)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('sweepTombstones 忽略非法 id，不会去删任意路径', async () => {
  const home = await makeHome()
  try {
    await writeFile(
      join(home, 'storages', 'session-delete-tombstones.json'),
      JSON.stringify({ unit: { name: 'session-delete-tombstones', version: 1 }, tombstones: { '../../etc': { deletedAt: 'x' } } }),
      'utf8',
    )
    const { swept } = await sweepTombstones(home)
    assert.deepEqual(swept, [], '非 session-<uuid> 形状的键必须被跳过')
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('projectWorkspaces 把工作区登记表投影成纯 JSON 并 tolerate 读头失败', () => {
  const result = projectWorkspaces([{
    id: 'w1', title: '工作区一', path: '/tmp/w1', sessionIds: [SID, OTHER],
    getSessionHeaders: () => [{ id: SID, createdAt: 1234 }],
  }, {
    id: 'w2', title: '工作区二', path: '/tmp/w2', sessionIds: [],
    getSessionHeaders: () => { throw new Error('boom') },
  }])
  assert.deepEqual(result, [{
    id: 'w1', title: '工作区一', path: '/tmp/w1', sessionIds: [SID, OTHER], createdAt: { [SID]: 1234 },
  }, {
    id: 'w2', title: '工作区二', path: '/tmp/w2', sessionIds: [], createdAt: {},
  }])
})
