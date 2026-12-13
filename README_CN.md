<div align="center">

[![Satori App for Desktop](.github/sad-logo.png)](https://github.com/Lipraty/satori-desktop)

# Satori App Desktop

基于 [Satori](https://github.com/satorijs/satori) 协议的跨平台聊天应用。

[English](./README.md) | 简体中文

</div>

> [!IMPORTANT]
> 本分支已具备新的桌面壳，尚不是完整的聊天客户端。旧实现保留在 [`review`](https://github.com/Lipraty/satori-desktop/tree/review)。

## 开发

后端依赖位于 `../satori` 的 [Lipraty/satori](https://github.com/Lipraty/satori/tree/feat/cordis-v4-rc15) 和位于 `../database` 的 [Lipraty/database](https://github.com/Lipraty/database/tree/feat/node-sqlite-fixes) 的构建产物。请先构建这两个检出目录，再安装此工作区。

使用 Node.js 24 或更新版本和 Yarn 4：

```sh
yarn install
yarn dev
```

`yarn check` 检查类型，`yarn package` 打包当前平台的应用。

在 **Network** 配置并启用 Satori 或 Crossgram QQNT 适配器。开发项目首次运行时，可通过 `SAD_SP_URL` 和可选的 `SAD_SP_TOKEN` 初始化 Satori 适配器，或通过 `QQNT_BRIDGE_URL` 和可选的 `QQNT_BRIDGE_TOKEN` 初始化 QQNT 适配器。

**Network** 和 **Settings** 都由 `@satoriapp/config` 提供，不需要单独安装。在 `cordis.yml` 中该插件的 `config` 下设置 `settings: false` 可隐藏设置页，`network: false` 可停用网络页及其账号管理接口。IM 不依赖这两个页面。

桌面版首次启动时在用户数据目录离线安装 Yarn 项目并重启。之后直接使用项目自己的入口和 `satoriapp.yml`。只安装可信插件：后端代码运行在 Electron 主进程中。安装依赖和启用插件是两个步骤。新增插件组时会一次性写入默认成员，之后即使清空组也不会自动补回。

用 `yarn build:bundle` 生成可独立安装的 `launcher/out/bundle`。发行版更换 Launcher 不覆盖已有项目。退出应用后，可向可执行文件传入 `--launcher-update=<包名> --launcher-version=<版本>` 更新项目的直接依赖，或用 `--launcher-repair` 离线修复、`--launcher-restore` 恢复上一份安装。

**IM** 管理会话和历史，需要在 **Settings** 中同时启用 **Database** 和 **SQLite**。停用任一插件时，聊天和联系人暂不可用，但历史不会删除。**Chat** 和 **Person** 共用 `@satoriapp/chat`，在该插件的配置中用 `chat: false` 或 `person: false` 分别关闭页面，不会停止 IM。

由条件表达式控制的插件在 **Settings** 中显示当前启用状态。要修改条件，请直接编辑 `satoriapp.yml`，界面开关不会覆盖表达式。

后端插件可以直接注入 `im`，无需安装 WebUI 或 RPC。一个 Account 最多绑定一个原生 `im` 用户，可以绑定多个外部平台的 Login。从 `ctx.im.account.logins` 或会话中选中 Login 后，直接调用 `login.getMessageList(channel.id)`。各 Login 的历史和阅读位置相互独立，不依赖外部平台在线。

当登录离线或平台不支持删除时，**Hide from history** 只在当前 IM 的历史中隐藏消息，不会在平台上撤回。

**IM Storage**（`@satoriapp/im-storage`）是可选插件，新建的本地服务组默认启用。它在后台转存 `internal:` 附件和头像，来源适配器移除后仍能读取已缓存的文件。缓存容量 `maxBytesMiB`、单文件上限 `maxEntryBytesMiB` 和有效期 `ttlHours` 在该插件中配置。停用后直接从来源适配器读取，不改写原始路径。已展开的服务组可在 **Settings** 中添加此插件。

### 通过 SAP 连接另一台 IM

在已有 `im` 和 `std:server` 的服务端项目中，启用 `satoriapp.yml` 中的 `sap` 条目。将示例令牌替换为两端共用的随机密钥：

```yaml
- id: sap
  name: '@satoriapp/sap-server'
  config:
    token: '<token>'
```

在客户端项目中保留 `@cordisjs/http`，停用同作用域的原生 `@satoriapp/im`，启用已有的 `remote` 条目：

```yaml
- id: remote
  name: '@satoriapp/adapter-sap'
  config:
    baseUrl: https://im.example.org/sap
    token: '<token>'
```

也可以在 **Settings → Plugins** 中配置提供者。切换的是后端 `im` 服务，Chat 和 Person 仍由本机提供，消息历史由远端维护。只使用远程 IM 时可停用本地存储。两种 SAP 插件默认不启用；桌面版不会额外监听端口。对外部署时只向受信任的 HTTPS/WSS 入口转发 SAP 路径，令牌不保护其他路径。

### 项目配置与传输

`boilerplate/cordis.yml` 加载配置插件，`boilerplate/satoriapp.yml` 直接声明各个插件。桌面默认启用本地 IM、SQLite、Electron 和 IPC，不监听 HTTP 端口。

`yarn dev:server` 默认在 `127.0.0.1:3000` 提供 Satori Protocol 服务，不提供 HTTP RPC 和浏览器界面。开发项目使用根目录的 `.satori/`，可通过 `SAD_DATA_DIR` 指定其他目录。首次创建时可设置 `HOST` 和 `PORT`，之后修改 `listener`。需要浏览器访问时，将 `ui` 的 `config.http` 改为 `true` 并重启。UI 会自行挂载 HTTP 传输，无需重复启用 `rpc-http`。

独立服务默认仅供本机使用。可同时设置 `SAD_ACCOUNT_TOKEN` 和 `SAD_ACCOUNT_ADAPTERS`，按配置实例 ID 显式授权远程账号管理，例如 `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` 只允许切换该实例。此授权不包含插件树管理，也不保护所有 RPC；请勿将服务直接暴露在公网。

## 贡献

欢迎为该项目做出贡献，阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 了解流程。

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

使用 AGPL-3.0 许可证授权， 详情参阅 [LICENSE](LICENSE) 文件。
