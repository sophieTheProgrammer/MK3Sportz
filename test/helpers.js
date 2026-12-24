"use strict";
// Shared bits for the tests: settings, starting the site on a free port, and sending requests.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createApp, loadConfig, openStores } = require("../server/app");

/** Settings as .env would give them (a fixed session secret keeps the startup quiet). */
const testConfig = (env = {}) => loadConfig({ SESSION_SECRET: "t".repeat(64), ...env });

/** A new empty folder for local data files. */
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "mk3-test-"));

/** Start the whole site on a free port. Returns { base, stores, close }. */
async function startSite(env, { s3Client } = {}) {
  const config = testConfig(env);
  const stores = await openStores(config, { s3Client });
  const server = await new Promise((resolve) => {
    const s = createApp({ config, stores }).listen(0, "127.0.0.1", () => resolve(s));
  });
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    stores,
    close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
  };
}

async function request(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const postJSON = (url, body) => request("POST", url, body);

/** A visitor's first message to the club owner. */
const message = (subject) => ({
  name: "Test Parent", email: "parent@example.com", role: "parent", to: "owner", subject, body: "Hello from the tests.",
});

module.exports = { testConfig, tempDir, startSite, request, postJSON, message };
