"use strict";
// The site with its default local data files (DATA_STORE=local), including staff changes.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const express = require("express");
const { openStores } = require("../server/app");
const { adminRoutes } = require("../server/api");
const { SPORTS } = require("../server/sports");
const { testConfig, tempDir, startSite, request, postJSON, message } = require("./helpers");

const readData = (dir, sport = "badminton") => JSON.parse(fs.readFileSync(path.join(dir, `${sport}.json`), "utf8"));

test("a message sent on the site is saved in the data folder and is still there after a restart", async () => {
  const dir = tempDir();
  const site = await startSite({ DATA_DIR: dir });
  try {
    const res = await postJSON(`${site.base}/api/badminton/conversations`, message("Saved locally"));
    assert.equal(res.status, 200);
    assert.ok(readData(dir).conversations.some((c) => c.subject === "Saved locally"));
    assert.ok(!readData(dir, "pickleball").conversations.some((c) => c.subject === "Saved locally"), "sports stay separate");
  } finally {
    await site.close();
  }
  const restarted = await openStores(testConfig({ DATA_DIR: dir }));
  assert.ok(restarted.badminton.data.conversations.some((c) => c.subject === "Saved locally"));
});

test("a request with a mistake in it changes nothing", async () => {
  const dir = tempDir();
  const site = await startSite({ DATA_DIR: dir });
  try {
    const before = fs.readFileSync(path.join(dir, "badminton.json"), "utf8");
    const res = await postJSON(`${site.base}/api/badminton/conversations`, { ...message("No email"), email: "" });
    assert.equal(res.status, 400);
    assert.equal(fs.readFileSync(path.join(dir, "badminton.json"), "utf8"), before);
  } finally {
    await site.close();
  }
});

test("staff pages record a newly signed-in admin and save staff changes", async () => {
  const dir = tempDir();
  const stores = await openStores(testConfig({ DATA_DIR: dir }));
  // Stand in for Google sign-in: every request comes from a signed-in admin.
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.admin = { userId: "g-test-admin", name: "Test Admin", email: "admin@example.com" }; next(); });
  app.use("/api/badminton/admin", adminRoutes(stores.badminton, SPORTS.badminton.config));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/badminton/admin`;
  try {
    const state = await request("GET", `${base}/state`);
    assert.equal(state.status, 200);
    assert.equal(readData(dir).users["g-test-admin"].name, "Test Admin");

    const post = await postJSON(`${base}/announcements`, { category: "general", title: "Courts open late", body: "Open until 10 pm this week." });
    assert.equal(post.status, 200);
    assert.ok(readData(dir).announcements.some((a) => a.title === "Courts open late" && a.authorId === "g-test-admin"));

    const reset = await postJSON(`${base}/reset`, {});
    assert.equal(reset.status, 200);
    const after = readData(dir);
    assert.ok(!after.announcements.some((a) => a.title === "Courts open late"), "reset goes back to the sample data");
    assert.equal(after.users["g-test-admin"].name, "Test Admin", "and keeps the admin who reset it");
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
});
