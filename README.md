<div align="center">

[![Satori App for Desktop](.github/sad-logo.png)](https://github.com/Lipraty/satori-desktop)

# Satori App Desktop

A cross-platform chat application based on the [Satori protocol](https://github.com/satorijs/satori).

English | [简体中文](./README_CN.md)

</div>

> [!IMPORTANT]
> This branch is under development. The previous implementation is available on [`review`](https://github.com/Lipraty/satori-desktop/tree/review).

## Development

Use Node.js 24 or later and Yarn 4. Build the following sibling checkouts first. Each listed package needs its `lib/` output:

- `../satori`: Protocol, Element, Core, Satori Adapter and Server from [Lipraty/satori](https://github.com/Lipraty/satori/tree/feat/cordis-v4-rc15).
- `../database`: Core and SQLite from [Lipraty/database](https://github.com/Lipraty/database/tree/feat/node-sqlite-fixes).
- `../muon`: `@cordisjs/muon`, currently built from the `feat/persistent-observer` working copy.

From the root of this repository, run:

```sh
node launcher/build/dependencies.mjs
yarn install
yarn dev
```

The first command uses the repository's Yarn release to pack local dependencies into `.yarn/satori-packages/`. It works without `node_modules`. Git ignores these archives. After rebuilding upstream packages, repeat the packing and installation steps. The lockfile tracks archive contents, so different working copies can produce different lockfiles.

Use `yarn check` for type checking, `yarn build:web` to build the browser UI and desktop preload script, and `yarn package` to package the desktop app for the current platform.

### Project and transports

`boilerplate/cordis.yml` loads `@satoriapp/config`. `boilerplate/satoriapp.yml` declares the plugins. In development, desktop and Node share workspace code but use separate project directories.

- `yarn dev` starts Cordis in Electron Main. Desktop uses the local IM, SQLite, Electron and IPC by default. It opens no HTTP port.
- `yarn dev:server` starts Node and serves the WebUI, `rpc-http` and the standard Satori Protocol (SP) at `127.0.0.1:3000` by default. The project directory defaults to `.satori/`; override it with `SAD_DATA_DIR`. Set `HOST` and `PORT` on first launch or edit `listener` afterwards. Enabling or disabling the WebUI does not change the RPC transport.

The template disables `sap` and `client` by default. To expose the current IM over SAP, configure a secret `token` and enable `sap` on the Node server. Its `path` defaults to `/sap`, separate from SP. On the receiving side, configure `client` with the same `token` and a `baseUrl` including the prefix (e.g. `http://127.0.0.1:3000/sap`, without `/v1`). Use HTTPS/WSS outside loopback. The token grants access to the entire IM in that scope, including sending and deleting messages.

`client` provides `im` instead of the local `im` plugin. Disable the local provider before enabling `client` in the same scope. The client needs only `@cordisjs/http`; Bot connections, history and read positions stay on the server. Load optional `storage` after `client` to cache remote media locally.

The Node server is intended for local use. Set both `SAD_ACCOUNT_TOKEN` and `SAD_ACCOUNT_ADAPTERS` to opt in to remote account administration by instance ID. For example, `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` allows toggling only that instance. This grant neither exposes the plugin tree nor authenticates all RPCs. Do not expose the server directly to the public internet.

### Accounts, chat and storage

Use **Network** to configure and enable the Satori or Crossgram QQNT adapter. When creating a development project, set `SAD_SP_URL` and optionally `SAD_SP_TOKEN` to configure Satori, or `QQNT_BRIDGE_URL` and optionally `QQNT_BRIDGE_TOKEN` and `QQNT_BRIDGE_WS_URL` to configure QQNT.

**Network** and **Settings** are pages of `@satoriapp/config`. In its `cordis.yml` configuration, `settings: false` hides Settings; `network: false` disables Network and its account management API. For conditionally enabled plugins, **Settings** shows the effective state. Edit the condition in `satoriapp.yml`.

**IM** owns conversations and history and uses Database and SQLite by default. `@satoriapp/chat` provides the **Message** and **Person** pages. Backend plugins can inject `im` without the WebUI or RPC. Use `ctx.im.login(platform, selfId).getMessageList(channel.id)` to read history and `ctx.on('im/event', handler)` to receive SAP events. Each Login has its own history and read position.

**Storage** (`@satoriapp/storage`) is optional and enabled in the project template. It caches `internal:` media on the first complete download, not when a message arrives. Cached files do not expire. Use **Settings → Storage & Data → Clear media cache** to remove them. Disabling Storage bypasses the cache without changing messages. In existing projects, replace `@satoriapp/im-storage` with `@satoriapp/storage` in the dependencies and plugin list.

### Desktop distribution

`yarn build:bundle` writes the offline project template, lockfile and cache to `launcher/out/bundle`. `yarn package` places `project-bundle/` and a standalone `yarn.cjs` under the app's `Resources/`, outside `app.asar`.

On first launch, the Launcher uses Electron's Node runtime and `yarn.cjs` to install offline in a temporary directory. It publishes the result to the empty project directory and restarts only after installation succeeds. Existing projects start from their own `cordis.yml`. Updating the Launcher does not reinstall dependencies or overwrite project configuration. Install only trusted packages: backend plugins run in Electron Main. Installing a dependency and enabling a plugin are separate operations.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details on our code of conduct, and the process for submitting pull requests to us.

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

This project is licensed under the AGPL-3.0 License - see the [LICENSE](LICENSE) file for details.
