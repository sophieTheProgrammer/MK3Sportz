"use strict";
// How the club data store behaves, whichever place it saves to.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { openStore, StoreError } = require("../server/store");
const { fileBackend } = require("../server/backends");
const { tempDir } = require("./helpers");

const options = { seed: () => ({ version: 1, items: [] }), version: 1 };
const saved = (items) => JSON.stringify({ version: 1, items }, null, 2);

/** A backend kept in memory. Set `gate` to a promise to hold the next save open until it settles. */
function memoryBackend(text, { replaceUnreadable = false } = {}) {
  const b = {
    name: "memory",
    replaceUnreadable,
    text,
    saves: 0,
    gate: null,
    failNext: null, // an error for the next save to throw
    async load() { return b.text; },
    async save(t) {
      if (b.gate) await b.gate;
      if (b.failNext) { const err = b.failNext; b.failNext = null; throw err; }
      b.text = t;
      b.saves += 1;
    },
  };
  return b;
}

const deferred = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; };
const push = (store, item) => store.transact(() => store.update((d) => d.items.push(item)));

test("new data starts from the sample data and is saved straight away", async () => {
  const backend = memoryBackend(null);
  const store = await openStore(backend, options);
  assert.deepEqual(store.data.items, []);
  assert.equal(backend.saves, 1);
});

test("a change becomes visible only once it is saved", async () => {
  const backend = memoryBackend(saved([]));
  const store = await openStore(backend, options);
  const gate = deferred();
  backend.gate = gate.promise;
  const change = push(store, "a");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(store.data.items, [], "others don't see a change while it's being saved");
  gate.release();
  await change;
  assert.deepEqual(store.data.items, ["a"]);
  assert.deepEqual(JSON.parse(backend.text).items, ["a"]);
});

test("a failed save changes nothing and later changes still work", async (t) => {
  t.mock.method(console, "error", () => {});
  const backend = memoryBackend(saved([]));
  const store = await openStore(backend, options);
  backend.failNext = new Error("disk full");
  await assert.rejects(push(store, "lost"), (err) => err instanceof StoreError && err.status === 503);
  assert.deepEqual(store.data.items, []);
  await push(store, "kept");
  assert.deepEqual(store.data.items, ["kept"]);
});

test("an error inside a change changes nothing", async () => {
  const backend = memoryBackend(saved([]));
  const store = await openStore(backend, options);
  await assert.rejects(store.transact(() => {
    store.update((d) => d.items.push("half"));
    throw new Error("invalid input");
  }), /invalid input/);
  assert.deepEqual(store.data.items, []);
  assert.equal(backend.saves, 0);
});

test("changes run one at a time, each seeing the one before", async () => {
  const backend = memoryBackend(saved([]));
  const store = await openStore(backend, options);
  const gate = deferred();
  backend.gate = gate.promise;
  const next = () => store.transact(() => store.update((d) => d.items.push(d.items.length + 1)));
  const changes = [next(), next(), next()];
  gate.release();
  await Promise.all(changes);
  assert.deepEqual(store.data.items, [1, 2, 3]);
  assert.equal(backend.saves, 3);
});

test("data can only be edited inside a change", async () => {
  const store = await openStore(memoryBackend(saved([])), options);
  assert.throws(() => store.update((d) => d.items.push("x")), /only works inside store.transact/);
  assert.throws(() => store.reset(), /only works inside store.transact/);
});

test("reset inside a change goes back to the sample data", async () => {
  const backend = memoryBackend(saved(["a", "b"]));
  const store = await openStore(backend, options);
  await store.transact(() => store.reset());
  assert.deepEqual(store.data.items, []);
  assert.deepEqual(JSON.parse(backend.text).items, []);
});

test("a save that clashes with a newer version loads that version and asks to try again", async (t) => {
  t.mock.method(console, "warn", () => {});
  const backend = memoryBackend(saved([]));
  const store = await openStore(backend, options);
  backend.text = saved(["from elsewhere"]); // someone else saved in the meantime
  backend.failNext = Object.assign(new Error("PreconditionFailed"), { conflict: true });
  await assert.rejects(push(store, "mine"), (err) => err instanceof StoreError && err.status === 409);
  assert.deepEqual(store.data.items, ["from elsewhere"]);
  await push(store, "mine");
  assert.deepEqual(store.data.items, ["from elsewhere", "mine"]);
});

test("data that can't be read is left alone when the backend says not to replace it", async () => {
  const backend = memoryBackend("{ not json", { replaceUnreadable: false });
  await assert.rejects(openStore(backend, options), /Could not load memory: .*It was left as it is/);
  assert.equal(backend.text, "{ not json");
  assert.equal(backend.saves, 0);
});

test("older data is upgraded and saved when the server starts", async (t) => {
  t.mock.method(console, "info", () => {});
  const backend = memoryBackend(JSON.stringify({ version: 0, things: ["a"] }));
  const upgrade = (d) => (d.version === 0 ? { version: 1, items: d.things } : d);
  const store = await openStore(backend, { ...options, upgrade });
  assert.deepEqual(store.data.items, ["a"]);
  assert.equal(JSON.parse(backend.text).version, 1);
});

test("local files are saved whole and readable only by this account", async () => {
  const file = path.join(tempDir(), "sport.json");
  const store = await openStore(fileBackend(file), options);
  await push(store, "a");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).items, ["a"]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["sport.json"], "no temporary files left behind");
});

test("local files keep their old behaviour: an unreadable file is replaced with sample data", async (t) => {
  t.mock.method(console, "warn", () => {});
  const file = path.join(tempDir(), "sport.json");
  fs.writeFileSync(file, "{ not json");
  const store = await openStore(fileBackend(file), options);
  assert.deepEqual(store.data.items, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).items, []);
});
