<div align="center">

[![Satori App for Desktop](.github/sad-logo.png)](https://github.com/Lipraty/satori-desktop)

# Satori App Desktop

The universal and cross-platform chat application based on the Satori protocol.

English | [简体中文](./README_CN.md)

</div>

> [!IMPORTANT]
> This branch contains the new desktop shell, not a complete chat client. The previous implementation is available on [`review`](https://github.com/Lipraty/satori-desktop/tree/review).

## Development

The backend uses built checkouts of [Lipraty/satori](https://github.com/Lipraty/satori/tree/feat/cordis-v4-rc15) at `../satori` and [Lipraty/database](https://github.com/Lipraty/database/tree/feat/node-sqlite-fixes) at `../database`. Build both checkouts before installing this workspace.

With Node.js 24 or later and Yarn 4:

```sh
yarn install
yarn dev
```

Use `yarn check` for type checking and `yarn package` to package the app for your current platform.

Use **Network** to configure and enable the Satori or Crossgram QQNT adapter. On first run in development, `SAD_SP_URL` and optional `SAD_SP_TOKEN` seed the Satori adapter, and `QQNT_BRIDGE_URL` and optional `QQNT_BRIDGE_TOKEN` seed the QQNT adapter.

Desktop installs a Yarn project offline in the user data directory on first launch, then restarts. Normal launches use the project's own entry point and `satori.yml`. Install only trusted packages: backend plugins run in Electron Main. Installing a package and enabling it are separate operations. Adding a group seeds its members once; even an empty group stays empty after a restart.

`yarn build:bundle` produces an independently installable project in `launcher/out/bundle`. Replacing the Launcher does not replace an existing project. With the app closed, pass `--launcher-update=<package> --launcher-version=<version>` to the packaged executable to update a direct dependency, `--launcher-repair` to repair offline, or `--launcher-restore` to restore the previous installation.

Run `yarn dev:sp` in one terminal to start the local Koishi echo bot. In another:

```sh
SAD_SP_URL=http://127.0.0.1:5140/satori SAD_SP_TOKEN=sad-local-test yarn dev
```

In **Chat**, choose **New chat**, enter `peer`, and send a message to see the reply. IM keeps a local SQLite history; the fixture itself keeps its history in memory. `yarn test:sp` exercises the fixture’s HTTP and WebSocket interfaces.

**IM** owns conversations and history. It needs **Database** and **SQLite** in **Settings**. Turning either off makes Chat and Contacts unavailable without deleting history. Turning off the pages alone does not stop IM.

Backend plugins can inject `im` without installing WebUI or RPC. Select a Login with `ctx.im.as(login)` and use the original platform channel ID. Changing adapters for the same platform and login user preserves the history; two logins in the same channel have separate histories and read positions.

When a login is offline or cannot delete messages, **Hide from history** hides a message in this IM instance without removing it from the platform.

### Connect to another IM over SAP

On a server with `im` and `std:server`, add the following to `satori.yml`. Replace the example token on both ends with the same random secret:

```yaml
- id: sap
  name: '@satoriapp/sap-server'
  config:
    token: '<token>'
```

On the client, keep `@cordisjs/http`, disable `@satoriapp/im` in the same scope, and add:

```yaml
- id: remote
  name: '@satoriapp/adapter-sap'
  config:
    baseUrl: https://im.example.org/sap
    token: '<token>'
```

You can also configure providers under **Settings → Plugins**. This switches the backend `im` binding. Chat and Contacts stay local while the remote IM owns history. For a remote-only client you can disable the whole `local` group. Neither SAP plugin is enabled by default. Desktop opens no extra port. For external access, expose only the SAP path through a trusted HTTPS/WSS endpoint; the SAP token does not protect other routes.

### Standalone web UI

Run `yarn dev:server` and open `http://127.0.0.1:3000`. Development uses `.satori/` in the repository root unless `SAD_DATA_DIR` is set. Set `HOST` and `PORT` on first launch or edit the listener in the project's `satori.yml` afterwards. Set `config.dev` on `client:ui` to `true` to watch declared development entries in the workspace.

Node and Desktop both load `boilerplate/index.js`. For headless use keep just the declarations you need, e.g. `@cordisjs/http`, `@satoriapp/group-server`, and the platform adapter. Add `@cordisjs/server` and `@satoriapp/sap-server` to serve SAP. The `client`, `web`, and `desktop` groups are not required.

The standalone server is intended for local use. Set both `SAD_ACCOUNT_TOKEN` and `SAD_ACCOUNT_ADAPTERS` to opt in to remote account administration by instance ID. For example, `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` allows toggling only that instance. This grant neither exposes the plugin tree nor authenticates all RPCs. Do not expose the server directly to the public internet.

`yarn test` builds the WebUI and runs unit, contract and integration tests. `yarn test:e2e` requires a graphical environment for Electron. It opens the production WebUI in an isolated Chromium window, starts a chat with the local Koishi echo service, and checks the conversation after an offline restart.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details on our code of conduct, and the process for submitting pull requests to us.

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

This project is licensed under the AGPL-3.0 License - see the [LICENSE](LICENSE) file for details.
