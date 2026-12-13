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

**Network** and **Settings** are pages of `@satoriapp/config`, not separate plugins. In its `cordis.yml` configuration, `settings: false` hides Settings; `network: false` disables Network and its account management API. Neither page is required for IM.

Desktop installs a Yarn project offline in the user data directory on first launch, then restarts. Normal launches use the project's own entry point and `satoriapp.yml`. Install only trusted packages: backend plugins run in Electron Main. Installing a package and enabling it are separate operations. Adding a group seeds its members once; even an empty group stays empty after a restart.

`yarn build:bundle` produces an independently installable project in `launcher/out/bundle`. Replacing the Launcher does not replace an existing project. With the app closed, pass `--launcher-update=<package> --launcher-version=<version>` to the packaged executable to update a direct dependency, `--launcher-repair` to repair offline, or `--launcher-restore` to restore the previous installation.

**IM** owns conversations and history. It needs **Database** and **SQLite** in **Settings**. Turning either off makes Chat and Contacts unavailable without deleting history. **Chat** and **Person** share `@satoriapp/chat`. Set `chat: false` or `person: false` in that plugin's configuration to hide either page without stopping IM.

For conditionally enabled plugins, **Settings** shows the effective state. Edit the condition in `satoriapp.yml`; the switch cannot overwrite it.

Backend plugins can inject `im` without WebUI or RPC. An account can bind one native `im` user and multiple external logins. Select a Login from `ctx.im.account.logins` or a conversation and call `login.getMessageList(channel.id)` directly. Each Login retains its own history and read positions, even when its platform is unavailable.

When a login is offline or cannot delete messages, **Hide from history** hides a message in this IM instance without removing it from the platform.

**IM Storage** (`@satoriapp/im-storage`) is optional and enabled in new local server groups. It saves `internal:` attachments and avatars in the background, so cached files remain readable even after the source adapter is removed. Configure `maxBytesMiB`, `maxEntryBytesMiB` and `ttlHours` on this plugin. Turning it off leaves the original paths intact and reads directly from the source adapter. Existing expanded groups can add the plugin in **Settings**.

### Connect to another IM over SAP

On a server with `im` and `std:server`, enable the existing `sap` entry in `satoriapp.yml`. Replace the example token on both ends with the same random secret:

```yaml
- id: sap
  name: '@satoriapp/sap-server'
  config:
    token: '<token>'
```

On the client, keep `@cordisjs/http`, disable `@satoriapp/im` in the same scope, and enable the existing `remote` entry:

```yaml
- id: remote
  name: '@satoriapp/adapter-sap'
  config:
    baseUrl: https://im.example.org/sap
    token: '<token>'
```

You can also configure providers under **Settings → Plugins**. This switches the backend `im` binding. Chat and Contacts stay local while the remote IM owns history. For a remote-only client you can disable local storage. Neither SAP plugin is enabled by default. Desktop opens no extra port. For external access, expose only the SAP path through a trusted HTTPS/WSS endpoint; the SAP token does not protect other routes.

### Project and transports

`boilerplate/cordis.yml` loads the configuration plugin. `boilerplate/satoriapp.yml` declares the plugins directly. Desktop uses the local IM, SQLite, Electron and IPC. It opens no HTTP port.

`yarn dev:server` starts the Satori Protocol server at `127.0.0.1:3000`, without HTTP RPC or the browser UI. Development uses `.satori/` unless `SAD_DATA_DIR` is set. Set `HOST` and `PORT` on first launch or edit `listener` afterwards. To opt into browser access, set `ui`'s `config.http` to `true` and restart. Leave `rpc-http` disabled because the UI mounts its own HTTP transport.

The standalone server is intended for local use. Set both `SAD_ACCOUNT_TOKEN` and `SAD_ACCOUNT_ADAPTERS` to opt in to remote account administration by instance ID. For example, `{"adapter-satori":{"name":"@satorijs/adapter-satori","toggle":true}}` allows toggling only that instance. This grant neither exposes the plugin tree nor authenticates all RPCs. Do not expose the server directly to the public internet.

## Contributing

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details on our code of conduct, and the process for submitting pull requests to us.

[![contributors](https://contrib.rocks/image?repo=Lipraty/satori-desktop)](https://github.com/Lipraty/satori-desktop/graphs/contributors)

## License

This project is licensed under the AGPL-3.0 License - see the [LICENSE](LICENSE) file for details.
