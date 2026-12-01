# Testing

Run all tests:

```sh
npm test
```

The runner discovers `*.test.js` files and runs them concurrently in separate Node processes. Only failing tests are printed, followed by a summary. Set `TEST_CONCURRENCY` to change the parallelism (default is the CPU count, capped at 12). Each file must be safe to run alongside others, which means using unique temporary storage roots and `PORT=0` for child servers.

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

Add a new test by creating `tests/name.test.js` and adding a line to `FILES.txt`. The test runner discovers test files automatically.

Run lint and tests together:

```sh
npm run check
```

Prefer direct module tests for pure logic. Use `tests/support/app-harness.js` for app flows, with `createBrowserEnvironment` for fake browser globals and HTTP routes. Use `streamResponse` for generation streams. Use `tests/support/extension-harness.js` to run extension `setup`, and `handle.close()` to clean up registries.

For API tests, use `startServer` from `tests/support/server-process.js` and stop it in a `finally` block inside the test. Do not share a running child server across tests: Node 18 runs `after` hooks only after the event loop drains.

Assert observable behavior: returned values, messages, request bodies, and stored payloads. Always dispose the harness. Never touch real `storage/`, the network, or a browser.

`tests/support/chat-fixture.js` applies index ops to its stored chat and writes the reconstructed array back to `request.json.messages`, so older assertions keep working. When a test needs the raw wire payload, parse `request.body` instead of reading `request.json`, which is not the exact request body when ops are sent.

