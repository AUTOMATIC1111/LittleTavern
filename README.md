<p align="center">
  <img src="public/favicon.svg" alt="Little Tavern" width="256" height="256">
</p>
<h1 align="center">Little Tavern</h1>

Little Tavern is a self-hosted roleplay chat app for talking to LLM characters. It is not a fork of SillyTavern, but it
reads and writes SillyTavern-compatible character cards, chats, lorebooks, presets, and instruct templates, so existing
content can be brought over.

[Screenshots](https://github.com/AUTOMATIC1111/LittleTavern/wiki/Screenshots)

## Quick start

### Windows desktop app

Download the latest `LittleTavern-desktop-win-x64-vNNN.zip` from [releases](https://github.com/AUTOMATIC1111/LittleTavern/releases), extract, run `LittleTavern.exe`.

### Windows server-only

Download the latest `LittleTavern-server-win-x64-vNNN.zip` from [releases](https://github.com/AUTOMATIC1111/LittleTavern/releases), extract, run `LittleTavern.cmd`.

Open <http://127.0.0.1:9123> in your browser.

### Any OS server-only

Requires Node.js. The app is developed and tested on Node.js 24; older versions are likely to work, but no guarantees.

Clone the repo (requires git installed):

```sh
git clone https://github.com/AUTOMATIC1111/LittleTavern.git
cd LittleTavern
```

Install dependencies (if you skip this, images won't resize):

```sh
npm install
```

Run the server:

```sh
npm start
```

Open <http://127.0.0.1:9123> in your browser.

## Supported backends

Backends are configured under Connections. Each backend is a bundled extension enabled by default, and the base URL preset can be changed for local or remote servers.

| Backend       | Type      | Notes                                                                                                                                              |
|---------------|-----------|----------------------------------------------------------------------------------------------------------------------------------------------------|
| Generic       | Chat/Text     | Any OpenAI-compatible `/v1/chat/completions`/`/v1/completions` endpoint.                                                                           |
| Anthropic     | Chat      | Anthropic Messages API and compatible endpoints.                                                                                                   |
| OpenRouter    | Chat      | OpenRouter catalog metadata, provider routing, privacy controls, session stickiness, and signed reasoning replay.                                  |
| OpenCode Go   | Chat      | OpenCode Go model catalog with automatic Anthropic Messages routing for messages models.                                                           |
| llama.cpp     | Chat/Text | llama.cpp server with token counting, server capabilities, template probing, and prompt progress.                                                                  |
| vLLM          | Chat/Text | vLLM OpenAI-compatible server with exact token counting and template probing.                                                                      |
| TabbyAPI      | Chat/Text | TabbyAPI server with vision-aware model listing, TabbyAPI sampling options, prompt progress, logprobs, template probing, and exact token counting. |

## Differences from SillyTavern

Main differences are that Little Tavern:

- is built for active tool use that modern models are so good at
- is natively multi-user
- keeps KV cache healthy (20-turn chat reuses 99.6% of prompt tokens on turns 2 to 20, including 10 turns with native
  tool calls; see [MEASUREMENTS.md](MEASUREMENTS.md))
- places as much functionality into toggleable extensions as possible
- is faster (to load and to work on large chats)
- doesn't ask for confirmation on chat actions; uses undo/redo instead
- provides much easier UI for configuring context

Full comparison in [DIFFERENCES.md](DIFFERENCES.md).

## Measurements
Measurements and methods are in [MEASUREMENTS.md](MEASUREMENTS.md) for:
- KV cache use
- page load times
- token count approximation precision 

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `9123` | Server port |
| `HOST` | `127.0.0.1` | Bind address |
| `TAVERN_STORAGE` | `./storage` | Storage root |
| `TAVERN_CACHE` | `./cache` | Asset and font cache root |
| `TAVERN_EXTENSION_DIRS` | unset | Path-delimiter-separated extra extension roots; the repository `extensions/` root wins duplicate ids |
| `MCP_CONFIG` | `./mcp.json` | Owner-configured MCP servers |
| `TAVERN_NO_ASSET_DOWNLOADS` | unset | Set to `1` to disable downloading extension assets and fonts |
| `TLS_CERT` | unset | PEM certificate or chain path; with `TLS_KEY`, serves HTTPS over HTTP/2 with HTTP/1.1 fallback |
| `TLS_KEY` | unset | PEM private key path; must be set with `TLS_CERT` |
| `SECURE_COOKIES` | unset | Set to `1` when an HTTPS reverse proxy terminates TLS before Node, so session cookies still get the `Secure` attribute |

Per-profile data lives under `storage/users/<handle>/`.
Global files (`users.json`, `auth-secret`, `image-metadata.json`) stay at the storage root.

### Running as HTTPS

Set both `TLS_CERT` and `TLS_KEY` to PEM certificate (or chain) and private key paths, either as environment variables
or in the root `env` file for the server-only package. Paths resolve from the working directory. The Electron desktop
wrapper (Windows desktop app) ignores those vars and always uses HTTP.

How you get a certificate depends on how you access the server:

- Public domain: Get a free certificate from [Let's Encrypt](https://letsencrypt.org/) (e.g., via `certbot`).
- Without a public domain: Create a certificate using `mkcert` or `openssl`. You will also need to either install the
  local CA on connecting devices, or click through a browser warning about self-signed certificates.

Using HTTPS encrypts your passwords, login sessions, and chats while they travel over the network, preventing others on
the same network from reading them. HTTPS also enables HTTP/2, which can speed up loading the app's assets on poor
connections.

If an HTTPS reverse proxy terminates TLS before Little Tavern, set `SECURE_COOKIES=1` so session cookies still get the
`Secure` attribute. Preserve the original `Host` header and use a non-loopback `HOST` for a public hostname, because
the default loopback bind only accepts loopback `Host` headers. The packaged server launcher verifies certificates for
non-loopback hosts, so self-signed certificates only bypass that check on loopback.

### Extension trust

Extensions are trusted code, not sandboxed. Server modules are imported and run in-process with full server privileges,
including startup hooks, and client modules run in the app origin with access to the page and its data. Extensions can
be installed under `extensions/thirdparty/` or any root listed in `TAVERN_EXTENSION_DIRS`, and they can declare remote
assets and fonts that the server downloads at startup unless `TAVERN_NO_ASSET_DOWNLOADS=1` is set. Only install
extensions you trust, the same way you would trust any program running on the machine.

## Other commands

```sh
npm test             # Node test runner, all tests and extension tests
npm run lint         # oxlint
npm run check        # lint and tests
npm run test:coverage
```

### Distributions

The Electron wrapper and Windows distribution tooling live in `packaging/`:

```sh
npm --prefix packaging install
npm --prefix packaging start
```

`npm run dist` reads the version from the first token of the current commit message (for example `v429` or `v429 added a feature`, overridable with `TAVERN_DIST_VERSION`) and builds both Windows x64 packages under `dist/`:

- `LittleTavern-desktop-win-x64-v<version>.zip`: Electron window with saved bounds, session data under `cache/electron`, and reuse of an already-running Little Tavern server from the same checkout.
- `LittleTavern-server-win-x64-v<version>.zip`: server-only package with bundled `node.exe`, `sharp`, and `LittleTavern.cmd`, which starts the server and opens the default browser. Launchers read the optional root `env` file if present, otherwise the shipped `env.default`, and reuse a matching running server on the configured port.

Use `npm run dist:desktop` or `npm run dist:server` to build one target. Publishing a GitHub release builds both archives on a Windows runner and attaches them to the release through `.github/workflows/release.yml`.

## Repository layout

- `server.js` and `lib/`: HTTP server, storage, identity, providers, prompt plumbing, assets, and API routes.
- `public/`: browser app, views, styles, parser, prompt assembly, settings, and shared client modules.
- `extensions/`: bundled extensions, each with a `manifest.json`, client and server modules, and optional tests.
- `extensions/thirdparty/`: place for user-installed third-party extensions.
- `packaging/`: Electron wrapper and Windows desktop and server-only distribution build.
- `tests/`: core and app tests with shared harnesses and fixtures. Extension-specific tests live under `extensions/<id>/tests/`.

Start with `FILES.txt` for a file-by-file map of the root. Construction and UI rules are documented in `STYLE.md`, and testing instructions in `TESTING.md`.

## AI use disclosure

I only used the BESTEST open-weight models to write this. Some code reviews were done by Gemini. Many of visual
assets were contributed by closed models.

## Community

If you want to talk about the project, I can be reached on 4chan forums. I usually post under the handle Anonymous.
I am not currently looking for development help and am not reviewing or accepting PRs.

## License

Little Tavern is licensed under the GNU Affero General Public License v3.0 only. See [LICENSE](LICENSE) for the full
license text and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for bundled third-party components.
