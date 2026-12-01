# dsh-session-delete-lead

给 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）侧栏的每个会话加一个 **删除对话**。
不是归档——是真的把这条对话从本机清掉。

```
右键任意会话  →  删除对话  →  永久删除
```

---

## 为什么需要它

DSH 的侧栏只有「归档」：会话从列表里藏起来，数据一个字节都不少。一条对话在磁盘上至少是
四份记录——会话正文、逐条投影缓存、旧版聚合投影缓存、工作区登记表里的归属位。**归档一份都不动。**

于是「清理旧对话」「删掉含有敏感内容的会话」「腾出磁盘」这些需求，在 DSH 里没有出口。
这个插件补上的就是那个出口，并且只补这一个洞：**它不碰工作区里的任何文件。**

## 它删什么，不删什么

| | 路径 | 说明 |
| --- | --- | --- |
| ✅ 删除 | `<DSH_HOME>/sessions/<工作区>/session-<id>/` | 会话正文 |
| ✅ 删除 | `<DSH_HOME>/storages/session_projcache/sessions/<id>.json` | 逐条投影缓存 |
| ✅ 摘除 | `<DSH_HOME>/storages/session_projcache.json` 中该 id 的键 | 旧版聚合缓存（遗留布局） |
| ✅ 摘除 | `<DSH_HOME>/storages/workspace.json` 中该 id 的归属 | 经 `detachSession()` 走正规写链 |
| 📝 墓碑 | `<DSH_HOME>/storages/session-delete-tombstones.json` | 记录已删 id，挡住宿主把会话写回来 |
| ❌ 保留 | 工作区目录里由该对话生成的文件 | 代码、文档、导出物，一个都不动 |

一句话：**删的是"这场对话存在过"这件事，不是它做过的事。**

`DSH_HOME` 缺省为 `~/.dsh`，可用环境变量覆盖。

## 安装

### 方式一：一键脚本（推荐）

```bash
tar -xzf dsh-session-delete-lead-portable.tar.gz
cd dsh-session-delete-lead
chmod +x install-macos.sh
./install-macos.sh            # 装进默认 profile：desktop
./install-macos.sh web        # 或装进指定 profile
```

脚本做三件事，全部幂等：

1. 把当前目录打成本地 tarball，放进 `$DSH_HOME/plugins/`
2. 在 profile 的 `package.json` 写入 `dependencies`（`file:` 说明符）与 `dsh.profile.bundles`
3. 用 DSH 自带的 pnpm 真正执行一次 `install`

> **为什么必须用 `file:` 说明符**：写注册表式版本号会让 pnpm 去 npm 解析；本包虽然已发布，
> 但 `file:` 指向本地 tarball 可以避开网络与版本漂移，也保证 pnpm 的 prune 认这个目录。
> 早期版本因为写死了 `"0.1.1"` 且当时尚未发版，pnpm 解析失败 → DSH 回滚 `package.json`
> 并删掉插件，表现为"装完重启就没"。

### 方式二：直接从仓库安装

DSH 插件市场用的就是这种方式，一条命令即可：

```bash
dsh plugin --profile desktop add github:OWNER/REPO
```

仓库打上 `dsh-plugin` 主题之后，就能在 **设置 → 插件 → 市场** 里搜到。
详见 [PUBLISHING.md](PUBLISHING.md)。

### 方式三：从 npm 安装

```bash
cd ~/.dsh/profiles/desktop
pnpm add dsh-session-delete-lead
```

然后把 `dsh-session-delete-lead` 加进同一份 `package.json` 的 `dsh.profile.bundles` 数组。

### 方式四：手动

```bash
PROFILE=~/.dsh/profiles/desktop
DEST="$PROFILE/node_modules/dsh-session-delete-lead"
mkdir -p "$DEST/lib"
cp package.json cordis.patch.yml README.md LICENSE "$DEST/"
cp lib/*.js "$DEST/lib/"
```

再编辑 `$PROFILE/package.json`：

```json
{
  "dependencies": { "dsh-session-delete-lead": "file:../../plugins/dsh-session-delete-lead-0.2.0.tgz" },
  "dsh": { "profile": { "bundles": [ "...", "dsh-session-delete-lead" ] } }
}
```

### 装完必须做的一步

**完全退出 DSH 再打开**（macOS 按 ⌘Q，⌘W 只是关窗口，进程还在）。
宿主半侧只在启动时挂载，浏览器半侧只在启动时编入启动图。

## 验证

1. 侧栏任意会话右键 → 菜单最下方出现红色「删除对话」；
2. `~/.dsh/dsh-session-delete-lead.log` 出现一行
   `{"phase":"apply","package":"dsh-session-delete-lead",...}`；
3. 随便删一条测试会话，日志里应有 `{"phase":"done","ok":true,...}`，
   且 `removed` 里列出两个路径。

## 使用

1. 侧栏某条会话上右键（或行尾的 `…`），菜单最下方出现红色的 **删除对话**。
2. 点击，弹出确认框：

   ```
   永久删除这个对话？
   「重构 csv 导出」的全部聊天记录会从本机删除：会话日志、侧栏缓存、投影记录，
   以及它在工作区里的位置。
   该对话在工作区里生成的文件不受影响。此操作不可撤销，没有回收站。
                                        [ 取消 ]  [ 永久删除 ]
   ```

3. 点「永久删除」→ 成功后窗口关闭，**那一行当场从侧栏消失**，重启也不会回来。

## 安全边界

