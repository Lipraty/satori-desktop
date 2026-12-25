<div align="center">

[![Satori App for Desktop](.github/sad-logo.png)](https://github.com/Lipraty/satori-desktop)

# Satori App Desktop

基于 [Satori](https://github.com/satorijs/satori) 协议的跨平台聊天应用。

[English](./README.md) | 简体中文

</div>

> [!IMPORTANT]
> 本分支仍在开发。旧实现保留在 [`review`](https://github.com/Lipraty/satori-desktop/tree/review)。

## 开发

使用 Node.js 24 或更新版本和 Yarn 4。先在以下同级目录构建依赖，确保对应包已有 `lib/` 产物：

- `../satori`：[Lipraty/satori](https://github.com/Lipraty/satori/tree/feat/cordis-v4-rc15) 的 Protocol、Element、Core、Satori Adapter 和 Server。
- `../database`：[Lipraty/database](https://github.com/Lipraty/database/tree/feat/node-sqlite-fixes) 的 Core 和 SQLite。
- `../muon`：`@cordisjs/muon`，当前使用 `feat/persistent-observer` 工作副本。

在本仓库根目录执行：

```sh
node launcher/build/dependencies.mjs
yarn install
yarn dev
```

第一步使用仓库自带的 Yarn 生成 `.yarn/satori-packages/` 下的本地依赖包，首次安装前不需要 `node_modules`。这些包不纳入 Git。上游构建产物变化后，重新打包并运行 `yarn install`。锁文件记录的是实际打包内容，不同工作副本可能生成不同的锁文件。

`yarn check` 检查类型，`yarn build:web` 构建浏览器界面和桌面预加载脚本，`yarn package` 打包当前平台的桌面应用。

### 项目配置与传输

`boilerplate/cordis.yml` 加载 `@satoriapp/config`，`boilerplate/satoriapp.yml` 声明插件。开发模式共用工作区代码，桌面和 Node 各自使用独立的项目目录。

- `yarn dev` 在 Electron Main 中启动 Cordis。桌面默认启用本地 IM、SQLite、Electron 和 IPC，不监听 HTTP 端口。
- `yarn dev:server` 在 Node 中启动，默认于 `127.0.0.1:3000` 提供 WebUI、`rpc-http` 和标准 Satori Protocol（SP）服务。项目目录默认为 `.satori/`，可用 `SAD_DATA_DIR` 指定。首次创建时可设置 `HOST` 和 `PORT`，之后修改 `listener`。启停 WebUI 不会改变 RPC 传输。

模板中的 `sap` 和 `client` 默认关闭。在 Node 服务端为 `sap` 配置私密的 `token` 并启用，即可通过 SAP 提供当前作用域的 IM。`path` 默认为 `/sap`，与 SP 入口独立。接入端为 `client` 配置相同的 `token` 和包含前缀的 `baseUrl`（如 `http://127.0.0.1:3000/sap`，不含 `/v1`）。非回环连接使用 HTTPS/WSS。令牌授权该作用域的全部 IM 操作，包括发送和删除消息。

`client` 与本地 `im` 插件都提供 `im` 服务。同一作用域内先停用本地提供者，再启用 `client`。客户端只需加载 `@cordisjs/http`，Bot 连接、历史和阅读位置仍由服务端维护。如需在本地缓存远端媒体，在 `client` 之后加载 `storage`。

Node 服务默认仅供本机使用。可同时设置 `SAD_ACCOUNT_TOKEN` 和 `SAD_ACCOUNT_ADAPTERS`，按配置实例 ID 显式授权远程账号管理，例如 `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` 只允许切换该实例。此授权不包含插件树管理，也不保护所有 RPC；请勿将服务直接暴露在公网。

### 账号、聊天与存储

在 **Network** 配置并启用 Satori 或 Crossgram QQNT 适配器。首次创建开发项目时，可通过 `SAD_SP_URL` 和可选的 `SAD_SP_TOKEN` 初始化 Satori，或通过 `QQNT_BRIDGE_URL` 和可选的 `QQNT_BRIDGE_TOKEN`、`QQNT_BRIDGE_WS_URL` 初始化 QQNT。

**Network** 和 **Settings** 都由 `@satoriapp/config` 提供。在 `cordis.yml` 中该插件的 `config` 下设置 `settings: false` 可隐藏设置页，`network: false` 可停用网络页及其账号管理接口。由条件表达式控制的插件在 **Settings** 中显示当前启用状态；请直接在 `satoriapp.yml` 中修改条件。

**IM** 管理会话与历史，默认使用 Database 和 SQLite。`@satoriapp/chat` 提供 **Message** 和 **Person** 页面。后端插件可直接注入 `im`，无需 WebUI 或 RPC。通过 `ctx.im.login(platform, selfId).getMessageList(channel.id)` 读取历史，通过 `ctx.on('im/event', handler)` 接收 SAP 事件。各 Login 的消息历史和阅读位置相互独立。

**Storage**（`@satoriapp/storage`）是可选插件，模板默认启用。`internal:` 媒体首次完整下载后才会缓存，收到消息时不会主动下载。缓存不自动过期，可在 **Settings → Storage & Data → Clear media cache** 中清理。停用 Storage 后直接从来源读取，不改写消息。已有项目请将依赖和插件清单中的 `@satoriapp/im-storage` 替换为 `@satoriapp/storage`。

### 桌面发行

`yarn build:bundle` 将离线项目模板、锁文件和缓存写入 `launcher/out/bundle`。`yarn package` 将 `project-bundle/` 和独立的 `yarn.cjs` 放在应用的 `Resources/` 下，二者都在 `app.asar` 外。

首次启动时，Launcher 使用 Electron 自带的 Node 运行时和 `yarn.cjs` 离线安装到临时目录，成功后发布到空的项目目录并重启。已有项目直接从自己的 `cordis.yml` 启动，不会随 Launcher 更新而重新安装或覆盖配置。只安装可信插件：后端代码在 Electron Main 中运行，安装依赖和启用插件是两个独立步骤。

## 贡献

欢迎为该项目做出贡献，阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 了解流程。

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

使用 AGPL-3.0 许可证授权，详情参阅 [LICENSE](LICENSE) 文件。
