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

桌面版首次启动时在用户数据目录离线安装 Yarn 项目并重启。之后直接使用项目自己的入口和 `satori.yml`。只安装可信插件：后端代码运行在 Electron 主进程中。安装依赖和启用插件是两个步骤。新增插件组时会一次性写入默认成员，之后即使清空组也不会自动补回。

用 `yarn build:bundle` 生成可独立安装的 `launcher/out/bundle`。发行版更换 Launcher 不覆盖已有项目。退出应用后，可向可执行文件传入 `--launcher-update=<包名> --launcher-version=<版本>` 更新项目的直接依赖，或用 `--launcher-repair` 离线修复、`--launcher-restore` 恢复上一份安装。

先在一个终端运行 `yarn dev:sp` 启动本地 Koishi 回声 bot，再在另一个终端运行：

```sh
SAD_SP_URL=http://127.0.0.1:5140/satori SAD_SP_TOKEN=sad-local-test yarn dev
```

在 **Chat** 中点击 **New chat**，输入 `peer`，发送消息即可看到回复。IM 使用本地 SQLite 保存历史，测试 bot 则只在内存中保留历史。`yarn test:sp` 验证测试 bot 的 HTTP 和 WebSocket 接口。

**IM** 管理会话和历史，需要在 **Settings** 中同时启用 **Database** 和 **SQLite**。停用任一插件时，聊天和联系人暂不可用，但历史不会删除。只关闭页面不会停止 IM。

后端插件可以直接注入 `im`，无需安装 WebUI 或 RPC。用 `ctx.im.as(login)` 选择身份，频道 ID 使用平台原值。同一平台、同一登录用户更换 Adapter 后保留历史；两个 Login 在同一频道分别维护历史和阅读位置。

当登录离线或平台不支持删除时，**Hide from history** 只在当前 IM 的历史中隐藏消息，不会在平台上撤回。

### 通过 SAP 连接另一台 IM

在已有 `im` 和 `std:server` 的服务端项目中，向 `satori.yml` 添加以下声明。将示例令牌替换为两端共用的随机密钥：

```yaml
- id: sap
  name: '@satoriapp/sap-server'
  config:
    token: '<token>'
```

在客户端项目中保留 `@cordisjs/http`，停用同作用域的原生 `@satoriapp/im`，改用：

```yaml
- id: remote
  name: '@satoriapp/adapter-sap'
  config:
    baseUrl: https://im.example.org/sap
    token: '<token>'
```

也可以在 **Settings → Plugins** 中配置提供者。切换的是后端 `im` 服务，Chat 和 Person 仍由本机提供，消息历史由远端维护。只使用远程 IM 时可停用整个 `local` 组。两种 SAP 插件默认不启用；桌面版不会额外监听端口。对外部署时只向受信任的 HTTPS/WSS 入口转发 SAP 路径，令牌不保护其他路径。

### 独立 Web 界面

运行 `yarn dev:server`，打开 `http://127.0.0.1:3000`。开发项目使用根目录的 `.satori/`，可通过 `SAD_DATA_DIR` 指定其他目录。首次创建时可设置 `HOST` 和 `PORT`。以后在项目的 `satori.yml` 中修改监听地址。将 `client:ui` 的 `config.dev` 设为 `true` 可在工作区监听插件声明的开发入口。

Node 和桌面版都加载 `boilerplate/index.js`。无头部署只保留所需声明，例如 `@cordisjs/http`、`@satoriapp/group-server` 和平台适配器；对外提供 SAP 时再加 `@cordisjs/server` 和 `@satoriapp/sap-server`。不必加载 `client`、`web` 或 `desktop` 组。

独立服务默认仅供本机使用。可同时设置 `SAD_ACCOUNT_TOKEN` 和 `SAD_ACCOUNT_ADAPTERS`，按配置实例 ID 显式授权远程账号管理，例如 `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` 只允许切换该实例。此授权不包含插件树管理，也不保护所有 RPC；请勿将服务直接暴露在公网。

`yarn test` 构建 Web 界面并运行单元、契约和集成测试。`yarn test:e2e` 需要能运行 Electron 的图形环境，使用隔离的 Chromium 窗口和本地 Koishi 回声服务验证新建私聊、收发消息和离线重启后的历史。

## 贡献

欢迎为该项目做出贡献，阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 了解流程。

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

使用 AGPL-3.0 许可证授权， 详情参阅 [LICENSE](LICENSE) 文件。