- **运行中的会话禁止删除**：删之前先问 `workspace/session-activity`（与归档同一个瀑布），
  只要还有进行中的回合、待批准的审批、待回答的提问，就直接拒绝。
  理由：日志正在被追加写入，此时删除会被宿主重新建出来，或只留下半截数据。
  菜单里也会置灰成「删除对话（运行中，先停止）」，不让你白点一次。

  > 关于宿主内存里的 `live` 会话：实测 `live:true` 的会话可以正常删除（宿主并不会
  > 把文件重建出来，只要 `session-activity` 说它没在跑）。所以 `live` 只写进日志，
  > **不作为**阻断条件 —— 拿它当闸门会把正常场景误判成失败。
- **删完立即复查**：路径还在就抛错，绝不谎报成功。
- **先立墓碑再动文件**：删除前先写一条持久记录（`session-delete-tombstones.json`）。
  即使后续步骤被打断，插件下次启动也会按墓碑补删干净。
  中途失败会回滚这条记录，不会留下"没删成却记成已删"。
- **关闭内存里的会话对象**：宿主自己的删除路径就是 `sessions.get(id)?.close()`
  + `sessions.delete(id)`，这里照做。不关的话，那个对象会在下一次落盘时把刚删掉的
  日志原样写回来 —— 这是 0.2.0「删了重启又回来」的根因。
- **先删正文再动登记**：正文删除失败即中止，不会出现"登记没了、数据还在"。
- **写 JSON 一律原子**：临时文件 + rename；首次改动前留 `.bak`。
- **会话 id 先过严格正则**（`session-<uuid>`），不接受任何路径片段。
- **所有错误提示都是中文**，说明发生了什么、下一步该做什么。
- **删除不可撤销**，没有回收站；需要的话自行备份 `~/.dsh/sessions`。

## 命令行工具

附带一个离线补救用的 CLI：

```bash
# 只查看某条会话在盘上还剩什么（只读）
dsh-session-delete-lead residue session-<uuid>

# 彻底删除：内容 + 残留 + 墓碑（处理"删了又回来"）
dsh-session-delete-lead panic session-<uuid>

# 按现有墓碑清扫一遍（启动自愈的离线版）
dsh-session-delete-lead sweep

# 清掉聚合缓存 / 归档 / 置顶集合里的悬挂 id（不删正文）
dsh-session-delete-lead gc session-<uuid>
```

`gc` 改的是 `workspace.json`——运行中的宿主持有内存副本，会在下次落盘时覆盖这种改动，
所以**仍然建议退出 DSH 后再跑**。

## 工作原理

```
dsh-session-delete-lead/
├── cordis.patch.yml     # 往 profile 插入 id: session-delete-lead
├── package.json         # dsh.bundle.patch + dsh.client(platform: web)
├── install-macos.sh     # 打包 + 写 profile + pnpm install
├── uninstall.sh         # 反向操作
├── bin/cli.js           # 离线残留查看 / 清理
├── lib/
│   ├── core.js          # 删除引擎（纯 Node，可单测）
│   ├── index.js         # 宿主半侧（DSH 适配层）
│   └── client.js        # 浏览器半侧（预构建，直接装载）
└── test/core.test.js    # node --test，10 个用例
```

**宿主半侧**提供 `leadSessionDelete` 服务，用 `ctx.typert.register({ face: 'host', invocations })`
声明远程方法 `deleteSession(sessionId)`；浏览器侧用 `remote.$mount({ package, descriptors })`
挂载后调用。

**浏览器半侧**用 `ctx.contextMenus.register({ target: 'session', order: 400 })` 追加一条
`danger` 项，确认框经 `shell.overlay` 插槽渲染，纯 `React.createElement`，不依赖内部 UI 组件。

### 为什么最后必须摘掉侧栏那一行

DSH 的删除是**两套账**：宿主删文件，客户端删行。客户端只在收到宿主广播的
`api-session/removed` 时才移除一行，而一次手动删除没有任何人会去广播它。
不补这一步，结果是文件没了、侧栏那行还在，而且因为归属已删，它会掉进「未分组」，
看起来更像没删掉。`handleSessionRemoved` 正是客户端收到广播时调用的同一个处理函数，
这里直接在本机触发它。

## 开发

```bash
npm test     # node --test，跑 lib/core.js 的用例
```

`lib/core.js` 不 import 任何 cordis / DSH 模块，因此可以在没有 DSH 的机器上直接测。
改动它时先跑测试，再在真机上装一次删一条测试会话。

## 卸载

```bash
./uninstall.sh            # 从 desktop profile 卸载
./uninstall.sh web        # 从指定 profile 卸载
```

卸载不恢复已删除的会话数据。

## 已知限制

- 不能删当前正在看的这条（会被"宿主仍持有句柄"的闸门挡住），请先关掉它的标签页。
- 依赖 DSH 内部 API（`contextMenus`、`slots`、`sessions`、typert 描述符），
  升级 DSH 大版本后可能需要跟着改。升级后先右键试一次，能弹确认框即基本正常。
- 归档集合 / 置顶集合里的悬挂 id：由 `workspaceRegistry.detachSession` 与
  `bin/cli.js gc` 处理，前者覆盖常规路径，后者用于事后补救。
- 纯 JS，无原生模块，Apple Silicon / Intel / Windows / Linux 通用。

## 兼容性

- DSH 桌面版（Electron）
- 插件版本 0.2.0
- 无运行时依赖（只用 Node 内置 `fs` / `os` / `path`）

## License

MIT
