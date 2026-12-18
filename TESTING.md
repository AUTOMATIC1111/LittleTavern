# Testing

Run all tests:

```sh
npm test
```

The runner discovers `*.test.js` files anywhere in the repository and runs them concurrently in separate Node processes. Only failing tests are printed, followed by a summary. Set `TEST_CONCURRENCY` to change the parallelism (default is the CPU count, capped at 12). Pass path fragments to run only matching files, for example `npm test -- extensions/notes`. Each file must be safe to run alongside others, which means using unique temporary storage roots and `PORT=0` for child servers.

Coverage report:

```sh
npm run test:coverage
```

Open `coverage/index.html` for the HTML report. Coverage is informational only.

Lint:

```sh
npm run lint
```

## Writing tests

Use Node's built-in runner with `node:test` and `node:assert/strict`. Always run through `npm test` because it loads `tests/support/vue-loader.mjs`, which resolves `vue` to the vendored build.

Add a new test by creating `tests/name.test.js` (or `extensions/<id>/tests/name.test.js` when the test only exercises one extension) and adding a line to the FILES.txt of that directory. The test runner discovers test files automatically.

Tests for a single extension live in `extensions/<id>/tests/` and import shared helpers from `../../../tests/support/`. Tests that drive the whole app, or several extensions together, stay in `tests/`. Shared helpers, fixtures, and the runner stay in `tests/support/`.

Run lint and tests together:

```sh
npm run check
```

Prefer direct module tests for pure logic. Use `tests/support/app-harness.js` for app flows, with `createBrowserEnvironment` for fake browser globals and HTTP routes. Use `streamResponse` for generation streams. Use `tests/support/extension-harness.js` to run extension `setup`, and `handle.close()` to clean up registries.

For API tests, use `createServerPool` from `tests/support/server-process.js` so all tests in a file share one server, and close the pool in an `after` hook. Shared-server tests must stay independent: use unique profile names and relative user counts instead of assuming empty storage. Tests that need fresh storage or startup behavior should call `startServer` or `spawnServerProcess` directly, or pass `{ fresh: true }` to the pool. Set `TEST_FRESH_SERVER=1` to spawn a separate server for every pooled test when debugging isolation issues.

Assert observable behavior: returned values, messages, request bodies, and stored payloads. Always dispose the harness. Never touch real `storage/`, the network, or a browser.

`tests/support/chat-fixture.js` applies index ops to its stored chat and writes the reconstructed array back to `request.json.messages`, so older assertions keep working. When a test needs the raw wire payload, parse `request.body` instead of reading `request.json`, which is not the exact request body when ops are sent.

