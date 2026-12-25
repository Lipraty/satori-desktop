# Audit Plan

这是全仓库的目标、派工和验收记录。所有工作完成后都在这里打勾，留下能复核的依据。**列入计划不代表已授权修改；有代码不代表已验收。**

## 总目标

**目标是减少 100% 的无用代码、过度封装和没必要的抽象。** 需要消除的是无用的部分，不是必要的结构。功能更完整、边界更清楚、代码更易读时，局部增加代码也可以是正确的结果。

以 [CONTEXT.md](_docs/CONTEXT.md) 的词表、决策、未决和不做为总纲。SAD 和 SAS 是同一套 Cordis 插件的不同组合。关掉界面仍然是 IM，换掉 Chat 不必改 IM，换掉传输不必改业务，接入远端不改变本机权限。用户的项目、历史和已确认的功能都要保住。

从最小的事实开始组织系统。一个事实由一处持有，一条规则由一处解释。资源回答「现在是什么」，事件回答「发生过什么」，操作结果回答「这次操作怎么样」。沿一次真实使用追到来源，消费者能直接用就到此为止。共同的机制集中在它所属的层，具体业务用最直接的方式组合；增加一种能力不应该沿途修改每一层。

**以「删掉 99% 的代码，功能保持不变」追问全仓。** 早先估计能从约 15k 行减到约 5.5k 行。5.5k 不是下限，剩下的每一行照样要问。数字不是配额或过关线。收尾按 A01 同口径比较 TS/JS 和 Vue 脚本，模板、样式分列。移动、归档、改后缀、转生成、挪进依赖、压行和断开功能都不算删。

## 如何判断实现

- 先当旧实现不存在，从上游和已确认的需求推导应该有什么，再回看旧代码核实业务。编译错误指出断开的调用，不决定该恢复什么。
- 复用是默认。只有用户明确要求变化的位置，才能改变原有契约。不要把一个局部需求自动传播到其他关联概念。
- 实现者和独立审查者都要逐行问「为什么」。功能有必要，不能替其中任何一行证明必要。审现有实现能删什么，不另写一份「最小实现」作比较。
- 从消费者角度验证：原有使用者不需要修改什么？新使用者只需要增加什么？把两者放在同一个程序里验证，不只编译提供者。
- 只在真正的信任边界处理不可信输入。进程内已成立的事实不逐层猜测或再验。错误发生在能判断失败的地方；区分缺失、失败和结果未知。不能以简化为由牺牲权限、并发正确性、数据完整性或故障恢复。

### 能不能删？

1. **这个插件的目的是什么，本质上做哪件事？** 插件划分已定，不评判插件去留。为什么要这么多文件，为什么不是一个？从第二个文件开始，逐个说明独立存在比在原处直接写好在哪里。反过来，把文件拼起来消除了什么工作？
2. **这个概念能不能根本不存在？** 为什么叫这个名字？为什么是这个类型、这个 class、这个函数、这个签名？参数从哪来，返回值谁读？能用已有的词、已有的值、已有的 API 直接写，为什么要绕一层？删完再看哪些调用、状态、转换、文件和依赖随之失去用途。
3. **能不能一行搞定？** 指能否直接表达一个动作，不是把代码挤成一行。对象照常分行，保留清楚的变量名、留白和自然的控制流。把多个动作塞进长表达式、藏进新函数，或牺牲文件组织、可读性与上游范式，都不算简单。
4. **为什么请求完 API 还要这个 `if`？为什么这里要 `try`？** 对照真实返回值和上游已经做的事，给出触发该分支的输入或时序。这里能处理什么失败？让错误直接传播会怎样？`finally` 具体释放什么？不能以「保险」作答，也不能删去真实的权限检查、取消、清理和错误反馈。
5. **为什么还要下一行？** 例如事件里的 Guild 已有唯一键，直接 `upsert` 后为什么再读？为判断存在、为取关联所需的 `uid`、为读取改名前的旧值，是三件不同的事。逐次指明谁在这条路径上需要哪些字段；不能用另一条路径需要完整资源，证明这里也得展开所有关系。

每轮从真实操作顺着调用读到底。记录最能说明问题的原代码位置、可整段消失的工作和删后仍成立的依据；保留额外步骤要指出删掉会破坏的具体行为。逐行问，不逐行写报告。证据不足就列明缺什么，不把建议当成已删或已验收。

### 每一项都要审的代码质量

- **范式与 DX**：先读上游的公开用法。Cordis 用 Service、inject、effect 和作用域管理能力；Satori 用 Adapter、Bot、Session 和 Element；Vue 用组件、响应式和生命周期表达界面。扩展通过贡献完成。即使代码更短，拦截、全局改写或另造同一机制也不合格。
- **文件与目录**：从包入口就能看出提供什么、谁拥有行为、应去哪里修改。按职责和共同变化的原因组织，紧密相关的代码相邻；独立的算法、平台边界和界面有清楚的位置。既不把所有实现拍进 `index.ts`，也不把一次操作拆成逐层转发的小文件。移动前后检查公开入口、依赖方向、直接调用方和残留文件。
- **命名**：从目录、文件、类型、字段、函数到事件、HTTP 路由和界面文案，逐个对照词表和真实语义。名字直接说明操作对象和结果，区分资源、动作、事件。不能因为内部多了一步就发明一个业务动词。对端字段保留真实形状，未知处明确指出。
- **代码本身**：从调用处能顺着读完正常路径，分支有具体业务原因，副作用、资源释放和失败语义可见。保留必要的类型、分行、留白、注释与边界；不用压行、晦涩类型运算、断言链或通用工具掩盖模型问题。检查重复查询、遍历、复制、订阅、渲染和无界积累，不为假想优化增加状态。
- **完整性**：判断一次改动看整条使用路径。旧入口、依赖、测试和文档不能继续指向另一套行为；真正必要的复杂度要有能复现的场景。看不见的功能、异常路径和可选组合不能因演示正常而略过。

## 怎样执行和记录

统筹者负责目标、需求、派工、验收、记录和最终复核，不写业务代码。实现和审查使用不同的新会话，复验也不沿用实现会话。

1. **建立目标**。统筹者持有全局设计、依赖关系和最终验收。先列使用者、现有行为、事实归属和不做什么。下列编号是独立验收单位，不是文件清单。涉及多个可独立成败的行为，先在原编号下拆成子项，再派活。
2. **细化需求**。开工前在条目下补足依据、允许修改的路径、只读参考、直接调用方、前置项、要保留的反例和验收方式。设计空白先与用户确认；旧文档、旧实现、审查者的偏好都不能替用户决定。需要越界，连同依赖、锁文件和文档，先停下说明原因。
3. **按需求派活**。实现与独立审查分别交给新的 GPT-6.2 Sol 会话。任务书第一段直接摘录本计划的对应条目；第二段由统筹者写本轮详细需求，列明真实调用方、授权路径、要保留的行为、已确认反例和可观察的验收结果。原文不能用编号或概括代替，也不因摘录整条就扩大本轮范围。独立项可并行；共享契约先确定，同一修改范围只有一位负责人。大段旧实现退出时，先明确需保留的功能，再让新会话按需求实现，不把旧结构当范本。
4. **启动独立验收**。实现者先交实际变化和验证结果。审查者只读，拿原始需求、上游契约、改动和调用方，独立判断，不继承实现者的结论。只审本次引入的差异，追到真实消费者。给出原本合法、现在却被拒绝的具体反例，或应拒绝却被放过的输入。对每个覆盖指出哪句需求要求它；优先考虑删除。区分确定问题、上游既有行为和待确认设计。
5. **退回与复验**。统筹者核对反例，先检查验收本身。未通过就记录原因，带原需求和已确认反例开新会话修改，再由独立会话验收，直到达标。改动影响已通过项时重新打开相关项。不得用放宽断言、恢复旧接口或新增未决状态消除失败。
6. **全盘设计审查**。局部验收之后，单独按 Z04 从原始需求和上游能力重新推导整个项目。统筹者亲自通读全局，决定哪些局部设计需要整体推翻。局部通过不替代全局成立，综合 Code Review 不能替代这一轮。只有通过才将 `[ ]` 改为 `[x]`；确认无需改动也要有证据。

每轮在原条目下追加一条简短记录，保留失败和改向的依据，不另开平行清单：

> 日期 / 轮次 · 依据与范围 · 实现会话及实际变化 · 独立验收会话、场景和结果 · 统筹复核 / 阻塞与下一步

验证写清运行了什么、观察到了什么，未运行明确注明。涉及交互看真实界面；涉及写操作用隔离环境。真实 QQ 只允许查询状态、会话、历史和只读 WebSocket 握手，不发送、删除、标记已读或刷新二维码。记录不得含私信、凭据或运行数据。

---

# Change List

**起点**：五个 Yarn 补丁已移除，八个本地 `portal:` 仍在。协议已冻结；`packages/im/src` 目前是服务入口和表定义，下游仍有旧调用。先查依赖与消费方，再从 Account、Login 打通本地收信；Muon / mRPC、配置和 Element 可沿各自边界并行。远程和界面复用已经验收的本地事实。下列勾表示本轮验收，不追认历史上的通过记录。

## 01 · 全仓范围与依赖

- [x] **A01 功能与规模基线** — 按 `packages/*`、`boilerplate`、`launcher` 列出实际入口、消费者、已断开的功能和验证方式。区分手写源码、Vue 脚本、模板、样式、生成物、归档及测试，记录可复算的统计口径和数值。
  - BaselineReview 复验 15 包、开发和发行入口、调用方及统计通过。统筹仅签收盘点。
  - 2026-12-18 / 1 · 统筹在派工前按上列三个目录计物理行（含注释空行，不计末尾换行产生的空行），排除 `node_modules/dist/out/.vite/.yarn/.git`。`[mc]?[jt]sx?` 10541，Vue 脚本 2078，模板含 HTML 1868，样式含 CSS/SCSS 242，Vue 块外 95。按行首顶层标签分块，首尾标签计入块内。`im/arcived` 2365 另计，范围内测试 0；构建脚本、入库 UI 基础组件随源码计，产物不计。入口和断点按下表复核，不能将断开的 IM 计为精简。

  | 工作区与实际入口（包默认 `src/index.ts`） | 消费者和起点断点 | 验证 |
  | --- | --- | --- |
  | `boilerplate/cordis.yml` → `config` → `satoriapp.yml` | Node 和桌面项目；当前加载、编辑、状态依赖已撤销的 Spec/Include 接口 | K01–06、L02 |
  | `launcher/src/main.mjs`、`build/{develop,bundle}.mjs` | Electron、开发启动、离线安装；发行不可依赖工作区 | L03–05 |
  | `electron`、`electron/early` | Launcher、UI、IPC；协议注册必须早于 ready | L01、R05 |
  | `protocol`、`im` | Chat、媒体、建议、Client、Server；现仅注册表，三个子入口不存在 | P01–04、I01–06、M、C |
  | `adapter-crossgram-qqnt`、`/login` | Satori、Network，默认未开平台实例 | E01–02、K06 |
  | `element`、`/browser`、`im-storage` | Chat、建议、桌面和网络媒体；`im/internal`、`im/media` 断开，Element 顶层动态求值受 CSP 限制 | E03–07 |
  | `rpc`、`rpc-http`（浏览器 `src/client.ts`）、`rpc-ipc` | 服务端路由与 UI；Muon 未导出 `createObserver` | R01–06 |
  | `ui/ui/index.ts`、`ui/server`、`/schemes`、`/build` | 浏览器入口、宿主交付、桌面、构建；RPC 和媒体阻塞联调 | U01–03、Z02 |
  | `chat`、`/shared`、`reply-suggestions` | Chat、Person、可选建议；引用旧列表、置顶、未读与历史接口 | U04–07 |
  | `client`、`server` | 远程来源和 SAP 对外入口；仍消费旧身份、操作和事件 | S01–04 |

  - 2026-12-18 / 2 · BaselineAcceptance 退回入口遗漏。复算 Vue、模板、样式、归档一致，TS/JS 多 23 行对应派工中 QQNT 和缓存改动。保留派工前数值。按文件系统递归，包括未入库源码，不计 JSON/YAML。`ui/ui/components/ui` 在总数内含 TS 170、Vue 脚本 743、模板 578、块外 54。构建产物另列：UI 的 `dist/{preload.cjs,web}`、各插件 `dist` 入口/清单/素材、Launcher 的 `.vite/build` 主程序与 `out` 中 Bundle、离线包及 Electron 应用；存在不代表可用。
  - 派工前分包 TS/JS（不含 Vue）：QQNT 1161，Chat 1084，Client 315，Config 1574，Electron 345，Element 73，IM 157，存储 381，协议 88，建议 184，RPC 903，HTTP 430，IPC 375，Server 242，UI 2009，Launcher 1220，Boilerplate 0。
  - 默认桌面开 Electron/IPC，不开监听；Node 开监听与原生 SP Server，UI `http: false`、RPC HTTP 关闭。外部 Adapter、Client、SAP Server 均默认停用。QQNT 登录贡献独立启用，`scripts/serve.mjs` 单独组合 Core 与 SP Server。建议已安装但不默认启用。
  - UI 由 `ui/ui/browser.ts` 启动，`ui/src/electron/preload.ts` 连接 IPC；Config、Chat、QQNT、建议贡献入口并消费 RPC。UI HTTP 直接使用 Config；Config Network 依赖旧 IM 资料操作和 Element；建议 UI 使用 Chat `/shared` 与协议。Launcher 的 `build/packages.mjs` 处理包，`forge.config.mts` 挂载发行钩子，`vite.main.config.mts` 构建 `.vite/build/main.mjs`。

- [x] **A02 Cordis 实例** — 沿应用与 Database 的类型和运行时解析追到实际来源。验收同一作用域的 `ctx.database` 能由上游自然提供，`IMService` 可注入并建表；不在 IM 重复声明服务或只掩盖类型分裂。
  - 2026-12-18 / 2 · PackDependencies 实现，PackagingReview 在开发目录和断网迁移安装中复核单一 Cordis、聚焦类型、IM 注入、11 表查询及服务撤销通过。下一轮更新归档须复验。
- [x] **A03 本地依赖** — 逐个核对 Satori 五个、Database 三个本地引用与发布包的实际差异，保留必要修复的复现用例、归属和退出条件。分别验证开发联调与脱离工作区安装，不把换链接形式当成修复。
  - ArchiveFinal 复验八包开发与脱仓离线 immutable 安装一致，均为单一 Cordis，复合索引与真实 Core 临时 Blob 重复读/取消重读/撤销通过。首次发现开发安装未刷新，统筹执行 yarn install --immutable 后复验通过，仍有 peer 警告。
  - CoreIndexes 原生关系索引展开完成，实测普通/复合关系，原七包不变，新增 Database Core 第八份本地归档。
  - 用户批准增加 Database Core 临时归档，解决普通索引对关系字段未展开的问题。核对同现有七包的离线固定和发行退出条件，待改后重验。
  - ArchiveReview：七包 30 个 lib 文件与上游构建及安装逐字节一致，含 Client 新依赖的锁离线 immutable 通过，迁出源目录的独立 Bundle 重验精确版本、单 Cordis 与 Muon 回放通过。正式发布覆盖各实际契约和修复后逐个解除固定。
  - InstallRefresh 已用现有脚本重打包七包并更新锁。immutable 通过，Core/SQLite/Muon 逐文件相符，单 Cordis、安装后 filter 连续回放通过，有 peer 警告。
  - 2026-12-18 / 4 · 统一重打包七份本地源码，更新根锁，验证实际开发安装、空缓存独立安装及修正后的 Muon 连续回放。只用已授权现有流程，不改 README 或外部仓库。
  - OfflinePackaging 和 PackageAcceptance 独立验证七包归档、等价版本、空缓存断网、单 Cordis、显式解除固定和升级失败回滚通过。待重新纳入 MuonContainers 最新构建。
  - 2026-12-18 / 1 · A02–03 只读追踪根依赖、八个上游入口和 IM 注入；隔离对比已发布版本与开发目录。不能靠在 IM 重新声明 database 通过。依赖、锁文件、外部仓库修改须另议。
  - DependencyOrigins · Cordis rc.15 三份构造器不同，Database 的 peer 版本使 Context 类型分裂；共享依赖的隔离安装通过类型、注入、建表、撤销。Database Core 4.2.0 和 SQL Utils 6.2.1 的发布版运行代码相同。SQLite 6.0.0 缺本地写锁、组合唯一约束及 bigint 修复。Satori 五包中四包对应大版本未发布，Element 同版导出不同。Gateway 回环验证 metadata、登录发现、查询、上传、内部方法通过。
  - 2026-12-18 / 2 · 用户授权根 `package.json`、`yarn.lock`、现有 `launcher/build` 打包流程。Database Core、SQL Utils 用发布版；其余六包从本地打包安装，开发和 Bundle 不再经 portal 解析第二份 Cordis。验收普通安装、隔离项目和身份，禁止改外部仓库及冻结契约。
  - 2026-12-18 / 3 · PackagingReview 退回：Bundle 中将 Core 的范围改为对应精确版本后会错误请求 registry。按根包名锁定本地包并保持显式升级可解除；纳入用户授权的 `../muon`、SQLite 与 Core 新构建。干净检出先 `node launcher/build/dependencies.mjs`，再 `yarn install`。README 未获授权。
