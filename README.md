<p align="center">
  <img src="public/favicon.svg" alt="Little Tavern" width="256" height="256">
</p>
<h1 align="center">Little Tavern</h1>

Little Tavern is a self-hosted roleplay chat app for talking to LLM characters. It is not a fork of SillyTavern, but it
reads and writes SillyTavern-compatible character cards, chats, lorebooks, presets, and instruct templates, so existing
content can be brought over.

## Quick start

Download an archive with `.exe` from releases, extract, and just use that.

### Running with your own `node`

Under the hood LT is a single Node HTTP server plus a browser client written in plain ES modules and vendored Vue 3.
There is no build step, no bundler, and no browser runtime dependencies.

Requires Node.js 18.17 or newer. `sharp` is an optional dependency used to downscale avatars.

```sh
git clone https://github.com/AUTOMATIC1111/LittleTavern.git
cd LittleTavern
npm install
npm start
```

Open <http://127.0.0.1:9123>.

## Differences from SillyTavern

Main differences are that LT:

- is built for active tool use that modern models are so good at
- is natively multi-user
- keeps KV cache healthy
- places as much functionality into toggleable extensions as possible
- is faster (to load and to work on large chats)
- doesn't ask for confirmation on chat actions; uses undo/redo instead
- provides much easier UI for configuring context

Full comparison in [DIFFERENCES.md](DIFFERENCES.md).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `9123` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address |
| `TAVERN_STORAGE` | `./storage` | Storage root |
| `TAVERN_CACHE` | `./cache` | Asset and font cache root |
| `TAVERN_EXTENSION_DIRS` | unset | Path-delimiter-separated extra extension roots; the repository `extensions/` root wins duplicate ids |
| `MCP_CONFIG` | `./mcp.json` | Owner-configured MCP servers |
| `TAVERN_NO_ASSET_DOWNLOADS` | unset | Set to `1` to disable downloading extension assets and fonts |

Per-profile data lives under `storage/users/<handle>/`. Global files (`users.json`, `auth-secret`, `image-metadata.json`) stay at the storage root.

## Other commands

```sh
npm test             # Node test runner, all tests and extension tests
npm run lint         # oxlint
npm run check        # lint and tests
npm run test:coverage
```

### Desktop app

An Electron wrapper lives in `desktop/`:

```sh
npm --prefix desktop install
npm --prefix desktop start
```

It keeps its session data under `cache/electron`, remembers window bounds, and reuses an already-running Little Tavern server from the same checkout when it finds one. `npm run dist` builds a Windows x64 distribution zip.

## Repository layout

- `server.js` and `lib/`: HTTP server, storage, identity, providers, prompt plumbing, assets, and API routes.
- `public/`: browser app, views, styles, parser, prompt assembly, settings, and shared client modules.
- `extensions/`: bundled extensions, each with a `manifest.json`, client and server modules, and optional tests.
- `extensions/thirdparty/`: place for user-installed third-party extensions.
- `desktop/`: Electron wrapper and Windows distribution build.
- `tests/`: core and app tests with shared harnesses and fixtures. Extension-specific tests live under `extensions/<id>/tests/`.

Start with `FILES.txt` for a file-by-file map of the root. Construction and UI rules are documented in `STYLE.md`, and testing instructions in `TESTING.md`.

## AI use disclosure

I only used the BESTEST open-weight models to write this. Some code reviews were done by Gemini. Many of visual
assets were contributed by closed models.
