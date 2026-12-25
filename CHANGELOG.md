# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 未发布（当前安装版本仍为 0.3.0）

### 新增

- 设置 → **批量删除对话**：选择工作区、多选对话、二次确认后逐条永久删除，
  带全选/清空、进度、失败原因与运行中对话跳过；复用原有单条删除的全部护栏与墓碑机制。
- 宿主新增 `listWorkspaces()` 远程方法，返回工作区及其对话 id / 创建时间；
  新增纯函数 `projectWorkspaces()` 并补单测（17 个用例）。
- 修复远程返回值解包：远程调用返回 `{ ok, value }` 信封，设置页此前直接读
  `result.workspaces` 导致工作区列表为空；同时修正 `listKnown` 的同类解包。

## 0.3.0

把 0.2.2～0.2.5 四个版本的修复正式并入仓库源码。

**为什么单独发一版**：这四个版本的代码此前只存在于本地 tarball 里（`$DSH_HOME/plugins/`
下的 `0.2.3` / `0.2.4` / `0.2.5`），git 里的 `main` 一直停在 0.2.1。也就是说，
**GitHub 上公开的源码带着 0.2.4 已经定位到的两个真实缺陷**：会话摘不掉、日志被写回。

### 并入的修复

- 0.2.2 补发 `api-session/removed`，侧栏那一行当场消失，不再掉进「未分组」
- 0.2.3 清扫判据从「未登记」改为「宿主不存在」（`listKnown` 取补集）
- 0.2.4 改用 `detachEntered` 真正摘掉内存会话；顺序改为**先摘内存、等 writer 关干净、再删文件**
- 0.2.5 补 `listKnown` descriptor（此前 `?.()` 永远短路）；墓碑写入改原子；
  启动自愈顺序与延迟修正；置顶/归档集合同步清理

### 仓库侧

- `test` 纳入 `files`，安装后可直接 `npm test` 验证（16 个用例）
- README 修正三处失实表述：npm 安装方式标注为"暂不可用"（registry 上返回 404）、
  手动安装示例的 tarball 版本号、以及「关闭内存会话对象」一段——原文写的是
  `sessions.get(id)?.close()`，而这正是 0.2.4 证明**根本不存在**的接口
- 补上 `listKnown` 与「先摘内存再删文件」的说明，让文档与代码一致

## 0.2.5

代码审计后的一轮修正。0.2.4 有几个「看起来在工作、其实从未执行」的缺陷。

### 修复

- **客户端漏声明 `listKnown`**：`api-gateway` 的 `installMethods` 只安装
  `DESCRIPTORS` 里列出的方法，没声明的在客户端就是 `undefined`。0.2.4 的客户端
  只声明了 `deleteSession`，于是 `lookup()?.listKnown?.()` 永远走短路分支，
  **清扫逻辑一次都没跑过**。现在补上 descriptor，并在方法缺失时打警告而不是静默跳过。

- **`removePayload` 复查时序错误**：writer 的 `close()` 是异步的，drain 可能发生在
  `rm` 之后几毫秒。原来删完立刻复查，看到"空的"就 break，正好漏掉这次回写。
  现在复查前先等一拍，发现复活就再删一轮（最多 6 轮），仍不干净才报错。

- **墓碑写入非原子**：`persistTombstones` 直接覆盖写。墓碑是「已删」的唯一凭据，
  写坏一次就等于永久失效（`readTombstones` 对损坏文件返回空表，自愈从此不生效）。
  改为临时文件 + rename。

- **启动自愈顺序颠倒**：原来先 `sweepTombstones`（删文件）再 `dropSession`（摘内存），
  与 `run()` 里刚修好的顺序相反，writer 的 drain 会重建文件。现在先摘内存、等一拍、
  再删文件。同时把自愈从"立即执行"改为延迟 2 秒——`apply` 时 registry 和 sessions
  往往还没就绪。

- **置顶 / 归档集合没清**：删除后 `pinnedSessionIds` / `archivedSessionIds` 里的 id
  会变成悬挂条目，重启后置顶区出现空白行。现在走 `registry.unpinSession` /
  `unarchiveSession` 的正规写链同步清理。

### 新增

- **补上测试**：`package.json` 的 `test` 脚本指向 `test/core.test.js`，但这个文件
  从来不存在（`npm test` 直接报 "Could not find"）。现在补齐 13 个用例，覆盖删除、
  幂等、回写竞争、墓碑原子性、清扫、登记表清理、id 防护。

## 0.2.4

修掉「删掉的对话过一会儿又出现在侧栏」的真正根因。

### 修复

- **宿主内存里的会话从未被移除**：`dropSession` 写的是
  `sessions.get(id)?.close()` + `sessions.map.delete(id)`，但 DSH 的
  `SessionStore` 里这两个成员都不存在——`close()` 是 undefined（可选链直接跳过），
  `map` 是 undefined 而判断写的是 `!== null`，于是照样走到底、**return true**。
  日志里的 `dropped: true` 是假象，会话一直活在内存里，继续被列进侧栏、继续被落盘。
  现在改为走 store 自己的 detach：`store.get(id)` 取 entry →
  `sessions.detachEntered(entry)`，它会 `store.delete(id)`、清 attachments，
  并 emit `session/disposed`。摘完还复查一次，查得到就返回 false，不再谎报成功。