- [ ] **A04 无补丁运行** — 分别追踪 Cordis 退出与状态、Spec 加载、Include 编辑、Element 加载、Muon 观察的实际消费者。正常退出和插件卸载均释放资源；缺口归入下列对应项，不恢复一套私有 Cordis。
  - TransportComposition 验证 Electron 正常 app.quit() 后根作用域、HTTP listener、三个 Bot 都结束，退出码 0；CLI 与 Element 边界单列。
  - 只读核实真正的默认 Node 和 Electron 项目是否能创建需要的 HTTP/WS 连接。要用脱仓生产依赖，不凭仓内提升判定。
  - ElectronReview 确认 Launcher 正常显式退出执行根释放一次。Cordis 释放函数抛错时根 dispose 仍兑现，区别于 quitAfter 自身拒绝。
  - ProjectResolution 观察到官方 CLI 直接 SIGTERM 未运行释放回调，Launcher 的 startProject 显式 dispose 则执行。需区分上游 CLI 和本应用真实退出。
- [ ] **A05 包边界** — 核对声明依赖、导出、构建入口和模板引用。逐一处理 `im/conversation`、`im/internal`、`im/media` 等悬空入口及其调用方。区分未完成的迁移、已退役实现和仍有用户的能力；不能靠归档、空实现或兼容导出交差。
  - RuntimePackages 已移除 Client、IM 未使用直接依赖和 ./conversation 出口，HostDependencyCheck 脱仓复验 ./internal、./media、chat/shared 与退役入口通过。Boilerplate 出站缺 peer 归 L02，不能签收生产闭环。
  - RuntimePackages 脱仓生产 Node 首次暴露 @cordisjs/http 可选 undici 缺失；不得以 --expose-internals 代替普通启动。需独立核实默认项目、声明与宿主差异。
  - DeveloperDelivery 用独立真实扩展、打包及 Chromium 验证运行时 Bundle 不需要开发声明；不能把它当 SDK。源码对外类型依赖宿主别名及正式发布声明另属开发交付，不假称已有完整 SDK。
  - PackageEdges 实核 15 包 24 个源码入口均存在，IM 内部 ./conversation 已无包外调用，./internal、./media 和 chat/shared 有活跃消费者。发行包开发用途需先与运行时 Bundle 区分，按实际外部消费验收。此项不是独立 Z04。
  - 现有 Client 直接使用 Satori Bot，批准按既有依赖范围补 @satorijs/core 和同步锁。
  - DeclarationsReview 通过无 UI 的 Config、无 Electron 的 UI 和可选 peer。建议依赖变动后 immutable 锁待统一更新。
  - 用户已批准现有直接依赖对齐，Config 为声明落盘核对直接使用 yaml，建议插件为隐私文本提取直接使用 @cordisjs/element。由各自实现修改所在清单，归档和锁统一更新。
  - PackageDeclarations 调整 Chat、建议、Config 和 UI 的清单及锁，无新增第三方包，独立生产组合及 PnP 通过，待复验。
  - 2026-12-18 / 1 · 包导出逐项核对，缺 `im/conversation`（Chat 后端）、`im/internal`（Chat 头像与气泡、Client、Element、Storage、Server、UI 桌面和 HTTP）、`im/media`（Storage、Server、UI 桌面和 HTTP）。UI Electron 还直接用 IM。依赖核查包括 Config → Element/UI、建议 → Chat/协议、UI → Config/Electron/IPC；QQNT 独立脚本的两个 Server 属开发依赖。
  - 用户仅批准 `packages/*/package.json` 和 `yarn.lock` 对齐直接依赖、清理没有消费者的悬空导出，不增加第三方库。README 保持不变。


## 02 · SP、SAP 与存储模型

以 [CONTEXT](_docs/CONTEXT.md) 定方向，以用户确认的 [协议声明](packages/protocol/src/universal.ts) 和 [表定义](packages/im/src/model.ts) 核对实际契约。协议和资源模型只读审查。若现有协议确实不能表达需求，先说明消费端为什么也不能解决、最小改动及兼容性影响，取得明确同意再改。

- [x] **P01 上游不变** — 同程序内只用 SP 的调用者仍可构造只有 `id` 的消息和不带 `account` 的事件；类型、操作表和枚举不受导入 SAP 影响。现成 SP 实现只补五个操作即可接入。
- [x] **P02 入口与操作** — 直接导入和 `Universal` 均可用。客户端按方法名找操作、服务端按操作取参数，保留 SP 表单和字段顺序。核对 `account.get`、`conversation.get`、`conversation.set`、`message.read`、`message.hide` 的参数和结果；`getAccount` 接收可选 Login，更新会话用 Conversation。
  - 2026-12-18 / 1 · ProtocolAcceptance 独立用 TS 同程序和运行时断言复核 P01–02 通过，仅签收协议，不签收旧消费端。
  - 2026-12-18 / 1 · 统筹用 Node + TypeScript 内存程序同测 SP 与 SAP：仅 `id` 的消息、引用、撤回，不带 Account 的 SP 事件，现成实现加五个方法，群聊/私聊角色分离均通过。导入前后 SP 37 个操作不变，SAP 42 个，枚举与原操作引用一致，表单、方法名反查、五个操作参数顺序和返回类型通过。实际 `server/src/actions.ts` 仍按旧方法选身份，`client/src/remote.ts` 仍按旧方法处理 204，转 S01/S03；P03 的实际事件分发、P04 的持久化不由此证明。
- [x] **P03 资源提升** — 用群消息、私聊、只有 `id` 的引用和撤回事件核对登录者、发送者、成员、操作者与频道。线上按 SP 提升，数据库保留关联；不为拍平再存同义列，不把 SAP 新增字段递归要求到所有 SP 引用上。
  - SessionAudit 与 ServerReview 分别复验真实 Session、线上事件和存储关联的群聊、私聊、撤回、引用、资源分角与提升，均通过。
  - ServerReview 真实 HTTP/WS、SQLite 验证群聊、私聊、引用和撤回线上提升正确，权限 bigint 无损；完整事件关联待验。
