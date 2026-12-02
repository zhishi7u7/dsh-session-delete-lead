# 投稿到 awesome-dsh-plugin

[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 是 DSH 社区维护的
插件列表，同时是插件市场的目录源（`https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`）。
收录 = 一个 YAML 文件 + 一个 PR，没有表单。

## 已准备好的文件

`zhishi7u7__dsh-session-delete-lead.yml` —— 投稿文件本体。目标路径：

```
data/plugins/zhishi7u7__dsh-session-delete-lead.yml
```

文件名由 url 推出（`owner__repo.yml`），不能自取。

## 提交流程

1. 打开预填好的新建文件页面（内容已填好，只需点提交）：

   https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/new/main?filename=data%2Fplugins%2Fzhishi7u7__dsh-session-delete-lead.yml&value=<见下方 URL>

2. 分支名任意，提交信息写 `Add zhishi7u7/dsh-session-delete-lead`。
3. 点 **Propose new file** → **Create pull request**。
4. PR 里只放这一个文件，不要改任何别的条目，也不要手工改 README。

若网页预填失效，也可直接 fork + 本地提交：

```bash
git clone --depth 1 git@github.com:<你的fork>/awesome-dsh-plugin.git
cp zhishi7u7__dsh-session-delete-lead.yml awesome-dsh-plugin/data/plugins/
cd awesome-dsh-plugin && git add data/plugins/zhishi7u7__dsh-session-delete-lead.yml
git commit -m "Add zhishi7u7/dsh-session-delete-lead"
git push
```

## 仓库侧已满足的条件

| 要求 | 状态 |
| --- | --- |
| `package.json` 声明 `dsh.bundle.patch` | ✅ `./cordis.patch.yml` |
| 仓库根有 `cordis.patch.yml` | ✅ |
| 真实可用的代码（非占位） | ✅ `lib/` 三个模块 + 16 个单测 |
| `dsh-plugin` topic | ✅ 已加（另有 `deepseek-harness`、`dsh`） |
| 仓库创建满 1 天 | ⏳ 2026-12-02 23:44（Asia/Shanghai）后达标 |
| 描述属实、无营销词 | ✅ 逐条对得上代码 |

**年龄门槛不挡提交。** CI 的 gate 结论是快照，仓库满 1 天后会自动重跑并转绿，
不需要推空提交。所以现在就可以提 PR。

## 会被 CI 检查的项（本地已核过）

- 条目数：1 条，上限 3 ✅
- `url` 形如 `https://github.com/owner/repo` ✅
- `name` 为 `owner/repo` 且与 url 一致 ✅
- `category` 在允许取值内：`session` ✅
- `description.en` 存在、非空、单行、不含 `: `（无需加引号）✅
- `icon` / `tarball` 未使用 ✅（不发 npm 也不影响收录）

## 评审会看什么

维护者会读代码核对描述。本条目里的三处声明对应：

- 「侧栏右键菜单」→ `lib/client.js` 的 `ctx.contextMenus.register({ target: 'session' })`
- 「日志目录 / 投影缓存 / 工作区登记」→ `lib/core.js` 的 `removePayload`、`pruneLegacyProjection`、
  `pruneRegistryId`
- 「墓碑，重启不会被写回」→ `lib/core.js` 的 `writeTombstone` / `sweepTombstones`，
  `lib/index.js` 的启动自愈

## 被要求修改时

维护者会打 `held: author` 标签。把修改推到同一分支，再留**一条**评论说明改了什么即可，
不需要重开 PR，也不需要反复推。
