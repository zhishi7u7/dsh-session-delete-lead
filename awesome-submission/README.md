# 已收录：awesome-dsh-plugin

[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 是 DSH 社区维护的
插件列表，同时是插件市场的目录源（`https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`）。

**本插件已收录。** 记录在这里，一是留档，二是以后改条目时知道该怎么改。

| 项 | 值 |
| --- | --- |
| PR | [#20514](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20514)（已合并） |
| 合并时间 | 2026-12-03 16:34 UTC / 北京 2026-12-04 00:34 |
| 条目路径 | `data/plugins/zhishi7u7__dsh-session-delete-lead.yml` |
| 分类 | `session` |

## 以后要改描述怎么办

**不要改 README。** 列表的两个 README 由 `data/plugins/*.yml` 自动生成，
手工编辑会与别人的改动相撞——这正是他们把「一个插件一个文件」改成数据源的原因。

正确做法：修改自己的那个 yml（内容见同目录的 `zhishi7u7__dsh-session-delete-lead.yml`），
提一个只改这一个文件的 PR。维护者会重新生成 README。

写描述时的硬性约束（会被 CI 直接拒）：

- `description.en` 必填、非空、单行
- 含 `: `（冒号加空格）必须加引号，否则 YAML 当成嵌套键
- `category` 必须是 23 个允许值之一
- 文件名必须与 url 推出的 slug 一致（`owner__repo.yml`）
- 只能用 `url` / `name` / `category` / `description` / `icon` / `tarball` 六个字段，
  其它键一律被拒（`npm:` 之类不存在，npm 映射自动从 registry 采集）

## 当年踩过的两个坑

**1. 年龄门槛有 24 小时冷却，不是「满 1 天就自动转绿」**

gate 判红的逻辑是：

```js
const aged = gate?.conclusion === 'failure'
  && /days old|commit\(s\)/.test(gate.output?.summary ?? '')
  && (!ranAt || Date.now() - ranAt >= 24 * 3600 * 1000)
```

最后一行是冷却期：一次年龄失败后要等满 **24 小时**才允许重跑，而不是等仓库满 1 天。
本例中 gate 在 12-02 17:09 判红，于是最早要到 12-03 17:09 才有资格重跑。
regate 的 cron 是 `19 */6 * * *`（UTC），实际转绿发生在 12-03 14:16 UTC。

**2. gate 与 check 是两个独立的 check run**

`check` 跑全流程（awesome-lint、7 组回归测试、站点构建），约 55 分钟；
`Submission gate` 是另一个 workflow，只查 `dsh.bundle` / 仓库年龄 / commit 数。
**只看 `check` 绿了就以为全过，是错的**——当初就是这么误判的。

## 仓库侧条件（当前状态）

| 要求 | 状态 |
| --- | --- |
| `package.json` 声明 `dsh.bundle.patch` | ✅ `./cordis.patch.yml` |
| 仓库根有 `cordis.patch.yml` | ✅ |
| 真实可用的代码 | ✅ `lib/` 三个模块 + 16 个单测 |
| `dsh-plugin` topic | ✅（另有 `deepseek-harness`、`dsh`） |
| 仓库创建满 1 天 | ✅ 2026-12-02 15:44 UTC |
| 描述属实 | ✅ 逐条对得上代码 |

## 评审看了什么

维护者会读代码核对描述里的每一句。本条目对应的实现：

- 「侧栏右键菜单」→ `lib/client.js` 的 `ctx.contextMenus.register({ target: 'session' })`
- 「日志目录 / 投影缓存 / 工作区登记」→ `lib/core.js` 的 `removePayload`、`pruneLegacyProjection`、
  `pruneRegistryId`
- 「墓碑，重启不会被写回」→ `lib/core.js` 的 `writeTombstone` / `sweepTombstones`，
  `lib/index.js` 的 `settleWriter` 与启动自愈

差异化卖点是「删除能扛住宿主写回」，PR 描述里单独成段写了这个。
目录里同类插件当时有 26 个，评审规则第 4 条明确会看是否已被覆盖。