- [x] **P04 资源与事件表** — 逐项核对十种资源和 `im_events` 的建表、关联读写与恢复。`UID<Universal.…>` 表达本地自增主键，和平台 `id`、运行期 `sn`、消息 `seq` 分开；数据库类型不再定义一遍协议。用真实的关联查询证明结果正确，而不只验证建表成功。
  - RelationsReview、WritesAcceptance 和 SessionDelivery 已覆盖十一表、自增、原生关联、跨身份、缺省平台 ID、同毫秒和大整数排序与离线重开。查询计划的性能问题单列 M04，不在此改变模型。
  - 2026-12-18 / 1 · P01–04 只读。分别从原生 SP 消费者与隔离 SQLite 关联验证，覆盖不在列表中的历史和一个人多个 Login。协议、表、存储关联和迁移在用户确认设计前不动。
  - TableRelations · 临时 SQLite 十种资源及事件建表、关联和重开通过，但 Account 仅有自增主键及多对多关联，驱动生成 `(*) VALUES ()`，指定测试 UID 才能继续。不能加业务列迁就驱动。`seq` 文本排序为 10、9，缺省消息 ID 变空串。P04 未通过。
  - ModelAcceptance 重现自增 SQL 错误、缺省值偏差和嵌套关联的类型推导缺口。SqliteDefault 在授权的 `../database/packages/sqlite` 修复空列 INSERT，单包 271 项通过。中文 Issue 经用户确认后发布 [#149](https://github.com/cordiverse/database/issues/149)。
  - 2026-12-18 / 2 · 按 D01、D02 确认范围，只改 `packages/protocol/src/universal.ts` 与 `packages/im/src/model.ts`，不改原 SP、方法、事件和 UID 包装。验收原 SP 调用者、五个关联和四组唯一约束、User/Guild 存储 ID、编辑内容及重开。其余设计继续冻结。
  - SqliteReview 复验发布问题的空行、默认值、自动主键、父子关系和原 Account 多对多写入通过。ResourceRelations 按授权完成五关联、唯一约束及 history；隔离 SQL 重开通过，待独立复验。
  - RelationsReview 重验原 SP、37 个操作与 SAP 五项通过。SQLite 十一表、六组唯一约束、独立历史、事件、多身份、解绑重绑、JSON 编辑、重开通过。SAP 旧类型导出的 `Channel.Type` 不再随新接口导出，QQNT 等实际使用者来自 Satori Core，不受影响；不自行补命名空间。缺省消息 ID 和排序仍须验证真实读写。
- [x] **P05 既有数据** — 查明旧项目和当前模型之间哪些数据需要保留。先确认迁移范围和失败恢复方式，再用隔离副本核对身份、消息、会话、阅读与附件；不得以删库重建替代。
  - 2026-12-18 / 1 · 只读 `im/arcived/{store,native/model}.ts`：旧 `sad_im_*` 六表包括绑定来源、资源、列表、阅读和消息，另有 `im_native_*` 私聊、成员、附件授权三表。旧消息主键为字符串，不能直接当新自增键；旧库只保存最后一版内容，不能恢复未记录的编辑。尚未决定迁移范围，未触碰实际数据。
  - 用户决定：开发期无需要迁移的数据，不实施旧库迁移，不碰现有库。旧项目配置与升级恢复仍属 L04–05。

## 03 · IM：从本机身份到可读的消息

2026-12-18 / 1 · 先核对已确认的 UID 表与 Database 原生关联写法，禁止二次声明数据库类型。I01–02 首轮仅 `packages/im/src`（不动模型），先做原生身份、Account 绑定、外部 Bot 登录与离线恢复；选用 `ctx.im.account`、`ctx.im.login(platform,selfId)` 和 `getAccount`，不以 sn 作为持久键，不接管登录插件。资料、普通消息和远端来源另验。

依据 [IM 领域设计](_docs/IM-Design.md)。先完成 A02、P03、P04 对应的前提。`ctx.im` 只承担 Satori Core 没有的 IM 语义，不在业务层再造 Bot、Session 或平台生命周期。

- [ ] **I01 原生身份** — 不开外部 Adapter、网络和 WebUI，仍有唯一的 `ctx.im`、Account 与不可解绑的原生 `im` Login。重启恢复同一身份，关闭入口不销毁 IM。
  - HomeAvatar 已按项目 std:fs 解析头像，真实 SQLite 两项目、切换 CWD、失败清理、关闭媒体缓存及 IM 未注入 std:fs 通过。暂停进一步改动，待独立复验。
  - Z04 退回：NativeBot 用 resolve(data/im-avatar)，Launcher 只指定 Home 不改 CWD。仅改 im/src/identity.ts 和确需的 im/package.json 既有 @cordisjs/fs 类型依赖，已提供项目文件系统时头像归项目；无 UI、无外部存储仍能启动。复验不同工作目录下的同一 Home 与两项目。
  - NativeProfile 临时头像替换、清除和重开验证通过。旧文件残留与实际 IM 调用待审。
  - IdentityReview 在无外部平台和 UI 的真实环境验证唯一 IM、原生身份恢复、不可解绑、关闭入口不销毁 IM 通过。原生资料另验。
  - 2026-12-18 / 3 · 仅 packages/im/src 的 NativeBot 与原生资料操作，依据当前 ProfileEditor 和既有 User、login-updated、内部路由。用手工选择的本地临时头像验证名称、替换、清除与重开；不要求配置账户选择器、不引入授权名单、不让存储成为登录前提。
  - 撤回从归档推断的多 Account 启动选择器与额外附件授权名单提议。一个实例只服务一个自然人。ImIdentity 已实现账号恢复和 Bot 接入，隔离 SQLite 与双作用域通过，待独立审查。
  - 2026-12-18 / 2 · 原生平台多人通信、资料和附件授权先只读查证。查已有十一表是否足够，不能先恢复归档里的三张表，不能把生成 ID 等同投递。
- [x] **I02 外部 Login** — 接入、离线、恢复、解绑和重新绑定分别验证。`platform + self_id` 确定持久身份，`sn` 不作持久键。相同身份来源冲突不覆盖；解绑撤销访问，不删除历史与阅读进度。
  - HostOperations 实测冲突、离线、显式解绑撤销已握手 WS 和 HTTP，重启仍保持解绑，重绑恢复原 UID 和历史。
  - ServerReview 实测显式 unbind 后 HTTP 正确而在线 WS 无撤销，已重新打开绑定变化传播验收。
  - IdentityReview 隔离复验登录、重连、同身份冲突、解绑后持续拒绝、显式重绑与历史保留通过。远程来源归 S03。
  - 独立验收先核对实际绑定、身份归属和数据模型；没有多 Account 配置、附件名单或旧库兼容需求。
- [ ] **I03 资源读写** — 事件带来的资源与主动 `get` / `list` 使用同一归属规则。已知值可本地读取，平台给出的新值可更新，缺省不清空；离线仍能阅读。两个 Login 同群、同 ID 跨平台、好友备注和群名片不串用。
  - MembershipFinal 退回。已确认 deleteFriend 后旧页复活；同群另一 Login 的新完整名单、事件或 get 及角色交叉查询会被旧请求覆盖。缓存未见资料默认成空值，SAP 反过来清掉另一端已知资料。先按真实关系的归属决定请求何时失去证明力；缺失与明确清空独立核对，不能以新字段或模型改动解决。
  - MembershipFacts 已修正真实角色事件、过期遍历、guild.get 与成员关系的混淆；复验要覆盖直接 deleteFriend 与未完成的分页并发。
  - MembershipAcceptance 退回：guild-role-added 无效；旧名单可覆盖更新的好友事实；guild.get 取得资料、空角色名单与 SAP 旧成员 active:false 被误认当前资格。需以真实 SP 操作、事件和 SAP 当前证明分别判断，合并重复名单跟踪。
  - ActiveRelations 完成三类有效关系、离线空名单、退群、历史回填不复活与重加同 UID，待独立验收。
  - 本轮只处理已批准的 Friend、GuildMember 和 GuildRole.active，离线投影须反映退群、移除成员、删除好友与角色，完整空页与分页不能混淆。保留历史和资源关联，不增另一份登录者群列表。
  - ResourceRace 复修无 Guild 查询，避免自动展开关系绕过实际事务，连续六条全部入库。另 ResourceAcceptance 实测离线列表在退群、成员离开、好友与角色删除后仍显示旧成员；历史真实关联不可删除。
  - SessionAudit 退回：全新无 Guild 的同一频道连续收到三条，只入库一条，后两次 channel 复合唯一冲突。需要在资源写入端修复，不以捕错或全局锁掩盖。
  - ResourceMerge 修复后完整群消息同一 Guild 的 upsert/get 从 5/6 到 1/1，User 的 upsert/get 从 4/4 到 1/1；真实 Session 更新本人后 Bot、Account 与库一致。待独立复验，并核实当前成员关系与历史资源区分。
  - IdentityReview 退回：在线无具体方法反而不能读本地、本人 User 更新后 Account 仍旧、isBot:null、多页角色撤销缺口。单次群事件实测重复 5 次 Guild upsert、6 次 get，User 重复发布。复修限 resources.ts 和 identity.ts 的公共资源读写区，保留 NativeBot 实现和冻结声明。
  - 当前待审问题：离群与成员资料留存不同，不能删历史关联，也不能仅凭成员行就断言当前资格；不自行添加离开状态。
  - ResourceAccess 通过真实 SQLite 的双 Login、跨平台、主动与被动合并及角色验证；仍须审查每条事件的重复查询、真实 IMService 接入和关系撤销。
  - 2026-12-18 / 1 · 仅 `packages/im/src` 的普通资源读写，沿 D01 与原生 Query 实现 User、Friend、Guild、GuildRole、GuildMember、Channel，供被动和主动消费共用。与身份共用首个冒号编解码，不复制登录绑定逻辑；消息存储另验。
- [x] **I04 Session 与事件** — 从 Satori Session 到 IM 的一次事实只分发一次。通用订阅、具体事件、资源存储可各自消费；恢复快照、读取历史和完成写入不伪造新事件。
  - SessionAudit、LiveAcceptance 和 HostOperations 复验别名、通用与具体订阅同一对象、实时单次交付、历史页和重开无事件重放。
  - SessionAudit 验证单次分发、原 Session 不变、别名、离线恢复及即时投递通过。已提交的投影未刷新归 I06，位置冲突与关联缺失分别退回。
  - SessionDelivery 实测慢写 A、B/C 实时、系统行为单次交付和断线恢复通过，待独立复验。
  - 会话入口由 IMService 接入，使用 loginForBot 和 Session 本身，先确认身份再分发，资源与事件记录是独立消费者。未提供平台消息 ID 的事件不因内容相同合并。
  - 2026-12-18 / 1 · P03、I04、I05、I06 从 packages/im/src/index.ts 接入 Satori internal/session 和已有资源、位置、存储入口。真实 Bot、SQLite 及阻塞写入验证一次分发、资源角色、编辑和撤回。位置和持久化不重复建模，不发恢复通知。
- [x] **I05 事件记录与系统消息** — 只记录需要保留的行为。以频道改名、成员变动为例，当前资源、当时发生的事、是否上屏分开验收。已有平台消息不重复生成，无法确定频道不猜测或群发。
  - ChronologyFinal 真实窗口复验成员加入和频道改名各上屏一次，无频道只留事件；行为携完整消息与迟到正式事件共用位置且只显示一次。
  - LiveAcceptance 复验行为与完整平台 Message 两种先后都只保存一条，不另外造事件或成员关系。间隔其他消息后正式事件的实时位置偏差仍须修复。
  - LivePlacement 按已有平台 Message 关联实际观察行为，两种先后顺序、无频道、仅 ID 与正式事件不重复通过，待独立复验。
  - SessionAudit 复现：资源行为携带完整平台消息但该消息未入库时，事件 message 关联未建；随后真实消息到达也仍为空。不能额外生成正式消息。
  - 使用 im_events 现有关联记录具体动作，不增加通用审计数据；只对有确切频道归属且需要显示的事件生成系统内容，不从活动列表猜频道。
- [x] **I06 本地收信贯通** — 隔离 Adapter 登录并收到一条消息，插件立即读到带 `seq` 的消息；随后能从本地按同一身份读到资源、会话和历史。重启且平台离线仍可读，不重发通知。此项不依赖远程 Server、媒体缓存或 Chat。
  - ChronologyFinal 真实隔离 Adapter、SQLite 和浏览器冷开复验资源、会话、位置及历史可读，不重放事件。
  - HostOperations 真实 Adapter → Session → IM → SQLite 与重开读取通过。LiveAcceptance 冷开首条同毫秒冲突未通过，归 M01。
  - IMOperations 接通公开操作和统一的 History，同步跟随真实 Login，已提交的预览变化通知与实时消息分离。隔离 SQLite、Bot、远程回环与定向 TS 通过，待独立串验。
  - 整合入口接线依次覆盖资源调用、真实 Bot 上传与发送、历史与自动同步、隐藏撤回、本地资料、显式绑定解绑通知、远端权威边界；保持单一 IMService 与现有队列，不重建协议。
  - 2026-12-18 / 2 · 下轮由一名实现者接通 IMService 的真实公开入口与调用者所需操作，直接复用实际 Bot/资源/MessageStore/History。所有来源共用一条频道写队列。先验本地登录、收发、撤回、预览与重开，不改冻结模型及阅读。

## 04 · Message：顺序、连续性与变化

2026-12-18 / 1 · M01–03 依 Technicality 在 `packages/im/src` 单独验证位置和端点算法，只操作 Message 所需的事实。验收同毫秒、倒序补齐、双向扩张、区间无空位、ABC 与 AC 正反对照；不动数据库、阅读、会话、事件及传输。实际分发、并发和重开由 M04/I06 继续验证。

依据 [消息缓存规则](_docs/Technicality.md)。复杂度允许留在真正的算法上；不用一个新的服务或一套消息表示去包住它。

- [ ] **M01 位置分配** — 消息成立即在 Login 和 Channel 内分配 `seq`，不等平台 `id` 或入库 `uid`。验证平台时间缺失、同毫秒双向分配、超出 JS 安全整数的十进制往返；本地位置不冒充平台 ID。
  - ProjectionProof 退回：同毫秒 AC 补 B 后，C 从 2049 移到 2050，再收无 ID 的 E 实时分配仍为 2050，入库为 2051；页面误把 C 合为 E。不是缺一条补偿分支，是实时锚点与存储排序分裂。
  - ChronologyFinal 真实 SQLite 冷开首条无 ID 的 C 使用新地址，隐藏只命中 C；间隔其他消息后行为消息与正式消息复用相同位置。
  - ColdPosition 冷开首条复用同毫秒真实剩余位置，明确平台 ID 复用已知位置，行为事件间隔其他消息也通过。待新会话复验。
  - LiveAcceptance 退回：同毫秒 A/B 存盘并重启后，首条无 ID 的 C 复用 A 的实时地址；另已有行为消息 m(t)、间隔 other(t+1)、正式 m(t) 不复用已关联的 m 位置。首次无 Guild 频道、阻塞回退与连续行为两顺序已通过。
  - LivePlacement 已按平台时间位修复倒序实时 A(t)、B(t+1)、C(t)，仅回退时核对在途和同毫秒存储位置，验证即时地址与持久化一致、隐藏选中 C，待复验。
  - SessionAudit 退回：无平台 ID 的 A(t)、B(t+1)、C(t) 实时位置 A/C 相同，Chat 不能区分。要求回退时间时保持已分配位置和顺序可辨，不引入容量假设。
  - IntervalAcceptance 复验缺省时间、双向 2047/2048/2049、十进制 16384000000002048 无损往返。实时接入按 I06 验收。
  - SequenceAllocation 已移除容量特判和未定义结果，减少分组复制。隔离同毫秒、双向、跨毫秒与端点通过，交独立复验。
  - MessageOrder 的 `seq.ts` 同毫秒、重排、双向、ABC/AC 与重叠写入聚焦检查通过。用户要求不处理整毫秒占满的假设，删去对应 `undefined` 结果分支，不给调用方引入额外状态。
- [ ] **M02 位置重排** — 已连续的 A、C 之间补到 B 而无空位时，只重排受影响区间并恢复端点；阅读位置仍指向原消息。普通编辑不移动位置。
  - IntervalAcceptance 验证同毫秒重排与外部位置保留通过。阅读位置按明确暂停决定未验。
- [x] **M03 区间证据** — 连续 A、B、C 的端点由 `[3]` 到 `[1,2]` 再到 `[1,0,2]`。重连不自动续接；本地 ABC、平台 AC 不删 B，反向情形重建连续性，不能证明时保留缺口。
  - IntervalAcceptance 复验连续三端点、ABC/AC、重连和交叠顺序通过。冲突输入保留三条、不再误标连续。
  - IntervalRepair 没有改时间位，冲突时撤销旧 AC 证据，返回三个不连续的位置。待独立复验。
  - OrderReview 退回：A、C 无平台时间，同一 t 观察。补到 A、B、C，B 平台时间 t−1，旧算法错误地继续标 AC 连续。保留时间位与观察事实，按 Technicality 不能证明连续就断开。
- [ ] **M04 实时与持久化** — A 写入阻塞时 B、C 仍可分发。竞争写入在同一 Login、Channel 内以最新事实更新消息和端点，其他频道不受阻。ABCDEF、BCDEFG 两种写入顺序都得到 ABCDEFG，只有 A、G 是外端点。
  - ProjectionProof 确认慢写时 A/B/C 均先显示、没有重复事件。仍要解决历史重排与实时位置不一致，保留不等入库的条件。
  - Z04 先只读实测 IM→Chat：即时事件已抵达而入库尚未完成、历史回填重排已在窗口的消息、慢页期间编辑/撤回、断线恢复。以实际页面和查询事实比对，设计最少的提交修正，不依赖列表摘要改变。
  - ChronologyFinal 复验阻塞写入时 A(t)、B(t+1)、C(t) 与其他频道都即时送达，竞争双顺序均为 ABCDEFG，仅 A、G 是外端点。
  - StorageAcceptance 真实 SQL 复验身份、范围、邻居、分页及可见预览均命中索引；INTEGER 跨 2^53 和 10^16、关联字符串及竞争写入双顺序通过。
  - CoreIndexes、NumericTimeline 已完成实际模型和查询切换，隔离 SQLite 精确比较与历史查询 EXPLAIN 通过。
  - 2026-12-18 / 3 · 用户已确认物理存储设计：seq 由原生 bigint 字段转换在 SQLite 存 INTEGER，TypeScript 与线上仍为十进制 string；im_message 建 (channel,id)、(channel,seq) 两个非唯一索引。允许在 ../database/packages/core 修复普通关系索引展开并测试，根构建与锁改用同一方式的临时归档。无新增列、不改协议及其余模型、不迁移。实测 1.5 万样本查询可索引且无临时排序。
  - 真实 EXPLAIN 显示消息身份、范围及前后邻居扫描全表，三处临时排序。冻结模型不变；先核对上游支持的物理索引和精确排序。
  - MessageWrites 实现频道写队列和合并，隔离 SQLite 的竞争双顺序、编辑、撤回、隐藏、缺省身份、端点、重开与 TS 通过。
  - 本轮使用直接 Message 片段和现有资源关联行；存储不重复声明 MessageObservation、身份或操作协议。SQLite 自身单写者不等于应用层跨频道排队。
  - 2026-12-18 / 1 · M04、M07、M08 持久化限 packages/im/src/messages.ts 或同职责目录。沿真实关联和 seq.ts 合并已观察到的消息；同频道竞争、保留缺省值和大整数位置、先撤回后回填用隔离 SQLite 重开验证。主动拉取、事件分发和调用平台另验。
- [x] **M05 主动同步** — Login 上线后按平台能力同步可获取的历史，不依赖打开页面或已有会话。可访问 500 个频道、只有 3 个实时会话时，不新增其余 497 个列表项。
  - HostOperations 无页面自动同步 500 个频道仅 3 个实时会话；解绑、断开取消在途同步，重连再同步通过。
  - HistoryAccess 实测 500 个频道 / 3 项会话、短页续读、dead、掉线与解绑迟到页。待 IMService 自动上线与独立复验。
  - 2026-12-18 / 1 · M05–06 在 packages/im/src/history.ts 复用 MessageStore 与 ResourceStore，按真实 Bot 能力主动同步和按需补齐。不以 UI 或 Conversation 驱动同步。等待平台不占用写队列。
- [x] **M06 历史读取** — `message.list` 向前、向后、围绕位置读取，优先使用本地连续片段；验证分页重叠、缺口、短页仍有后续、暂时失败和离线读取。`dead` 只结束本轮向旧追溯，下轮发现更早记录可移动终点。
  - HostOperations 真实 SQLite 与 Bot 重叠、短页续读、双向及围绕、缺口、暂时失败和 dead 移动通过。
  - M05、M06 读取端以数值序号排序，用已有 MessageStore 的顺序与写入入口。取得主动页时由此发 im/resource，不发 im/session，不重复触发通知。
- [x] **M07 编辑与留痕** — `message-updated` 更新同一 Message，创建时间与位置不动。能区分当前内容和各次实际观察到的新内容；未观察到的中间版本不补造。历史表达先过 D02。
  - ChronologyFinal 验证数据库、Chat RPC 与双 Chromium 窗口 100→300→50 当前保留 300，实际观察历史三次。无版本实时编辑有效，旧页不回滚。
  - EditFreshness 实测 100→300→50 保留当前 300 和三次观察内容，缺版本实时编辑与旧页分别处理。
  - StorageAcceptance 独立通过 A 创建 100、B 编辑 300、原文 B 回填至 50 及重开。另退回同一个消息三次更新 updatedAt 100→300→50：已知内容不能从 300 退回 50；history 仍应按实际观察顺序保留三次新内容。
  - EditChronology 通过 syncFlag 缺省区分未排位引用，100→300→50 实例、旧页、无时间原文、重开验过。
  - WritesAcceptance：编辑先于原文时错误抬升预览，原文回填 50 后位置虽修正但预览仍错。既有编辑、新内容历史、隐藏撤回、竞争双顺序、精确位置通过。
  - 独立复验依据：同一条编辑两次、重新获得旧页、重开和明确保留的编辑内容，事件表不能承担内容快照，不添加新表或版本查询。
- [ ] **M08 撤回与隐藏** — 平台删除需确认，本地隐藏不调用平台。撤回先于原文、撤回后回填旧页均不复活消息；可见性不改变连续性、追溯终点或既有阅读位置。
  - 用户明确暂停 message.hide 寻址调整；本地与 SAP 冲突均不改，不签收。
  - SourceProof 真实 SQLite 复现 X.id = Y.seq = 9011200000083968，Y 无平台 id。隐藏 Y 实际隐藏 X，SAP 仍返回 204。现有线上仅 message_id，调用意图无法还原；暂停寻址改动，待设计确认。
  - Z04 复验：平台 id 与另一条无 id 消息的十进制 seq 相同，确认现行为何错选，先核对本机与跨 SAP 的可表达范围，不改协议。
  - WindowFinal 确认撤回、拒绝、不回声和无 ID 隐藏在两个窗口及重连后均正确。HostOperations 已覆盖墓碑、回填与连续性。阅读按 D03 暂停。
  - HostOperations 证实平台拒绝与确认前不撤回，本地隐藏不调用平台，旧页不复活。双端窗口仍待 Z02 验。
- [ ] **M09 发送与本人消息** — 一次操作允许多条回执。回执只结束操作，正式消息来自事件或历史；平台不回推时由 Adapter 补齐。验证回执先到、事件先到、失败、结果未知及重连，不按相同内容或时间猜测同一消息。
  - HostOperations 实测多回执、事件前后、失败和结果未知无伪事件或自动重发，真实桥归属保留上游边界。
  - QqHistoryReview 另发现桥接端仍按文本、时间及待发送顺序选择回执。实际内核缺运行依赖，未操作或修补外部仓库；不能宣称上游已保证关联。
  - 2026-12-18 / 1 · 只读对照原生与 QQNT 的本人事件、Client、Chat 和 Satori Session 真实调用关系，确认 D04。只在发起端定义临时反馈，不新增协议字段。

## 05 · Conversation 与阅读

- [x] **C01 列表成员** — Conversation 本身就是 Account 列表中的一项。实时收信建立成员关系；发现频道、建私聊入口、查询及历史回填不凭空新增。移出列表不等于退群、删除历史或重置阅读。
  - WindowFinal 双 Chromium、真实 IM 与 SQLite 实测私聊发现不入列，实时消息入列。HostOperations 500 频道 3 项、ListAcceptance 移出保留历史及再入列通过。
  - 2026-12-18 / 1 · C01–02、C04 限 packages/im/src/conversation.ts。原生 Database 与已有 Conversation 关系，不引入会话摘要表；调用方为实时与历史观察、置顶和恢复，不做阅读。
- [ ] **C02 读取与更新** — 通过已有会话操作读取、修改和恢复置顶。最新可见消息与私聊对方直接沿资源关系取得；置顶优先，再按最新消息创建时间排列。编辑和补旧页不抬升会话，不维护另一份可写摘要。
  - Z04 重开 · 从联系人打开私聊，频道 ID 不等于用户 ID，只有本人发过言。`im/src/index.ts:221–229` 已知对端却只存 Channel；`messages.ts:139` 未传对端，`conversation.ts:173–185` 也找不到非本人的发言。入列时 `useChatChannels.ts:86–94` 又清掉临时选择。复验入列和重启后仍是原对端；不能提前入列、猜 ID 或要求对方先说话。归属涉及模型时先确认设计。
  - WindowFinal 双端置顶、预览、好友及群资料变更均收敛；SourceAcceptance 远端基线与操作成功、拒绝后归属正确。
  - StorageAcceptance 复验本人→对方→本人时，Conversation.user 保持对方，不把最新作者误当对方。预览、隐藏、撤回与置顶重开通过。
  - DirectPeer 已用真实数字关系键复验本人→对方→本人、不同 Login 与重开。编辑抬升在 M07 联合修复。
  - 另有实证：未缓存的旧消息先收到编辑，观察时间不能抬升预览。修复需同时覆盖隐藏最新一条后回查。
  - ListAcceptance 退回：本人先发、对方后回、本人再发，最新发送者正确但 peer 永远为空。Database 的未展开 user 是 {uid:null}，不能把对象存在视为已关联。只修 conversation.ts 并去掉数字 uid 假装字符串的断言。
  - Conversations 已改为在消息事务中维护现有 message 关联，隐藏或撤回后回查最新可见消息。隔离 SQLite 三 Login、跨平台、置顶和重开通过，待独立复验。
- [ ] **C03 阅读位置** — 只在实际阅读或发现更靠右的本人消息时推进。已读到 C，补到 D、本人 E、他人 F，结果读到 E、未读一条；再补 B 不变。不同 Login、频道互不影响，未读结果不回填为协议字段。
- [ ] **C04 冷启动** — 无外部平台时恢复登录身份、列表成员、置顶、最新消息与已确认的阅读进度，不把全部历史载入内存，不重放动作。两个客户端的阅读事实一致，滚动位置独立。
  - ListAcceptance 冷启动无历史 SELECT，三个会话一次关联读取，身份、成员、置顶恢复且无动作重放。阅读部分暂缓。

## 06 · 平台、Element 与附件

2026-12-18 / 2 · E02 限 QQNT `src/messages` 与 `src/index.ts` 中操作和历史方法；只对照桥接端真实契约，隔离多页记录与本人事件，不改 E01 生命周期。E04 只读核对已发布 Element 和上游可用版本，不在应用内改写模块。

- [ ] **E01 QQNT 接入** — `adapter-crossgram-qqnt` 只解释桥接端的登录、状态、能力、资源和事件，沿 Adapter、Bot 生命周期接入。断开、重连和卸载不残留监听；无界面也能接入。登录写操作只在隔离环境验收。
  - 2026-12-18 / 1 · 仅 `packages/adapter-crossgram-qqnt/src` 的接入和连接生命周期，对照 Satori Core、桥接声明与登录 UI。隔离本地连接验证，不能接触真实账号，不变更桥接格式、平台历史或 IM 契约。
  - QqConnection · 修改 `index.ts`、`bridge/transport.ts` 的连接取消、握手与监听释放。隔离登录、重连、卸载和聚焦 TS 通过，待独立审查。上游重试定时器和未登录 Bot 同 sid 卸载仍需裁定。
  - QqAcceptance · 隔离回环复验连接取消和重连通过，双未登录实例和定时器退回。用户批准 `../satori/packages/core` 只修这两点及相应测试、构建。另发现异步 `bot-connect` 未结束时 stop/start 后旧连接复活；先查责任层，不以 QQNT 重新实现 Core。
  - CoreDispose 修复同 sid 移除与重试，Core 3 项、Gateway 和构建产物通过。第三项 bot-connect 竞态按用户决定暂停，不改。
  - CoreReview 在源码和构建产物复验卸载顺序、重复释放、连接失败、关闭、延迟重试与取消通过，3 项现有测试通过。
- [x] **E02 QQNT 操作与历史** — 核对收发、本人回声、编辑撤回、方向、游标、限流和平台错误。用已知多页历史证明边界不重不漏，不能把平台缺失字段当成 IM 应猜出的事实。
  - CursorAcceptance 复验向旧 beforeId=m4、向新 afterId=m5，展示换序不再影响边界；around、重叠、短页、空页、64 位序号与平台错误通过。未运行真实桥，回执归属风险在 M09。
  - QqCursor 先按平台遍历取页和边界，再做展示排序。反例第一页游标 m4，下一页 m1、m2、m3；七组隔离场景通过，待复验。
  - QqHistoryReview 在隔离真实 Adapter 复现：平台序号单调但时间为 [1,2,3,5,4,6]，limit 3，按显示时间取游标导致 m4 跨页重复。退回 history.ts，按平台次序选游标，不能按时间猜测边界。
  - QqOperations 完成回环多页和本人消息去重。实际支持编辑通知而非主动编辑。HTTP 错误传播与聚焦 TS 通过，待独立复验。
- [x] **E03 Element** — 标准内容走 Satori Element。验证混排、首尾换行、引用、图片、文件及未知标签；引用用 `<quote>`，窗口内可解析，窗口外有明确呈现。QQNT 表情与转发由插件贡献，撤销后标准渲染仍可用。
  - ViewAcceptance 独立 Chromium 复验显式换行、混排、未知标签、引用、图片、文件和 QQNT 贡献撤销通过。受限宿主加载单列 E04。
  - ElementRendering 修改通用渲染和摘要，实际 Chromium 下 Chat 时间线通过 23 项断言。原始边界换行遵循 SP 归一化，显式 br 保留；待独立验收。
  - 2026-12-18 / 1 · 仅 packages/element 的通用文本及展示、QQNT UI 贡献，按 Satori 解析混排和引用。禁改 CSP 或绕开上游导入失败；在普通浏览器隔离验证，区分 Electron 未验状态。
- [ ] **E04 CSP** — 在禁止动态代码生成的实际桌面环境定位 Element 加载问题，分清上游缺陷和应用用法。以真实消息可加载渲染验收，不放宽 CSP、不取消沙箱。
  - TransportComposition 本轮正式生产页面在 Chrome、Electron 两端均因禁止动态求值而加载失败。保留上游暂停决定，不能以旧构建产物、开发页或直接 RPC 替代。
  - ElementSource 用真实 Electron 45.6.1 和 Node 禁用动态求值验证，三个正式版和上游 main 都在导入时构造动态函数。用户决定暂缓上游修改，保留 CSP。
- [ ] **E05 媒体来源** — Message 保留原始 `internal:`，Adapter 解释自己的路径。未接管才走 Satori 内部路由，已接管但未命中不跨来源寻找。临时 URL、授权信息不进入消息或日志。
  - AssetReuse 以 1 次实时、5 次历史、每次图片/文件/贴纸，对比实际请求 18→3；待独立复验。
  - 本轮限 QQNT assets.ts 和直接资源解码。相同来源相同附件重复出现时应复用可命中的 internal: 引用，不能串身份、公开 URL 或改变加密边界；真实隔离缓存验证。
  - 用户决定 HTTP 日志保持现状。不改依赖、不绕过标准 HTTP、不提前请求裁定，结案前如实列明边界。
  - ArchiveFinal 用合成 URL 证实 QQNT 直接读取 CDN 时，标准 HTTP 导出器在 request 与 response debug 含完整查询参数。公开扩展点无法覆盖两者，待确认上游处理。
  - TemporaryUploads 完成唯一上传 Blob 来源，Core 源码与归档实测重复读取、取消重读、MIME、过期和撤销通过。
  - 用户在最小修复前提下批准 ../satori/packages/core 临时上传修复及原有归档刷新。_tempStore 只接收上传 Blob，保留 Blob、每次新 Response，不用 clone 分流。另有上游 HTTP debug 完整记录查询参数的问题。
  - MediaAcceptance 另发现上游 Core 默认 createUpload 的同一临时 URL 二次 GET 返回 200 空体，不能靠强制开启缓存解决。
  - MediaCutover 移除 viewer 系列接口，真实 RemoteBot /_tmp 读取不再误选本地。普通 Bot、缓存停用、解绑和 Chromium 的真实媒体路径通过。
  - SapClient 以真实 Satori 证实远端 /_tmp 被全局同名临时路由遮蔽，可能读取错误的本地文件。只在已绑定来源的 fetchMedia 解决，不能为 Client 增加第二套拦截。
  - MediaReview 复验 URL、接管与解绑成立。原生 viewer 查询参数没有当前业务依据，待与实际消费者一起去除。Core 同 sid 的内部路由绕行需复核，不能为简化而串号。
  - MediaSources 实测同 sid 不同作用域、命中、接管未命中、不接管、Range、禁用再开启缓存、取消与解绑通过；宿主消费域须显式注入 satori。归档中的附件权限模型不是本轮要求。
  - 2026-12-18 / 1 · 仅 `im/src/internal.ts`、`media.ts` 和 `im-storage/src/index.ts`，从原生内部路由、已绑定 Login 和可选存储确定来源。Browser、HTTP、Electron、Client、Server 的调用形状一起核对；不添加新的身份类型和原生授权表。
- [x] **E06 可选存储** — `im-storage` 只负责转存与缓存。启用、停用、容量淘汰、读取中淘汰、取消与清理分别验证；不阻塞收信、不删消息、不串账号。缓存关闭仍能从合法来源读取。
  - MediaAcceptance 独立复验隔离读、容量淘汰、取消、停用和磁盘故障；转存不阻塞收信。替换后遗留头像缓存不能绕过原生 404。
  - Config 的 config.storage 实际以 im/storage/${step} 发清理事件，不能因静态字面量找不到调用者就判未接入。后续以真实 RPC 复验。
  - CacheAcceptance 在独立进程复验权限恢复、重开、TTL、双租约、清理与停用通过，来源与开关组合仍待验。
  - 2026-12-18 / 1 · 先检查 `packages/im-storage/src/cache.ts` 自身，按 `index.ts` 的三种读取方式验证流、容量、撤销、并发清理、重新打开。只操作临时目录。来源选择、账号与 IM 接入另验。
  - 统筹直接修改了背压中取消处理，角色越界，此轮不签收。由 CacheDelivery 从原需求重新判断，另派验收。
  - CacheDelivery · 保留取消处理，调整容量、租约、并发清理和重新打开。临时目录实流及 30 次交错通过；类型检查仍缺 `im/media`，需独立审查。
  - CacheReview 退回：目录失去写权限，首次清理失败，恢复权限后第二次成功却重启命中旧文件。仅在缓存本体修复并复验 TTL、双租约和并发清理。
  - CacheRetry 修正重试和停用后的恢复。EACCES、TTL、租约和取消聚焦通过，交独立验收。
- [x] **E07 媒体交付** — 桌面零端口与授权网络入口分别验证完整读取、HEAD、Range、无效范围、断开和背压。打开中的文件受保护，正常完成和中途取消都释放句柄。
  - MediaAcceptance 真实 Electron、UI HTTP、SAP 三路径验证 HEAD、206、416、权限、背压、取消和文件释放通过；桌面零监听。
  - MediaHosts 已在真实 Electron、HTTP/Chromium 验证完整读取、HEAD、206/416、背压及取消；lsof 确认句柄释放。管理适配器的令牌不授予媒体访问权，桌面无 TCP。
  - Server 聚焦 TS 报 media.ts 的 Node 流与 Response BodyInit 不匹配。复修限 im/src 媒体、im-storage 的 URL 对接及直接传 viewer 的调用者，按原始 URL 整体移除没有业务来源的 viewer 逻辑，不改宿主权限。
  - 2026-12-18 / 2 · 实现限 packages/ui/src/{electron,http}。来源解析必须能取得 satori 服务；核对 Electron 媒体协议与 HTTP 真实权限、HEAD、Range、取消和停用。SAP Server 由 S01 分开接入。
  - 2026-12-18 / 1 · 先独立审查 im/internal、im/media 与可选存储的真实来源选择、私有路由依赖、实际可用的 URL 与消费方。再在 UI 的 HTTP、Electron 宿主接入验证权限和流。

## 07 · Muon、mRPC 与传输

2026-12-18 / 3 · R02–04 限 `packages/rpc/src`，以真实 fork 的 Mutation 及 mRPC 帧验证；不可变基线、非法批处理失败、末次返回和观察者清理用真实调用复现。R05、R06 分限 `packages/rpc-ipc/src`、`packages/rpc-http/src`，共享核心接口不变，各自验证独立取消、清理与权限，调用者为 UI 宿主和浏览器端。

RpcEvaluation 修改求值、Delta 和调用取消。聚焦 TS 与真实 consumer 测试通过，独立核对尾索引、JSON 省略键、Batch 失败、64/65 和多订阅者。

2026-12-18 / 2 · R01 用户授权 `../muon` 的 `src`、对应测试与构建，随后由同一套归档流程接入。分持续观察、JSON 回放、BatchTree 合并验收，依据 RustMuonContract 核对的 Rust 0.20.1 `json,utf8`。尾索引、Unicode 标量、删除和截断边界、同路径覆盖、连续空提交逐项核对。TS Delta 游标并非 Rust 线上格式，保留独立语义。

依据 [mRPC](_docs/mRPC-Design.md) 和 [状态归属](_docs/App-State-Design.md)。Muon 确认自行维护；维护边界不等于照搬旧补丁。

- [x] **R01 Muon** — 从 `rpc` 对持续观察、合并、提交和回放的实际需求核对已发布接口，确定自行维护的差异和交付方式。对象替换、属性删除、数组变动、连续提交及不变提交可回放为同一结果，不解释业务。
  - MuonFinalReview 在源码与 lib 各通过 62 项断言及 900 轮连续回放，复验删除后不复活、filter 后保留代理可继续跟踪。Rust 原有合并限制未改，应用归档归 A03。
  - MuonContainers 修正保留代理的后代路径，40 项观察测试、3200 次回放和构建通过。复验后统一更新应用本地归档和锁。
  - 2026-12-18 / 1 · R01/D07 只读对照 `rpc/src/evaluate.ts`、`delta.ts` 与已发布 Muon；明确可复用部分、最小差异和交付位置，不先加依赖或恢复补丁。
  - MuonFork 复用已有 `feat/persistent-observer`，修正基线、Unicode、尾索引与批处理，102 项通过，单包构建通过。待独立复验；没有本地 Rust 工具链。
  - MuonAcceptance 退回：替换为 filter 生成的新数组后，经保留的原元素代理写入，flush 返回 null。其他向量和 200 组连续数组操作通过。限 fork 观察器与相关测试、构建产物，修复后再打包。
- [x] **R02 求值** — 一次调用只执行一次。普通返回、异步返回、生成器 `yield A/B` 后返回 C、空返回和抛错，等待者与多个观察者都看到正确结果，不重复执行发送。
  - RpcEvaluation、CallReview 分别以真实 Cordis 和 Muon 验证同步、异步、生成器、空返回、异常、晚订阅和共享同一执行。
- [x] **R03 投影与增量** — Service 持有事实，初值取得期间发生变化不遗漏。晚到观察者有基线，慢读者不重复追加；重复帧、乱序缺口、非法增量、切换实例和断线恢复各有可验证结果。恢复读取不重放操作。
  - ObserverUIReview 实际 Vue + HTTP + Muon 验证晚订阅基线、迟到旧调用、掉线重取和 Action 不重放。
  - CallReview 复验共享投影、缺省键、尾索引、重复及非法批次回滚通过；传输断线另验。
- [ ] **R04 生命周期** — 一个观察者退出不误停其他人；最后退出能解除等待与监听。慢观察者超过 64 个未取值独立退出。断开、组件卸载和作用域释放不会把已发出的消息当成撤销。
  - Z04 重开 · 生成器交付首帧后，连接不断，IPC 停在等 `pull`，或 HTTP 停在等 `drain`。只卸载提供者，`rpc/src/rpc.ts:70–71` 中止信号，但 `evaluate.ts:134–153` 停在 `yield`，不能自行进入 `finally`。复验无需对端继续读就能释放生成器和调用记录，另一调用正常。见 `rpc-ipc/src/server.ts:44–57,119–121`、`rpc-http/src/server.ts:42–58,164–168`。
  - ObserverUIReview 复验 Chat 两条订阅与 Settings 卸载后归零，已发动作只完成一次，重新进入不重发。
  - TransportAcceptance 验证断开、窗口关闭和作用域撤销，生成器 finally 执行且另一调用正常；仍须核对 Vue 组件卸载。
  - CallReview 复验 64/65、单观察者及最后一次取消、路由撤销和作用域释放通过，组件卸载另验。
- [x] **R05 IPC** — 可信窗口的 MessagePort 按调用独立推进、取消和清理，拒绝错误来源；关闭某个窗口不干扰其他调用。业务路由不认识传输细节。
  - TransportAcceptance 实测两扇 Electron 沙箱窗口与实际 preload，拒绝不可信来源，退出、双观察者、二进制与积压隔离通过。
  - IpcDelivery 修正断开清理、异常回调、重复终帧和非法输入；双窗口与子框架隔离 Electron 通过，独立再验。
- [x] **R06 HTTP** — 验证 JSON 最终值、NDJSON 帧、二进制输入、帧限制、独立 SSE 重连和取消。与 IPC 共用求值语义，各自只处理真实传输差异、权限和背压。
  - PeerProof 复现显式 HTTP 与 UI 内装的同一路径取决于加载顺序。README:74 明确只开其中之一，:76 明确本地部署和账号授权不保护其他 RPC；不能把该 token 扩为聊天管理许可。
  - Z04 复验：按 README 和真实组合检查 UI 自装与显式 rpc-http 竞争、请求和 SSE 的实际授权范围；不把跨域许可当成账号管理权或本地权限。
  - HttpReplayReview 用真实 Chrome CDP 验证复用连接、响应头已抵达后断开 RPC 与 SSE，结果未知、恢复没有重发，操作仅执行一次。JSON、授权、附件、生成器与取消通过。首个响应头到达前不能保证网络层 exactly-once。
  - ActionReplay 以现有 NDJSON 提前发送响应头；Chromium 157 复用连接时已复验中断后仅一次执行、结果未知、SSE 恢复不重放，待独立验收。
  - ComposerProgress 真实 Chromium 复现操作执行后响应头前断线，同一浏览器请求再次抵达 provider；退回 HTTP 动作断线语义，不能把结果未知变成重发。
  - TransportAcceptance 实测真实 Cordis、UI serverPeer 和 Chromium。JSON、NDJSON、二进制、权限、8 MiB、SSE 和取消通过；48 帧中第 6 帧时慢读形成背压，其他调用可完成。
  - HttpDelivery 修正重复帧和错误响应上限，回环验收通过，交独立复验。

## 08 · Config、Settings 与 Network

2026-12-18 / 1 · K01–04、D06 先按 `config/src`、Launcher 和真实 Include/Spec/Group 核对公开能力。隔离开发目录、条件禁用、外部编辑与保存失败。禁止全局导入接管和依赖补丁；确认提交语义前只读。

- [x] **K01 加载** — 对照原生 Include / Group / Spec，验证开发 Home 与依赖目录分离、独立项目、未提升的依赖和子入口解析。组件按声明加载，浏览可选项不执行所有包，不接管插件导入。
  - ConfigAcceptance 真实 Launcher + 原生 Include 复验独立安装、外置 Home、未提升依赖、子入口和未声明包不执行通过。
  - ProjectResolution 独立实测 Node 24.16、Electron 45.6.1、官方 CLI、外置开发目录和迁出仓库的真实项目通过。项目直接依赖可见、插件内部未提升依赖与子入口正确，不需改启动布局。正式 Config 变更后需复验。
  - 2026-12-18 / 2 · K01–04 限 packages/config/src 中的树、配置声明、插件元数据、投影和保存。不改模板配置。用独立安装与外置 Home、停用组与条件、外部写入和启动失败复验 D06。
- [x] **K02 一棵配置树** — `satoriapp.yml` 是唯一来源。嵌套增删改、禁用项、条件启用、重复添加、清空和重启可往返。区分原生 Group 和退役预设，不为未确认的初始化机制维持第二棵树。
  - ConfigAcceptance 复验禁用层级、嵌套编辑、重复添加、清空和重启通过。只读 YAML 用于核对落盘和禁用成员，没有第二棵可写配置。
  - NativeConfig 改用公开 Include/Spec 读取与保存，移除导入接管、退役预设初始化，独立项目加载、禁用组、嵌套编辑、重试、重开及 TS 通过，交独立复验。
- [x] **K03 编辑与保存** — 用原生能力核对校验、应用、落盘和回滚。配置无效、写失败、应用失败、外部并发编辑时，不误报成功、不覆盖外部修改、不丢用户草稿。先确认 D06，再决定需要留下的差异。
  - SaveAcceptance Chromium、RPC、Include 验证积压时跨页与远程继续写入均被阻止、草稿保留，重新加载项目后恢复。外部监听和原生 stop 仍可自行落盘，非应用重试，不承诺回滚。
  - FailedSave 按用户选择在未能确认写入时阻止应用再提交，保留草稿，Settings 与 Network 提示重载项目。实现者 Chromium 与真实 Include 通过，等待复验；上游 stop 和外部编辑仍可能触发原生重试。
  - ConfigConflictReview 独立验证基准冲突、秘密变化和无关项保存通过。真实 UI 添加失败重试会创建两个组，删除重试也失效。用户选择应用侧仅阻止把积压操作一起提交，清楚提示未落盘、内存可能变化并要求重新加载项目；不上游、不操作私有 journal。
  - DeclarationConflict 复修编辑基准后，普通值、仅秘密变化均拒绝覆盖，保留草稿。无关声明和权限恢复后 update 通过；待独立复验。create/remove 的 Include 重试能力单独核对。
  - 原生 journal 在 create/remove 重试中与 UI 每次新 ID 的组合需核实。明确区分再次主动添加和一次失败的重试。
  - ConfigAcceptance 发现原生 Include 在写失败时保留 journal；权限恢复后 create/remove 同操作可能因内存已变而不能重试，update 可重试。不能访问私有 journal，不能把写失败报成成功。
  - ConfigAcceptance 用实际 startProject + Include + RPC 复现：旧编辑基准 11，宿主已读取外部 12，旧请求仍覆盖为 13 并返回成功。需要在提交处确认修改的声明仍是编辑时那份，不能只比较最近读取的磁盘。
  - SettingsAudit 静态发现：外部修改在宿主已生效、在编辑器尚未收到时，旧草稿可能覆盖新声明。按用户确定的 D06 区分已知冲突与原生并发限制，需隔离复现，不先加版本系统。
  - NativeConfig、SettingsForms 会话中断，已落地改动尚未完成验收。后续先接续原任务，不能把过程中断视为通过。
- [x] **K04 插件状态** — Settings 按真实声明和运行状态展示启停、依赖、失败与重新加载。分别验证条件禁用、缺依赖、恢复和移除，不依赖补丁私有字段或接管 Fiber。
  - SettingsHost 真实 Electron 实测条件、依赖恢复与撤销、失败重载均通过；无法区分的状态只按公开事实呈现。
  - ConfigAcceptance 复验依赖等待、恢复、移除、条件停用和失败重载通过。动态 inject 与条件并存时，公开 API 只能确认 pending，不假设具体原因。
  - 独立验收需要区分条件禁用、依赖等待、故障与重载，按 Spec 公开信息判断。
- [ ] **K05 设置界面** — 表单、秘密字段、存储清理、原生文件选择各按授权能力工作。编辑不回显凭据，保留未修改的秘密；清理前明确影响，不连带删除其他数据。
  - 本轮限 config/src、shared、ui/settings 和 Chat 的直接窗口刷新链。保留现有重建窗口、清理媒体、分项和组合结果，移除窗口重载对 IM 存储事件的冒用。独立验证单独启停、失败与历史不变。
  - 另确认 Settings 的 Rebuild windows 正常使用 Chat 已有 timelines-reset，真实 Electron 复验恰好一次、磁盘历史未删。
  - 真实 Electron Settings 复验秘密保留、重建窗口恰好一次、媒体清理不影响历史、HTTP 无原生权限。原生文件页可打开，系统未授权 AX，无法实际点击选择与取消。
  - 2026-12-18 / 2 · 复修限 config/src、config/shared、config/ui 内直接的编辑链路。普通编辑和只更改秘密的旧草稿均应保留、已知冲突明确失败；不向客户端泄露原值、不改 SAP、不过度拒绝其他项的修改。
  - SettingsForms 实测隔离 Include 与 Chromium，保存与故障状态、草稿、替换和重置秘密、清理确认、Escape、焦点恢复通过。未验正向原生选择和真实宿主。
  - 2026-12-18 / 1 · 限 packages/config/ui/settings、共用表单和编辑器。按 D06 验证保存后运行报错、校验失败保留草稿、敏感信息、存储与授权的可见结果，不动已冻结阅读设计。
- [ ] **K06 Network** — Adapter 实例与 Login 分开，一个实例允许零个或多个 Login。新增、配置、登录和查看状态复用同一校验与保存行为。授权远程只开放允许的实例、字段和操作，不授予任意配置树写入、安装或执行权限。
  - PeerProof 独立浏览器证实现有 Network 是本机管理页，受限 network.* 有真实外部 HTTP 接口、无内置远程编辑器。保留 README 声明的部署范围，不擅改为远程 Chat 或开放账户管理权限。
  - 原生资料随 I01 复验。远程账号仅授予受限平台操作，不能据此放开本机配置。
  - NetworkFinal 真实 Config、Spec、SQLite、QQNT 回环与 HTTP RPC，零预先信息授权扫码、0→1→2→1→0 观察、错误实例、停用和过期 sn 拒绝通过。未接触真实平台。
  - NetworkDiscovery 复修仅授权二维码实例提供 login_sns，实际从零信息完成隔离 QR 操作与 0→1→2→1→0 变动。
  - NetworkAcceptance 真实登录资料与权限通过，授权远程无法自行发现待登录 Bot 的 sn，须按已授实例交付。
  - AvatarLifetime 已验证成功替换后清掉旧文件、写失败保留有效头像，原生头像不被可选缓存遮蔽。
  - ProfileReview：原生 Bot 改名、替换、清除、重开及每次事件计数通过；旧头像在磁盘无界遗留，缓存开启时旧路径仍可读。只修当前头像资源生命周期，不新建授权机制。
  - NetworkLogin 已移除旧来源方法，以 Bot、Spec 和绑定身份投影，零个和多个 Bot、隔离实例、远程拒绝、移除后保留离线绑定通过。待真实资料入口。
  - 2026-12-18 / 2 · 限 config/src/network/logins.ts 及直接的 Network 界面。以真实 Spec 和 Bot 投影替换已失效的来源方法；实际保存复用 D06。原生名称和头像的实际修改归 NativeBot。
  - NetworkOwnership 在真实 SQLite 上重现 im.source 不存在，资料保存依赖不存在的 nativeLogin。无 IM 时多 Bot、隔离 QR 和远程字段授权通过。先按现存身份做状态投影和资料更新，不恢复旧 source 接口。
  - 2026-12-18 / 1 · 先只读过一遍 Network 的 Adapter/Login 来源、remoteAccounts 授权、QQNT 登录入口和 Native Profile 的调用链，不以真实账号操作验证。

## 09 · WebUI、Chat 与可选插件

2026-12-18 / 1 · UiEntries 修改入口、页面和贡献生命周期；隔离 Chromium 覆盖多实例、迟到导入、错误隔离和撤销。使用已有 RPC 产物，当前源码构建因 Muon 缺导出未通过。

2026-12-18 / 2 · EntryReview 独立复验 U01 浏览器侧通过、U02 退回：导航中撤销 Network 原页面，同路径候选 setup 未收到 adapterId。只改 `packages/ui/ui` 的页面贡献逻辑，用真实 Settings 的单次初始化行为验证，不能让消费方增加监听。

PageSelection 修正 `pages.ts`，Chromium 23 个断言通过，待复验。

- [x] **U01 入口** — 由宿主按 `ctx.ui.entry()` 声明交付，开发替换与发行产物均可用。共享 Vue、Cordis、UI 与 RPC 运行时身份；同模块两个实例各挂一次，撤销时迟到的导入不复活，单个入口损坏不拖垮其他页面。
  - EntryHosting 真实 Electron、Chromium、已打包模块与 Vite 复验同模块双实例、共享运行时、替换、迟到导入与错误隔离通过。
  - ObserverUIReview 确认真实 Cordis、Vue、RPC 运行时身份和同模块双入口。单页常驻最多四条 HTTP/1.1 连接，多标签仍受浏览器同源连接数限制；Message、Person 和 Network 的受限宿主导入受 E04 阻塞。
  - 2026-12-18 / 2 · UI 入口与 mRPC 一起复验真实组件订阅期、卸载、掉线重取和不重放 Action。使用应用现有 UI 服务端和浏览器加载，不改业务。
- [x] **U02 贡献** — 页面、插槽、组件按所属上下文挂载和释放；卸载后路由、菜单消失，替换组件回到默认实现。安装带 UI 的外部包不改宿主或重建客户端；不扫描目录猜入口。
  - EntryHosting 实际外部包升级、卸载和重装通过，宿主 SHA-256 不变；页面、菜单、组件、插槽和共享样式按作用域撤销。
  - 2026-12-18 / 3 · 只读验收真实外部贡献独立安装和移除，开发替换以及现有已发布宿主，不改依赖及构建。
  - RouteReview 在真实 Chromium 用 SettingsPage → AdapterList 复验一次初始化、回退、撤销、菜单和默认组件通过。仅对未调用的媒体依赖使用隔离，完整宿主另验。
  - 2026-12-18 / 1 · U01–02 先做浏览器侧入口与贡献，限 `packages/ui/ui`，对照 WebUI 设计、宿主入口、Chat 和 Settings。隔离验证同模块多实例、导入中撤销、坏入口及默认组件恢复；宿主交付、发行和真实跨包界面另验。
- [x] **U03 界面质量** — 复看主布局、导航、主题、基础组件和业务页的分工。实际检查键盘、焦点、尺寸变化、空态、长内容、加载、失败与恢复。保留清晰模板与必要样式，不为减少行数把不同交互塞进通用组件。
  - ViewAcceptance 实测 320×240、1280×900、焦点、键盘、长文本、主题及恢复通过。
  - ShellLayout 完成四处布局修正，Chromium 320×240 至 1280×900 验证滚动、焦点、主题和窄窗。
  - 2026-12-18 / 1 · 主布局与主题限 packages/ui/ui 的 App、AppLayout、styles、theme 及通用基础组件，不改页面贡献。真实 Chromium 验证缩放、窄窗、键盘、焦点和空态。
- [ ] **U04 Chat 与 Person** — 两页可分别开关。登录、会话、联系人、群、成员、私聊和频道操作直接消费已有资源。Chat 后端只转发和交付投影，界面负责展示顺序与选择，不重建第二套资源和会话状态。
  - Z04 重开 · `PersonGroup.vue:20–25,60–67` 显示成员名称、头像，不读角色权限。`im/src/resources.ts:35–41,539–561` 返回有效角色，`chat/src/index.ts:66` 整页转交；只要其中有 `permissions: bigint`，`rpc/src/wire.ts:5–10` 就拒绝整页。复验在线、离线成员列表及带同一成员的消息。裁掉界面不用的资料，不删 IM 的权限事实，不把 SAP 的编码规则塞进 mRPC。
  - WindowFinal 真实 Chat/Person 独立启停、联系人、成员、临时私聊、实时成员和离线重开通过。生产宿主导入问题归 E04。
  - ChatResources 用实际 Chromium、IM、SQLite、HTTP RPC 验证访问好友/群/成员、私聊首次实时入列、预览与置顶、频道改名和独立插件撤销，受限宿主仍阻塞于 E04。
  - 冷启动、置顶、联系人打开私聊与真实 Session 通知使用同一个 IM 客户路径；原有 conversation.list/pin、AccountLogin 的 Required<Pick>、ChannelSummary 的同义字段、后端排序和 message.channelId 都要从业务语义重新判断，不用新兼容层。
  - 统一对照真实 Channel 引用和官方 getConversation/setConversation；MessageTimeline 的 message.channelId 不属于现有 SAP，需使用关联 channel.id。禁止恢复已删的协议字段。
  - 2026-12-18 / 1 · 限 packages/chat 的真实 Chat、Person 资源读取、列表和调用入口。迁移旧类型和失效操作，不把 removed unreadCount 再造回来。界面按资源呈现和排序，不能维护第二套会话状态；阅读进度本轮暂停。
- [ ] **U05 消息窗口** — 从会话最新消息位置与 `message.list` 冷建内存 Span。验证最新端、向旧翻页、回到最新、缺口补齐、切换会话、图片迟载与滚动锚点。浏览旧历史不被新消息强拉到底，关闭窗口不停止同步。
  - ProjectionProof 真实双窗口：历史 AC 补 B 后窗口仍是 AC，不论最新预览是否变化；浏览旧页断开期间编辑和撤回，恢复时仅撤回生效。
  - Z04 开放整条窗口刷新和入库交接的复验；保留窗口仅属客户端和现有跨窗口功能。
  - WindowFinal 实际 IM 60 条历史冷开、翻页定位、切换、返回最新和旧端不强拉通过，图片迟载由 ViewAcceptance 另验。
  - ViewAcceptance 真实 Chromium：冷建 50 条、翻页后 100 条、缺口 around、返回最新及切换关闭通过。200px 图片迟载锚点偏移 0.11px；实际 IM 冷启动待验。
  - ChatWindow 隔离 Chromium 验证 200 条裁剪、补页、重试、切换和图片迟载，待独立复验。
  - 2026-12-18 / 1 · 仅 Chat 的 useChatTimeline、MessageTimeline，核对 message.list 和现有 Span，隔离浏览器模拟实际图片迟载、消息推进、翻页和窗口切换；不写阅读进度。
- [ ] **U06 输入与反馈** — 草稿、引用、附件和待发送呈现属于发起端。立即显示不伪造 ID、位置或入库；失败可移除或手动重发，不持久化失败消息，不自动重试。结合 M09 验证正式消息和临时反馈不重复。
  - Z04 重开 · Satori Core `lib/index.js:659` 的 `before-send` 可在实际发送前取消并返回 `[]`。`chat/src/composer.ts:24` 丢掉结果，`useChatDrafts.ts:99–108` 按成功移除待发送项。与 M09 分别复验明确取消、平台失败、结果未知和多条回执；不能把所有空返回武断判作同一种失败，也不能用回执造消息。
  - WindowFinal 真实双窗口验证同端临时反馈、事件与回执不同顺序、失败手动重发后正式消息各一条；ComposerProgress 已验证引用和二进制附件。
  - ComposerProgress 真实 HTTP RPC 与 Chromium 验证回执/事件双顺序、同文并行、多回执、附件、引用、显式换行、手动重发和断线重连。响应头前断线后的重发列入 R06。
  - EchoEvidence 证实 HTTP 和 WS 事件顺序不同，ALS 可指向完全无关的本人消息，反馈不再认领事件。显式换行应由发送方按 Element 语义保留。
  - 2026-12-18 / 1 · 仅 Chat 的 composer、发送相关界面与共享 RPC 声明。去掉 pendingSend 和涉及它的调用方，用现有 Submission 表达进度、失败和结果未知。验证回执与事件两种顺序、多条、草稿与附件、切换及手动重试。
- [x] **U07 回复建议** — `reply-suggestions` 作为可选贡献，关闭后 Chat 独立可用。只在授权配置下发送所需文本，隔离验证无身份、媒体地址和密钥外泄；切换会话、过期、取消和失败不污染当前草稿。
  - SuggestionsFinal 真实 SQLite 历史、HTTP RPC 与回环模型 13 次请求验证无身份、媒体、引用和秘密泄漏；Chromium 验证草稿、取消、过期、失败及卸载恢复。正式宿主依赖最新构建和 E04。
  - SuggestionReview 独立验证七次回环请求、权限与 Chromium 草稿隔离通过。真实历史输入待 IM。
  - SuggestionPrivacy 隔离模型请求与 Chromium 真实 Composer 验证通过，TS 仍缺 getMessageList。
  - 实现会话的回环请求、取消及隔离浏览器草稿验证有记录，会话中断未签收。
  - 2026-12-18 / 1 · 仅 packages/reply-suggestions，真实 RPC 本地授权与隔离模型端点，检查发送文本、凭据、撤销及界面草稿。

## 10 · SAP Server 与 Client

- [ ] **S01 HTTP 操作** — Server 直接消费现有操作表。分别验证 Account 级和选定 Login 的操作、认证、表单、空结果、错误及字段编码。频道 ID 保持平台值；拒绝未授权、未知和越界请求，不把底层错误原文交给远端。
  - PlatformActions 停止前完成九项明确 SP 方法及 501/500 区分，真实双 IM SQLite、SAP 回环 52 次调用及无权限、解绑和不支持路径通过；未独立验收。
  - OperationProof 双 IM 证实九项已存在的 SP reaction 与成员操作在真实具备能力的来源上全部 501，Bot 零调用。只改 IM 公开操作及 Server 的明确不支持处理，选定 Login 后按已声明能力调用，不能开放任意 Bot 调用。
  - Z04 复验：冻结 Methods 收录而 Adapter 已支持的 Reaction 和成员操作，从真实 Client → Server → IM → Bot 调用核查。只读判定哪些是事实处理、哪些只是透传、哪些不能授予。
  - HostOperations 真实 SAP HTTP 验证身份、鉴权、表单顺序与内容、204、错误脱敏及跨身份拒绝通过。
  - ServerReview 真实 IM 与 SQLite 验证认证、会话置顶、原始 ID、身份限制及错误脱敏通过。表单、204 与普通操作待服务整合。
  - SapServer 已实测账号、登录选择、认证、413、未知操作和 WS 连接撤销，表单及空结果需等 IM 公开操作。
  - 2026-12-18 / 1 · S01–02 只在 packages/server/src，按真实冻结的 Methods 表、IMService 及 ctx.im.account 处理请求和事件。认证、表单、终值、提升、慢客户端与快照交接分别用隔离 HTTP/WS 验证，不补阅读操作。
- [x] **S02 WebSocket 事件** — 验证认证、握手、心跳、事件次序、资源提升、断开与慢客户端。快照与实时交接不漏不重，恢复不是重放一次性通知。HTTP 与事件流使用同一身份语义。
  - HostOperations 真实 WS 复验 READY、心跳、事件顺序、显式解绑、恢复无重放；25 个事件后慢端断开，健康端无丢失。
  - ServerReview 复现 unbind 后 Client 保留过期身份；其余双端序号与慢读隔离通过。
  - 显式解绑通知的缺口在 IM，此处验收到达已握手 Client，不能用 Server 合成登录事件遮盖。
  - 独立复验真实 SAP Server 和 IM 的握手交接、事件提升、隔离慢客户端、鉴权及错误脱敏。真实上传、其余响应待 IMService 统一接入。
- [ ] **S03 远程接入** — 每个 Client 只负责自己的来源。接入、冲突、掉线、重连和卸载不替换本地 `ctx.im`；缓存可离线读，不能替远端确认写入。一个来源离开不清掉另一个来源的数据。
  - 仅改 packages/im/src/history.ts、messages.ts 的远端正向缓存及直接相关无用参数。保留真实确认、墓碑、正向页面、会话基线和离线读取，不从历史页缺席或 READY 预览滞后写入隐藏。在线读取照对端，别处隐藏无法凭未返回推断。
  - SourceProof 双 IM 证实 A 已发事件、尚未入库时，B 读历史或重连即可错误持久化 hidden；正式提交前的权威页与实际隐藏后的 JSON 完全相同。两处负推断不能成立，必须去掉。
  - Z04 先只读复测：远端缓存 ABC，短页只返回 AC、间隙内正有未落盘实时消息、READY 预览落后、远端确认操作后再重读。区分页面没有、当前不可见和被主动隐藏，不得损坏离线已有事实。
  - SourceAcceptance 三个隔离 SQLite IM 与真实 SAP，15 组回环通过。每来源一次 READY 基线，快照阻塞时插入实时消息不漏不重，两个来源独立撤销，高位位置与离线缓存、写权限均通过。
  - RemoteAuthority 验证双真实 IM、每次 READY 一次 Account 快照、远端原始位置和分页、离线缓存与拒绝写入。冻结 SAP 无跨来源实时隐藏广播，重读权威数据时同步。
  - 双实例实测原始位置 9011200000002051 被当新消息重新分配成 9011200000002048，且对端已有置顶会话未被接纳；改由 SAP 实际 Account 基线和对端位置决定。
  - 远端登录已区分连接和平台状态。下一轮只整合远端权威的历史、实时位置及会话，回写由对端确认；不得以平台 SP 的本地分配路径重新编号。
  - SapClient 完成真实 Bot 接入，已连服务与平台在线分别判断，隔离回环测试双来源冲突、断线恢复和媒体通过。待两套真实 IM 权威位置整合。
  - 先完成 Client 在协议边界按真实 Methods 发 HTTP、WS 恢复 Bot 和按平台登录转发；不定义第二个 IM 或远端配置管理。重复登录不能覆盖现有来源，重连不改变本地 sn。
  - RemoteBoundaries 确认 Client 可复用 Satori Bot，不恢复 connect/receive 接管；远端历史位置、会话写入仍由对端决定。只在 packages/client/src 接入真实 Bot 和同源媒体，IM 的远端权威与离线读取分别验收。
  - 2026-12-18 / 1 · 只读核对 SAP Client 转交与现有 Satori Bot/Adapter 的复用方式，身份冲突、断线重连、资源提升和 authority。不能让远端接管本机配置。
- [x] **S04 组合与权限** — 只开 Client、只开 Server、两者同时启用及都关闭分别验收。远端不改变本机入口、布局和原生权限；本地调用不绕网络，不合并不同实例的原生平台。
  - SourceAcceptance 实测四种组合、本地不绕网络、原生身份不合并、同身份冲突隔离、SAP 不能触达本机 UI、配置或原生 RPC；UI 入口仍属本机。

## 11 · Desktop、启动与发行

2026-12-18 / 1 · DesktopBoundary 修复退出归属与 WebContents 所有权，隔离 Electron 和 TS 通过。LauncherHome 修复项目识别、恢复和重启参数，独立临时安装与恢复通过，Launcher 的真实进程重启尚未验证。两项分开复验。

ElectronReview 用 Electron 45.6.1 实测最后窗口关闭、插件重装、退出清理、附属视图拒绝、文档和导航限制通过。真实 UI 和正向对话框/外链未覆盖。根作用域清理错误可能由 Cordis 消化，归 A04。

- [ ] **L01 Electron** — Backend 在 Main。验证 `ready` 前的协议注册、窗口重建与退出、导航限制、可信文档、外链、对话框和 IPC 来源。保留沙箱、上下文隔离、禁用 Node 集成；普通桌面自用不监听 HTTP 端口。
  - DesktopBoundary 和 ElectronReview 真实 Electron 45.6.1 验证自有主框架、附属窗口与导航、协议注册、窗口卸载不退出、Launcher 根释放一次及异步退出。正向系统选择和外链待验。
  - 2026-12-18 / 1 · 只改 `packages/electron/src`，核对 Launcher 的早期调用、UI 的可信文档和 RPC IPC 消费。隔离 Electron 验证窗口生命周期与来源限制，不启动用户项目。
- [ ] **L02 Boilerplate** — 脱离 monorepo 后，Node 与 Electron 加载同一项目入口。按声明组合插件，不硬编码业务清单；无头项目能去掉 WebUI、Electron 和 mRPC，自用桌面不需要 SAP Server。
  - ProductionHttp 已声明宿主直接依赖，复用既有锁定版，临时离线 immutable 安装后 Node 与 Electron Main 真实 HTTP/WS 回环均通过。完整 Bundle 待复验。
  - 用户明确允许仅改 boilerplate/package.json 和 yarn.lock，声明生产 undici ^8.12.2，使用已锁定 8.14.1。按普通 Node 和 Electron 的真实出站重验。
  - HostDependencyCheck 复现：脱仓离线安装后 Node 24.16.0 和 Electron Main 45.6.1 全部出站 HTTP/WS 均报 please install undici。隔离仅增加 Boilerplate 生产依赖 undici ^8.12.2，复用锁定 8.14.1，无 flag 两种宿主均通过。boilerplate/package.json 超出原授权，待批准。
  - ProjectResolution 已在真实独立安装去掉 UI、Electron、RPC、SAP Server，Node 和 Electron 均可用同一项目入口加载；完整默认组合待验。
  - 2026-12-18 / 1 · 只读核对 launcher/build/develop.mjs、launcher/src/start.mjs 与 Boilerplate 真实安装布局。用临时 Home、真实现有安装和隔离独立项目，实测原生加载差异。
- [ ] **L03 Bundle** — 空缓存、断网、无全局 Yarn、无本地 `portal:` 路径时，从可信发行物完成首次安装。验证锁定依赖、目标架构、原生模块和失败中断；不发布半成品。
  - 2026-12-18 / 1 · 只读验收实际构建入口的发行包布局、脱离仓库后包内容和安装。真实业务完整构建等待 IM 与 Chat 整合。
- [x] **L04 Launcher** — 先取得单实例锁。区分首次准备、正常启动、旧项目与损坏项目。二次启动不重装、不覆盖配置；恢复保留原目录，不依赖 WebUI，不无限重启。
  - RecoveryReview 独立隔离 Electron 45.6.1 首次安装、修复、恢复均实际重启。分隔符、位置参数、损坏回执和有效备份混用通过，恢复后清单、锁与模拟历史保留。完整发行另验。
  - 2026-12-18 / 1 · 仅 `launcher/src`，从 Distribution 设计核对启动、Home、失败与恢复，使用临时项目验证首次、二次及损坏状态。旧数据只读分析，不能改迁移、依赖、打包配置或实际用户目录。
  - LauncherReview 隔离打包 Electron、真实重启和 SIGKILL 恢复通过，但 `--` 之后的位置参数会触发维护命令、坏回执会遮蔽完整备份。退回 `main.mjs`、`home.mjs` 按原范围修复。
  - HomeRecovery 修改维护参数解析和备份筛选，真实隔离 Electron 首装、重启、修复与恢复通过，待独立复验。
- [ ] **L05 升级** — 更新一个项目依赖再升级宿主，保留用户配置、空组、凭据、历史与外部插件。新模板只影响新项目，失败能回到可用项目。
  - Z04 重开 · `launcher/src/migrate.mjs:77–80,107–116,198–205` 递归遍历不同组，却只记最后一个 `ui`、`web` 和 HTTP 启用条件。以两个隔离组、不同配置与条件复验，不能把一组的 Web 配置写给另一组。另验连续恢复：`home.mjs:365–408` 选最新备份，恢复本身也产生备份；最新不等于最后可启动。
  - RepairAcceptance 离线 V3 宿主冷修复仍运行 V1 项目，原有配置、空组、凭据、历史和归档保留；补缺通过，不兼容和篡改均拒绝，实际 --launcher-restore 成功。
  - UpgradeReview 另已验单包升级、宿主升级、外部插件与空组保留、错误版本恢复、旧预设不复活成功。
  - UpgradeReview 退回：宿主升级后 repairProject 强制覆盖项目锁定的同名旧 tarball，删除安装和 zip 缓存而保留旧包时，真实 Electron 修复触发 YN0028。保留项目仍有效的归档，不允许把修复变相做成升级。
  - 先用临时数据验证升级与失败恢复，不触碰实际项目、数据库或凭据。
  - 2026-12-18 / 1 · 先只读检验 Launcher 的升级和恢复流程。只在隔离 Home、离线包与回环 registry，保留项目声明、外部插件及模拟状态，不迁移数据库。

## 12 · 需要核实或请用户决定的边界

以下是要回答的问题，不是新增字段、表、服务或 API 的授权。先用冻结模型和真实消费者说明能否表达；已有能力足够时记录依据即可。未决只阻塞依赖它的部分。

- [x] **D01 资源归属** — 用两个 Login 同群、跨平台同 ID、解绑再绑定证明当前关联怎样唯一定位各自的资源、消息和阅读事实。区分本地主键与平台身份，不能默认再铺一组身份列。
  - 用户另批准仅在 SAP Friend、GuildMember、GuildRole 及对应三表增加可选 active。有效关系与历史资料分开，自己所属的群从本人 GuildMember 取得，平台明确变动和完整名单可更新有效性，旧页和零散资料不能复活成员资格。旧数据缺省不宣称有效，不迁移。
  - IdentityReview 实际 SQLite 双登录、跨平台相同频道及已有事件都按关联正确定位，重开及解绑前后通过。阅读实现仍暂缓。
  - 2026-12-18 / 1 · TableRelations 实测两个 Login 可各自关联 Conversation；没有列表项的历史只有 Message → Channel，重开后不能判定属于哪个 Login。解绑再绑保留资源关联，不能用列表代替归属。
  - 用户确认：Channel 按 Login 分开，Message 沿 Channel 归属，不直连 Login。SAP 仅补五个可选关联：Channel.login、Channel.guild、Friend.login、GuildMember.guild、GuildRole.guild；表用 manyToOne，按 (login,id)、(login,user)、(guild,user)、(guild,id) 分别唯一。User、Guild 的存储 id 分别唯一，值为 `{platform}:{id}`，按首个冒号拆回原始 id，不增列。主键仍为自增 uid。
- [x] **D02 编辑历史** — 当前资源会变化，事件引用本身不能证明当时的内容。确认哪些事件要入库、每次编辑的新内容在哪里保留，以及旧数据能恢复到什么程度。
  - 已确认 Message.history 只保留实际观察的每次新内容，不补初始版本、不把事件引用当历史快照。真实 SQLite 重开、反复编辑与旧页已验证；先编辑后见原文的预览缺陷归 M07。
  - 独立文件 SQLite 验证每次编辑的新内容、旧页不回滚；未知原文编辑的时间线位置仍退回 M07。
  - 2026-12-18 / 1 · TableRelations 实测同一 Message 的创建与编辑事件在编辑后都读出 v2。上轮讨论过历史保存各次新内容，冻结契约未声明，待确认。
  - ModelAcceptance 独立重现两次编辑只能读到最后一次内容。满足用户确认的增补条件：SAP.Message.history 可选字符串数组，模型用 JSON；按实际观察顺序记录各次编辑的新内容，不造旧版本，事件表不变。
- [ ] **D03 阅读位置** — `message.read` 可写，`unreadCount` 已删除。确认位置如何持久化、查询、跨端恢复及在重排后保持含义；不从滚动位置或未读数倒推。
  - 2026-12-18 / 1 · TableRelations 用 `message-read` 关联 Login、Channel、Message，重排后可读到目标的新位置，不依赖 Conversation。能表达不等于已决定按此实现，远端查询也待确认。
  - 用户要求暂缓阅读设计，未授权任何读位置变动。
- [x] **D04 发送回声** — 没有共同 ID 时，确认发起端能够可靠关联哪些操作与本人事件。无依据时不猜测、不为消除重复而吞掉真实消息。
  - QQNT 与真实 RPC 证明不论 ALS 有值或无值均不能据此关联本人事件。操作反馈独立于时间线，回执只结束操作。没有共同键时不用内容、时间或本人身份认领正式消息。
  - EchoEvidence 在隔离 QQNT 复现：WS 先到没有发送上下文，重连后另一设备本人事件反而带有前一次发送的上下文。不能凭 AsyncLocalStorage 认领消息。发起端只追踪操作，正式消息只来自事件或历史。
- [x] **D05 引用寻址** — 引用目标不在窗口时先按现有呈现约定处理。若需按 ID 取得消息，先核对 SP 已有能力和平台限制，不默认新增协议或回填流程。
  - ProtocolAcceptance 复核窗口、Element 与桥接调用通过；实际渲染归 E03。
  - 2026-12-18 / 1 · 上游 `message.get(channel_id, message_id)` 已存在，QQNT 也有按 ID 获取的桥接操作。按 CONTEXT 的明确决定，`MessageContent.vue` 优先内联，再找窗口内目标，缺失显示占位，不增加查询、字段或回填。
- [x] **D06 配置提交** — 明确保存成功的时点、失败后的运行状态与磁盘状态、条件禁用项怎样展示。用官方 Include 的实际行为说明差距，不把旧草稿接口当需求。
  - 用户选定：声明保存与运行结果分开。校验后通过原生 Include 编辑，核对磁盘才算保存成功；写失败或已知冲突保留草稿，插件运行错误另外展示。接受 Include 本身的并发限制。
  - IncludeSemantics 以原生 Include rc.2、Spec rc.0 和独立 Node/Electron 实测：直接声明的项目依赖与 Spec 同处一个安装时可加载。禁用组、嵌套编辑可保存，但写入和校验失败时 settle 仍可能成功，应用失败时磁盘已变。官方 main 另有未发布的状态快照。原生提交缺少回滚保证，不改写已确认的成功条件。
- [x] **D07 维护范围** — 确认 Muon 的维护和交付位置，以及上游缺口、开发联调和发行依赖各自的处理范围。需要动外部仓库、依赖或配置时分别取得授权。
  - 上游归属与修改边界已确认。后续仅按下列范围交付。
  - 2026-12-18 / 1 · MuonBoundary 核对 0.2.2：单批 observe 可用，持续提交追加 A、B 回放为 AAB，不导出 `createObserver`，RPC 入口不能加载。旧补丁仍有 BatchTree 合并错误；保留上游编码与回放，持续观察维护位置待定。
  - 2026-12-18 / 2 · 用户确定 Muon 是独立 fork 维护的特例，语义对齐 [shigma/muon](https://github.com/shigma/muon) 的 Rust 实现，不在 RPC 内自建。先核对上游版本、观察、批处理、编码和回放的实际差异，确定 fork 所在位置再改。
  - 用户确认 `../muon` 原分支维护观察器和回放，`../satori/packages/core`、`../database/packages/sqlite` 仅改各自确认的上游问题，均随本地源码归档纳入开发与发行。Element 与 Core 其余缺口暂缓，不在应用内修补。

## 13 · 统筹者最终验收

- [ ] **Z01 本地完整往返** — 从干净项目到登录、实时收发、翻页、编辑、撤回、隐藏、阅读、离线重启。对照最初的功能清单核实行为，慢写入、断网、失败与恢复也走一遍。
  - 本轮用无真实账号的隔离项目覆盖真实本地入口，源浏览器与 Electron 发行宿主分开验。暂缓阅读和未修的上游能力不得冒充通过。
- [ ] **Z02 多端一致** — 桌面 IPC 与浏览器 HTTP 观察同一实例；快照期间状态变化、置顶成功与失败、独立窗口、切换来源、迟到响应、重连及卸载。事实收敛，临时状态不串端，不重发动作。
  - TransportComposition 真实 Electron、Chrome 共享同一 IM/SQLite，快照期间收信、置顶成功和失败、隐藏回退、迟到响应、断开恢复、两次派发各只执行一次。生产 Chat 被 E04 阻断，此为宿主 RPC 证据，不是页面验收。
  - WindowFinal 独立双 Chromium 与 HTTP 一共 14 个场景通过；跨 IPC 尚待验。
  - CommittedViews 已接通提交后资源变更、隐藏与确认删除，当前窗口恢复时核对可见性。两 Chromium 实测重复通知、断线、草稿与滚动通过。下一轮以真正 IPC + HTTP 同一 IM 的两端观察复验，不改变生产 CSP。
  - ChatAcceptance 用两个真实 Chromium renderer 分别实测：隐藏与平台已确认无回声的删除，两端预览都回退，但另一窗口仍展示旧消息；无消息的好友或群改名，两端侧栏都保持旧名，而 IM 重查已是新名。需投影提交后交付变化，不伪造消息事件或重载全部历史。
- [ ] **Z03 可替换性** — 实际停用并恢复 Chat、附件缓存、平台插件、远程入口和一种传输；核对仍可工作的部分。按 L02–L05 做一次脱离开发仓库的安装、启动、更新与恢复。
  - TransportComposition 实际撤销恢复 Chat、缓存、平台、SAP 与两种传输，IM 收信及另一传输不受影响；离线安装与恢复另验。
  - EntryHosting 真实外部入口增删替换不重建宿主，SuggestionsFinal 已验建议停用与恢复；需核对同一 IM 上存储、平台及传输的可替换性。

### Z04 · 全盘设计审查

- [ ] **Z04 全盘设计审查** — 这是独立于实现和局部验收的一轮设计审查，不是一次综合 Code Review。审查对象是整个项目，而非本轮 diff。即使每个局部都能工作，也要判断它们是否应该以现在的方式存在、组合和演进。
  - 2026-12-18 / 3 · EventWrite、ObserveCall、OpenLogin、AppOpen 独立追查收信与重叠历史、双窗置顶、扫码与重载、宿主启动与撤销。统筹复核调用和上游源码，以下包路径相对 `packages/`。只读，未运行场景；确认设计后按原业务项复验，不签收 Z04。
  - 2026-12-18 / 2 · 暂停全部新增与修复，只读审查。WhyFacts、WhyEdge、WhyVue、WhyTree、WhyWire、WhyRuntime 覆盖 15 个包、Boilerplate 与 Launcher。统筹按「能不能删？」复核真实调用，不以文件数、通过测试或估算删行数代替依据。以下静态发现未实施、未运行验收，不开放冻结协议、数据库模型或其他修改范围。
  - 首轮统筹裁定：从零不会保留当前全部设计。八项初审均提出了结构问题，局部通过不等于整体通过。以下按事实与消费者裁定，不按审查意见票数改代码。

#### 2026-12-18 / 4 · 全仓逐文件复核

按路径去重，`packages/`、`launcher/`、`boilerplate/` 现行文件 **248** 个，含清单、构建、模板与样式；另读 IM 归档 **15** 个、Koishi 夹具 **3** 个，共 **266/266**。归档与夹具不计精简收益。根清单、锁文件、工具配置、两份 README、贡献说明及设计依据另核。依赖源码按调用追查，生成物、第三方发行物和运行数据不计入。以下为静态结论，未运行场景，未改实现；路径默认相对 `packages/`。

| 范围与审查者 | 文件 | 统筹裁定与复验依据 |
|---|---:|---|
| IM、Protocol、IM Storage · AllIM | 20 | `im/src/messages/order.ts` 只把比较和 `orderBy('seq', direction)` 换个名字，可连文件一起去掉。`session.ts:165–256` 与 `messages.ts:259–286` 两次排位才是大头。保留区间算法、离线绑定、角色关系、附件租约；不以等待落盘换取一次排位。 |
| QQNT、Client、Server · AllEdges | 24 | `bridge/transport.ts:20–64` 仅建连前读身份。桥端换号而 WS 未断时，反复比较旧 Bot 的 `selfId` 证明不了来信归属，E01 先用隔离桥复验。S01 区分 `guild.approve` 与 `guild.member.approve`：QQNT 有后者，IM 只有前者。S03 对照 SP 的 `reaction-deleted` 与 Core 的 `reaction-removed`，`client/src/ws.ts:17,118` 只认后者。 |
| Chat、Element、回复建议 · AllChat | 28 | `useChatTimeline.ts:450–481` 恢复时只核对可见性，不能恢复旧窗口里的编辑和重排。`reply-suggestions/ui/index.ts:27–40` 按内容变化重取，后端 `src/index.ts:64–72` 只比 `seq`；U05/U07 复验同位置编辑先上屏、后落库。窗口范围、草稿快照、引用占位和发给模型前的脱敏各有独立用途。 |
| Config · AllTree | 30 | `PluginDetail.vue:61–63` 指导关闭本地 IM 再启用 Client，和 `client/src/index.ts:30` 注入 IM 相反，应删这段指导。K06 区分本机页面调用 `config.snapshot`、`adapter.logins` 与受限 `network.*`；后者不是无用接口，前者不能证明远程页面可用。按 D06 保留落盘核对、失败停写和草稿，不另造回滚。 |
| RPC、HTTP、IPC · AllRPC | 18 | `rpc/src/evaluate.ts:158–165` 只取最终值仍编码再回放中间增量。可省这段往返，不能再执行一次操作或悄悄改变非法输出的结果。先消除同一范围的重复会话查询，不在通用层合并两次发送；保留观察者间的可变值隔离和背压。 |
| WebUI 宿主、Electron · AllHost | 43 | `ui/src/{http,electron}/index.ts` 重复管理同一媒体来源的注入与撤销；窗口、文档、端口和原生调用的检查针对不同对象，不能一起删。`ui/ui/connection/loader.ts:120–137` 调度挂载就报就绪，`App.vue:27` 据此报无页面；慢入口与真正空清单须分开验。 |
| WebUI 基础组件 · AllKit | 69 | 15 组入口、54 个 Vue 文件。`context-menu/ContextMenuPortal.vue` 未导出，Content 直接使用 Reka；`NativeSelect.vue:13–38` 排除全部三个属性后还展开空对象；`avatar/index.ts:8–24` 三个尺寸变体全空，尺寸由 `data-size` 生效。可删这些空转，不能按仓内调用数删公开组合部件。 |
| Launcher、Boilerplate · AllDist | 16 | `launcher/forge.config.mts:10–19` 的类仅交付一个 `prePackage`，Forge 已有同名配置钩子；替换时核对与 Vite 的执行先后。保留首次安装、异常清理和恢复。两份 README 漏了 `../muon` 和安装前执行 `node launcher/build/dependencies.mjs`，干净检出没有锁所指的八个本地归档。 |
| `im/arcived/` · PastIM | 15 | `native.ts:200–250` 能投递给另一 Account，现行 `identity.ts:90` 仅声明 `login.get`。原生互发、附件和阅读不能当成删掉的冗余。按 I01、C03、D03 的范围处理，不恢复旧表、旧路由或 `unreadCount`。 |
| `fixtures/koishi-sp/` · 统筹 | 3 | 独立 Koishi 项目，不是应用的第二份 Cordis。`server.cjs:48–64` 发送后记录双方历史，只派发对方回复；测试覆盖 SP 接入，不证明 M09 的本人实时回声。 |

- 冻结契约优先于过期示例。`_docs/App-State-Design.md` 的 `login.list`、`conversation.list/pin` 与 `protocol/src/universal.ts:26–42` 的 `account.get`、`conversation.get/set` 不一致。`message.read` 有声明而 IM 无实现；D03 仍暂停。`Event.account` 是必填，Client 丢弃不代表 Server 可以删。无协议、模型变更授权。
- 复验回到原业务项：C02、R04、U04、U06、L05 已重开，保留原通过场景和新增反例。其余删留判断不代表已实施或通过验收。

#### 八项分别派工、记录和验收

- [ ] **Z04.1 概念与词汇** — 每个概念是否有存在的必要？是否符合 [CONTEXT.md](_docs/CONTEXT.md)？指出同义概念、混用的名字，以及删去某个概念后究竟哪项真实需求无法表达。
  - OpenLogin · `adapter-crossgram-qqnt/src/login.ts:13–37` 中本地扫码的 `id` 是转成字符串的 Bot `sn`，授权远程的 `id` 却是 Spec ID。前者没有第三种身份，后者必须与 `sn` 同时校验，否则实例 A 的授权能操作 B。改本地参数前须核实 RPC 契约，不能把远程归属检查当成重复。
  - 裁定：由 Config 的存储操作中去掉「messages」伪清理语义，保留 Settings 明示的重建窗口和真正的媒体清理，前者只由 Chat/UI 处理；不删除历史。Network 按 SP Login 与实际 Adapter 归属表达，不改用户选择的账号语义。
  - TerminologyDesign 退回 Network 对 Login 的平行类型、平台目录与会话混名、UI 窗口刷新伪装成消息存储清理、平台 ID 与位置混用。
  - TerminologyDesign 看代码前：按平台身份、运行身份、存储身份、时间线位置和界面键各自的含义核对；无独立语义的名称和类型不留。
- [ ] **Z04.2 事实归属** — 同一个事实是否只有一个持有者？沿写入、读取、投影和恢复追到来源。哪些状态、投影和同步机制只是为了让两份事实保持一致？
  - EventWrite · `im/src/session.ts:110` 已把资源提升到事件上，`resources.ts:245–315` 又从 Message 取相同字段。事件不需要第二次提升；`history.ts:132` 的 API 结果仍含嵌套资源，不能删掉那里的读取，也不能把操作者当成发言者。群消息关联只读 Member 的 `uid`，`im-storage/src/index.ts:97–100` 只读消息内容或头像，都不需要展开 Member 的 User 和 Roles；成员详情确实需要。
  - AppOpen · `ui/src/electron/schemes.ts:5` 已定义桌面媒体地址，`ui/ui/browser.ts:22` 又写一次。宿主已选择并提供 `mediaBase`，Element、Chat、Network 各自再猜 Web 默认值没有依据；桌面缺失注入也不等于应走 HTTP。
  - 裁定：Conversation 存在即成员，无 active；存储关联不是复制资源，不能删表字段。保留可用一次关联查询冷启的最新消息关联与私聊对象，禁止再写摘要。Chat 不以 Conversation 的变化判定消息提交，不重复断定编辑胜负。
  - OwnershipDesign 退回实时/持久化双排位、Chat 自判版本与恢复、远端缺席推断隐藏及资源多头回写。统筹另核对冻结关联的正当用途。
  - OwnershipDesign 看代码前：区分唯一可写事实与可恢复投影、调用中的暂态；沿恢复、并发和断线追到唯一写入者。
- [ ] **Z04.3 上游范式** — 哪些代码实际上在重新实现 Cordis、Satori 或 Database 已有的能力？对照上游公开契约和实际用法，区分必要的应用差异与应当删除的接管、包装和补丁。
  - WhyFacts · `im/src/resources.ts:154–243` 对 Channel、Role、Member、Friend 先查存在再选 `set/create`。Database 已把关系唯一键展开，SQLite `upsert` 自己匹配并更新或插入。应去掉应用层同一次判断；`upsert` 返回写入统计而非自增 `uid`，不能据此删光取键操作，也不会代办 Member 的多对多角色变更。`model.ts` 的 Message 只有普通索引，不能照搬资源唯一键的结论。
  - WhyEdge · `client/src/remote.ts:119–125` 已构造 FormData，Cordis HTTP 原生接收它，不必再借 Response 拆出请求体和 Content-Type。反例：不能以同样理由删裸 `http()` 结果的状态检查，它与 `http.get/post` 的失败语义不同。
  - 裁定：保留 Bot、Session、Include、Spec 和真实上游缺口下的必要差异，不把尚不存在的上游 API 当作项目已可用的能力。不加 patch、CSP 例外、私有框架或启动参数。
  - UpstreamDesign 对照公开上游：Include 的写入结果、Spec 与 Satori 的来源归属、Bot 的内部路由和 SAP 编解码存在缺口。未发行的 Satori 版本、Element 顶层动态求值与发布包实物已分开核实。
  - UpstreamDesign 看代码前：逐项对照公开的 Service、effect、Include、Spec、Bot、Session、Database 和 Vue 契约；真正缺口须有版本、消费者和可复现依据。
- [ ] **Z04.4 业务纵切** — 从用户操作到最终呈现，经过的每一步是否必要？按实际操作从入口读到事实来源，再沿事件和投影读回界面。覆盖失败、离线与恢复，指出可以整段去掉的转发、转换和中间状态。
  - ObserveCall · `chat/ui/composables/useChatChannels.ts:101` 置顶把末条 Message 和私聊 User 一并传回；`im/src/index.ts:127–142` 只用 Login、频道 ID/type 和 pinned。可不传这两个可选资源。Chat 只等成败，排序来自订阅；这不足以删掉公开返回类型，远端确实使用 SAP 回执恢复会话。
  - ObserveCall · `im/src/session.ts:145–154,272–275` 先派发远端事件再写库，`messages.ts:243–245` 写完又通知；`chat/src/index.ts:43–56` 两次都让每个窗口查询全列表。应去掉远端写前读旧值的工作。不能全删 `conversation-updated` 监听：本地置顶在提交后才派发，且各窗的退出与重连独立。复验需覆盖回执和事件的两种先后顺序。
  - OpenLogin · `config/ui/network/NetworkEditor.vue:23` 只把当前 Login 包成单元素数组，`QqntLogin.vue:16–45` 却在一个组件内维护两个 Map、集合差和多块画布。多账号由外层列表负责；保留面板关闭或扫码成功后忽略迟到图片和释放位图的行为。
  - 裁定：即时接收不等落盘，已知值修正是投影，不再发一条消息事件。核查慢写、重排、旧编辑及断线期间可见性。远端观察缺失不等于主动隐藏，先用真实不同步场景判定可用的证据。
  - VerticalDesign 退回实时事件与提交投影交接、远端权威路径和 Include 重复解释。需要区分真正的冗余与上游没有公开能力的差异。
  - VerticalDesign 看代码前：从配置平台到收发、同步、恢复，再从安装外部插件到页面挂载与撤销，两条路径逐步核对。
- [ ] **Z04.5 包与文件组织** — 职责边界、依赖方向、目录层级、文件拆分是否自然？从一项能力由谁提供、谁消费、哪些代码一起变化来判断。检查公开入口、失效导出、归档和文档分歧，不以拍平目录或减少文件数为目标。
  - AppOpen · 不采纳「启动顺序相同就删 `launcher/src/start.mjs`」。`boilerplate` 的 CLI 入口没有交给 Electron 可释放的根作用域，开发时 Home 和依赖目录还可分离。`ui/ui/connection/loader.ts:77–114` 按实例撤销也有反例：同一模块挂载两次，删一个不能卸掉另一个。
  - WhyRuntime · `ui/build/index.ts:68–92` 主动关掉 Vite 写盘，再手写逐文件建目录、写文件和等待。Vite 能直接写目标目录；保留入口、样式、Import Map 与 CSP 的生成。复验还要确认不清空既有产物，不能把清空目录当作等价行为。
  - 用户指出 IM 六个文件足够。统筹停止按局部验收项扩写 IM。当前 src 有 13 个文件，messages/order.ts 仅转发比较与 orderBy；即时位置、存储合并、窗口纠偏和各处来源探测才是优先消除的重复职责。不能靠拼大文件、移动到别包或继续堆逐项修补达标。先重新讨论 IM 整体边界。
  - 裁定：传输、入口交付与权限策略分别核对，实际启停不能被二次挂载抵消。Launcher 的正常退出、离线安装恢复和应用发行物不等同 SDK；不按退回意见删除归档、改模板或新增发行入口。
  - PackageDesign 退回 UI 内隐式挂载传输与授权策略、载体编解码混在 RPC、配置编辑参与启动、Bundle 重写发布清单。真实运行出口、声明交付和历史归档须分开处理。
  - PackageDesign 看代码前：按可替换能力和实际开发、发行消费者决定包、公开出口及目录职责。
- [ ] **Z04.6 代码表达** — 命名、类型、函数、控制流是否直接表达业务？从调用处检验正常路径、错误和副作用能否顺着读懂，指出没有实际作用的抽象、类型运算、断言和死代码。
  - WhyFacts · `im/src/resources.ts:104–108` 每次传进来的 Login 都会被覆盖，删传参而非删 `im/resource` 携带的 Login。`resources.ts:254–261` 中 `guild-deleted`、`guild-member-deleted` 在 Core 派发 `internal/session` 前已归一为 `removed`；历史页不传事件类型。`history.ts:337` 再查 `message.list`，而 `index.ts:472–482` 刚查过且中间没有等待；跨网络等待后的来源核对另有必要。
  - WhyVue、WhyTree · `chat/ui/components/MessageBubble.vue` 的唯一调用者始终传 Message，发送进度另画，无需无消息的默认插槽。`config/ui/useConfigEditor.ts` 从草稿 Map 的键再造 dirty Set 只为 `.has(id)`，可直接问原 Map；不能删异步保存期间辨别新旧草稿的判断。
  - 裁定：位置和平台 ID 不可混用，先检验十进制 ID 与无 ID 的 seq 撞值；真实 Login 与当前来源的寻址规则应由一处表达，不能靠在各处重复探测对象字段。
  - ExpressionDesign 指出身份/来源判断、字段断言、传输编码和配置提交流程混杂，保留真实区间算法、队列、窗口与回放职责。
  - ExpressionDesign 看代码前：从消费端逆查成功、失败、缺数据与取消路径，逐个追问中间表示、分支和断言的业务依据。
- [ ] **Z04.7 复杂度与性能** — 有没有无依据的防御、重复计算、查询、复制和生命周期管理？用实际调用、查询计划或可复现的场景说明代价，先判断工作本身能否取消，再考虑优化。
  - EventWrite · `im/src/messages.ts:296–325` 重叠历史对未变的关联仍执行 `$connect`，Database 的 `manyToOne` 更新会再查目标行。多余的是同键重连，不是整页处理：同一消息仍可能补齐头像、群名片、编辑版本或连续性。资源变化时会话仍须更新。
  - OpenLogin、WhyTree · `config/src/transactions.ts:181–187` 重载一个声明先生成全树快照，`projection.ts:101–184` 逐项展开服务、Schema、配置后才找目标。重载不消费这些表单值。保留父组停用、名称匹配以及加载失败尚无组件 Fiber 时的重启，不能把已调度当作成功。
  - WhyEdge · `im/src/history.ts:376–392` 与 `adapter-crossgram-qqnt/src/index.ts:116–140`：QQNT 上线后两次遍历 `dialogs`，再逐群请求已知的唯一频道。`visited` 只阻止重复抓历史，拦不住前面的请求。核对同一页能否同时提供 Guild、Channel 和自身成员关系；不能简单跳过群同步或假定其他平台也只有一个频道。
  - WhyWire · `rpc/src/call.ts:46–65`、`rpc-http/src/client.ts:112–159`、`rpc-ipc/src/client.ts:91–99` 各自判断响应序号。先确认消费端能否直接告诉传输端本帧是否真正结束调用；重复的终止帧不能结束仍在进行的调用。不能在现有回调语义下直接删计数。
  - 裁定：优先消掉每观察者各自重读会话、无效历史写入、平台重复发现和完结后驻留。保留可变消费者之间的值隔离、慢读者上限、媒体加密和故障恢复，不能以共用可写对象或复用 GCM nonce 换速度。
  - ComplexityDesign 退回每个观察者各重查全列表、重复历史发现、持有完整末条消息、无界分页跟踪和重复复制。静态成本推导作为核实线索。
  - ComplexityDesign 看代码前：按历史量、频道数、窗口和观察者数量，判断必要查询、复制和驻留量，静态推断与实测分列。
- [ ] **Z04.8 功能完整性** — 精简是否牺牲了真实能力、扩展性或正确性？对照原始需求、A01 功能清单和实际消费者，核实可选组合、独立替换、异常路径与恢复；不能拿断开的功能算作精简。
  - 统筹复核 · `reply-suggestions/src/index.ts:64–82` 取近期历史并与来参 `seq` 比较，不是重复读取界面已有文字；服务端要确认末条消息仍符合条件。也不能直接复用 Chat 预览发给模型：提及、链接和引用里的信息不应随预览外发。关闭建议只撤销 `input-top` 贡献，普通输入和发送须继续可用。
  - 裁定：按真实授权组合查 Chat 与 Network 访问、操作表截断、项目目录与运行依赖；不因存在 IM 内部方法就增加任意远程管理，也不把声明迁移改成未获准的旧库迁移。
  - CapabilityDesign 指出 Chat HTTP 访问与授权消费、平台能力、动作入口、宿主装配、头像目录的边界问题。旧资料迁移和 Conversation.active 并非已确认需求。
  - CapabilityDesign 看代码前：从用户可独立执行的操作和替换能力核实功能、异常与恢复，不拿库函数存在代替可用。

#### 执行顺序

1. **先推导，不看实现。** 每项交给新的独立审查会话。任务书只摘录对应审查项、原始需求、用户已确认的设计边界和上游依据，不附实现者的解释、历次验收结论或现成解法。审查者先读 `CONTEXT.md` 和原始需求，核对上游已有能力，在看项目实现前写下应该存在什么、由谁负责、为什么需要。
2. **再读代码，指出差异。** 用第一步的推导对照实际代码和调用方，尤其指出哪些东西根本不应该存在。每项记录「应有设计 → 实际路径与证据 → 差异及影响 → 建议删除、重做或保留的理由」。不能只列局部写法或以测试通过证明设计必要。
3. **统筹者亲自通读全局。** 综合八项结果，沿跨包业务路径复核相互依赖和冲突，决定哪些局部设计需要整体推翻、哪些能力必须保留。记录取舍、受影响的消费者和需要重新打开的验收项。涉及冻结协议、数据库模型或范围外改动，仍须先与用户确认设计和授权。
4. **重新派发，重新独立验收。** 按裁定后的完整职责和业务路径开新会话修改，再由新的独立审查者从原始需求复验。修改影响的局部项、相邻路径和全局设计一并重审，直到全局成立。不能用实现者自证或累计通过数替代统筹者的最终判断。

#### 结案前必须回答

**假如今天从零开始，已经知道全部真实需求，也充分理解了上游提供的能力，我们还会把这个项目写成现在这个样子吗？**

统筹者必须记录答案和依据。**如果答案是否定的，就不能结案。** 回到第 3 步，重新裁定、派工和独立验收。依据不足同样不得签收。

**2026-12-18 / 4 · 答案：不会。** 一条消息在实时交付和存储时分别排位，窗口还要再判断版本；反过来，创建私聊时已经知道的对端却没留到首次入列。要消除的是重复作决定的代码，保住的是下一步真正需要的事实。逐文件审查已完成，Z04 不通过，Z05 不签收。继续暂停新增和实现修改。

### Z05 · 结案

- [ ] **Z05 结案** — 只有 Z04 八项全部通过、统筹者亲自通读并对上述问题给出有依据的肯定回答，才能进入结案。汇总针对性检查、全仓 `yarn check`、相关构建与真实界面验收证据。与 A01 同口径比较，解释真正消失的职责和仍需保留的复杂度。未决、未验证和退回项不得标完成；全部目标达成后由统筹者最后签收。