- **顺序颠倒导致文件被写回**：持久化 writer 监听 `session/disposed`，收到后调
  `close()`，而 `close()` 第一件事是 `drainLive()` 把缓冲区写盘。原来先删文件、
  后摘会话，这次 drain 就把刚删掉的日志原样重建。现在改为**先摘内存、等 writer
  关干净、再删文件**（新增 `settleWriter`）。

- **`listKnown` 用错了枚举接口**：`sessions.values()` 不存在，正确的是
  `sessions.list()`。原来那一路永远返回空集，导致「已知会话」只剩磁盘和登记表，
  客户端镜像校对时判据失真。

## 0.2.3

修正 0.2.2 里一处方向写反的判据。

### 修复

- **清扫会误伤真实会话**：0.2.2 的 `listStale` 用「不在工作区登记表里」当孤儿判据。
  但登记表不是全集——磁盘上还留着会话目录、只是没被登记进任何工作区的会话是**真实数据**
  （例如旧目录 `~/Documents/deepseek 工作区` 下的会话、子代理会话），按旧判据会被
  从侧栏摘掉，看起来就像"凭空消失"。
  现在改为 `listKnown`：返回宿主此刻确实存在的会话全集（登记表 ∪ 内存 ∪ 磁盘目录），
  客户端取**补集**去清扫——只有宿主哪儿都找不到的行才会被摘掉。
- 判据从「未登记」改为「不存在」，只清理真正的残影。

## 0.2.2

修掉「删掉的对话还留在侧栏、掉进未分组」这个尾巴。

### 修复

- **删完那一行还在，还落进「未分组」**：宿主只在 `session/disposed` 时广播
  `api-session/removed`，而手动删除是直接摘掉会话对象，不走 dispose，于是没有任何
  一方广播它。文件删了、`workspace.json` 归属也摘了，客户端镜像却还留着那一行，
  没有归属可挂，只能显示成「未分组」。
  现在删除流程末尾由宿主补发一次 `api-session/removed`，侧栏那一行当场消失。
- **旧痕迹自愈**：新增 `leadSessionDelete.listStale`（宿主列出「磁盘上没有、登记表里也
  没有」的会话目录 id），浏览器半侧在插件挂载时对一次客户端镜像，把残留行摘掉。
  以前用旧版插件删过的会话留下的孤儿行，这次升级后首次加载就会被清掉。

## 0.2.1

修掉 0.2.0 最要命的一个缺陷：**删除之后，宿主会把会话写回来。**

### 修复

- **删了又回来**：宿主在内存里长期持有会话对象，删完文件后，下一次落盘
  （节流写回、切换标签页、退出程序）就把日志重新写了出来，侧栏那一行也跟着回来。
  现在删除会：
  1. 先写一条**墓碑**（`storages/session-delete-tombstones.json`），再动文件；
  2. 删完调 `sessions.get(id)?.close()` + `sessions.delete(id)`，把内存对象关掉；
  3. 插件启动时按墓碑**自愈清扫**，把已经被写回来的会话再删一次。
- 删除中途失败会回滚墓碑，不会留下"没删成却记成已删"的状态。
- 墓碑不过期：除非手动 `clearTombstone`，否则已删会话永远是已删。

### 新增

- CLI 加两个命令：`panic <id>`（彻底删除并立墓碑）、`sweep`（按墓碑清扫一遍）。
- 6 个新单测覆盖墓碑、清扫、幂等、损坏容错与非法 id 防护（共 16 个用例）。

## 0.2.0

面向公开使用的第一个版本。修掉了 0.1.1 里三个会让插件"看起来装了、其实不可靠"的问题。

### 修复

- **安装后重启即消失**：安装脚本写的是注册表式版本号 `"0.1.1"`，而这个包不在 npm 上，
  pnpm 解析失败后 DSH 的 profile 管理器会回滚 `package.json` 并 prune 掉
  `node_modules` 里的插件。改用 `file:` 指向本地 tarball，并真正执行一次
  `pnpm install`。
- **旧版聚合投影缓存残留**：`storages/session_projcache.json` 里仍保留被删会话的完整
  记录（含标题与权限配置）。现在删除时会一并摘掉该键。
- **测试永不失败**：`removePayload` 在什么都没删到时原本会抛出"可能已被删过"，
  但这属于正常情况（例如已经删过），改为返回空数组，由调用方决定是否报错。
- **确认框未被回收**：`ctx.slots.register` 现在交给 `ctx.effect` 管理，插件卸载时
  一起撤掉。
- **运行中的会话可能被删**：护栏只查 `workspace/session-activity`。实测确认这才是
  正确的判据——`live:true`（宿主内存里还留着会话对象）并不等于"正在跑"，
  这类会话删除会干净完成、宿主不会把文件重建出来。因此 `live` 只记入日志，
  不参与准入判断。

### 变更

- 删除引擎抽到 `lib/core.js`，不依赖 DSH 运行时，可用 `node --test` 直接验证
  （10 个用例，覆盖正常删除、邻居隔离、幂等、备份）。
- 新增 `uninstall.sh`。
- 新增命令行工具 `bin/cli.js`：`residue` 查残留、`gc` 清残留。
- 写 `workspace.json` / `session_projcache.json` 一律走「临时文件 + rename」，
  并在首次改动前留 `.bak`。
- 安装脚本不再把 `package.json` 的结构写死：只在缺备份时留一份 `.bak`，
  反复执行不会覆盖成"已改过"的版本。

## 0.1.1

首个可运行版本。
