# Testing

Run all tests:

```sh
npm test
```

Coverage report:

```sh
npm run test:coverage
```

Open `coverage/index.html` for the HTML report. Coverage is informational only.

## Writing tests

Use Node's built-in runner with `node:test` and `node:assert/strict`. Always run through `npm test` because it loads `tests/support/vue-loader.mjs`, which resolves `vue` to the vendored build.

Add a new test by creating `tests/name.test.js`, adding it to the `test` script in `package.json`, and adding a line to `FILES.txt`.

Prefer direct module tests for pure logic. Use `tests/support/app-harness.js` for app flows, with `createBrowserEnvironment` for fake browser globals and HTTP routes. Use `streamResponse` for generation streams. Use `tests/support/extension-harness.js` to run extension `setup`, and `handle.close()` to clean up registries.

Assert observable behavior: returned values, messages, request bodies, and stored payloads. Always dispose the harness. Never touch real `storage/`, the network, or a browser.
