# 发布到 GitHub 与 DSH 插件市场

DSH 的插件市场（设置 → 插件 → 市场）**没有提交表单**。它按 GitHub 主题
[`dsh-plugin`](https://github.com/topics/dsh-plugin) 自动收录仓库，所以"上架"= 把仓库推到 GitHub
并打上这个主题。

安装方式相应地是：

```bash
dsh plugin --profile web add github:zhishi7u7/dsh-session-delete-lead
```

## 一次性准备

### 1. 确认仓库元数据

`package.json` 里的 `repository` / `bugs` / `homepage` 必须指向真实仓库，否则市场卡片
的"源码"链接会是死链。三处都要改：

```json
"repository": { "type": "git", "url": "git+https://github.com/zhishi7u7/dsh-session-delete-lead.git" },
"bugs":       { "url": "https://github.com/zhishi7u7/dsh-session-delete-lead/issues" },
"homepage":   "https://github.com/zhishi7u7/dsh-session-delete-lead#readme"
```

### 2. 建仓库并推送

```bash
cd dsh-session-delete-lead

git init -b main
git add -A
git commit -m "feat: DSH 侧栏删除对话插件 v0.2.1"

# 先在 GitHub 网页上建一个空仓库（不要勾选 README/LICENSE，否则要先 pull）
git remote add origin git@github.com:zhishi7u7/dsh-session-delete-lead.git
git push -u origin main
```

### 3. 打上 dsh-plugin 主题 ★ 关键一步

没有这个主题，市场就搜不到。

```bash
gh repo edit zhishi7u7/dsh-session-delete-lead --add-topic dsh-plugin --add-topic deepseek-harness --add-topic dsh
```

没有 `gh` 的话，到仓库首页右上角 ⚙️ → Topics 手动添加 `dsh-plugin`。

### 4. 刷新市场目录

市场把目录缓存在 `data/catalog.json`。新仓库要等它的同步脚本重跑才会出现，
也可以在市场页右上角点「重新同步」。同步是 7 种排序的前 1000 名取并集，
新仓库通常能进，但**不会立刻可见**。

## 为什么用 github: 安装而不是 npm

`dsh plugin add github:owner/repo` 走 git clone + pnpm link，跳过 npm registry。
对本插件是必要的：它依赖 DSH 内部 API（`contextMenus`、`slots`、typert 描述符），
按 git 分发能让用户拿到与所装 DSH 版本匹配的代码。

如果你同时想发 npm，加一条发布流水线即可（本仓库没有内置，因为需要你的 npm token）：

```bash
npm publish --access public
```

## 已收录于 awesome-dsh-plugin 精选列表

上一步的 `dsh-plugin` topic 只让市场**能扫到**这个仓库；进
[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 列表
（以及它发布的 `dsh-plugin-catalog` 目录）需要另外提 PR，这一步已经完成。

| 项 | 值 |
| --- | --- |
| PR | [#20514](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/20514)（已合并） |
| 合并时间 | 2026-12-03 16:34 UTC / 北京 2026-12-04 00:34 |
| 条目 | `data/plugins/zhishi7u7__dsh-session-delete-lead.yml` |
| 分类 | `session` |

条目文件与后续维护说明见 [`awesome-submission/`](awesome-submission/)。

**以后再改描述**：改自己的那个 yml 并提 PR，**不要**手工编辑两个 README——它们由
`data/plugins/*.yml` 自动生成，手改会与别人的改动相撞。

## 常见问题

- **市场里搜不到**：80% 是漏了 `dsh-plugin` topic；其次是目录还没同步。
- **安装后没反应**：宿主半侧只在 DSH 启动时挂载，必须完全退出进程再开（⌘Q，不是 ⌘W）。
- **pnpm 拦截构建脚本**：本插件无构建步骤、无原生模块，正常不会触发。
- **仓库名不要用 `dsh-session-delete`**：npm 上已有同名第三方包，从 registry 安装会被顶掉。
  当前用 `-lead` 后缀规避。