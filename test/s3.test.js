"use strict";
// Saving the club data in Amazon S3 (DATA_STORE=s3), through the real AWS SDK talking to a stand-in
// S3 on this computer (test/fake-s3.js), so no AWS account is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const { openStores } = require("../server/app");
const { createS3Client } = require("../server/backends");
const { startFakeS3 } = require("./fake-s3");
const { testConfig, startSite, request, postJSON, message } = require("./helpers");

const BUCKET = "club-bucket";
const KEY = "club-data/badminton.json";
const S3_ENV = { DATA_STORE: "s3", S3_BUCKET: BUCKET, AWS_REGION: "us-west-2" };
let s3;
let client;
const clientFor = (requestTimeoutMs = 2000) => createS3Client({
  region: "us-west-2", endpoint: s3.endpoint, credentials: { accessKeyId: "test", secretAccessKey: "test" }, requestTimeoutMs,
});

test.before(async () => {
  s3 = await startFakeS3({ bucket: BUCKET });
  client = clientFor();
});
test.after(() => s3.close());
test.beforeEach(() => s3.reset());

const conversations = () => JSON.parse(s3.text(KEY)).conversations.map((c) => c.subject);

test("the first start creates each sport's data file in the bucket, without writing over anything", async () => {
  await openStores(testConfig(S3_ENV), { s3Client: client });
  assert.ok(s3.text("club-data/badminton.json"));
  assert.ok(s3.text("club-data/pickleball.json"));
  const puts = s3.requests.filter((r) => r.method === "PUT");
  assert.equal(puts.length, 2);
  assert.ok(puts.every((r) => r.ifNoneMatch === "*"), "creates only if the file isn't there yet");
});

test("S3_PREFIX chooses the folder in the bucket", async () => {
  await openStores(testConfig({ ...S3_ENV, S3_PREFIX: "staging" }), { s3Client: client });
  assert.ok(s3.text("staging/badminton.json"));
  assert.equal(s3.text(KEY), null);
});

test("a message sent on the site is in S3 before the answer, and a new server loads it", async () => {
  const site = await startSite(S3_ENV, { s3Client: client });
  try {
    const res = await postJSON(`${site.base}/api/badminton/conversations`, message("Saved in S3"));
    assert.equal(res.status, 200);
    assert.ok(res.body.key, "the visitor gets the key to their thread");
    assert.ok(conversations().includes("Saved in S3"));
    assert.equal(s3.requests.at(-1).ifMatch !== undefined, true, "replaces only the version it loaded");
  } finally {
    await site.close();
  }
  const restarted = await openStores(testConfig(S3_ENV), { s3Client: client });
  assert.ok(restarted.badminton.data.conversations.some((c) => c.subject === "Saved in S3"));
});

test("a change saved somewhere else is never written over", async (t) => {
  t.mock.method(console, "warn", () => {});
  const site = await startSite(S3_ENV, { s3Client: client });
  try {
    const data = JSON.parse(s3.text(KEY));
    data.announcements[0].title = "Changed by hand";
    s3.putDirect(KEY, JSON.stringify(data, null, 2)); // another server, or a person, saves a new version

    const first = await postJSON(`${site.base}/api/badminton/conversations`, message("First try"));
    assert.equal(first.status, 409);
    assert.match(first.body.errors[0], /changed somewhere else/);
    assert.equal(JSON.parse(s3.text(KEY)).announcements[0].title, "Changed by hand", "the other change survives");
    assert.ok(!conversations().includes("First try"));

    const second = await postJSON(`${site.base}/api/badminton/conversations`, message("Second try"));
    assert.equal(second.status, 200);
    assert.equal(JSON.parse(s3.text(KEY)).announcements[0].title, "Changed by hand", "both changes are kept");
    assert.ok(conversations().includes("Second try"));
    const state = await request("GET", `${site.base}/api/badminton/state`);
    assert.equal(state.body.announcements[0].title, "Changed by hand", "the site shows the newer data");
  } finally {
    await site.close();
  }
});

test("if S3 can't save, the visitor is told and nothing changes", async (t) => {
  t.mock.method(console, "error", () => {});
  const site = await startSite(S3_ENV, { s3Client: client });
  try {
    const before = s3.text(KEY);
    s3.state.failPuts = 99;
    const res = await postJSON(`${site.base}/api/badminton/conversations`, message("Not saved"));
    assert.equal(res.status, 503);
    assert.match(res.body.errors[0], /couldn't save/);
    assert.equal(s3.text(KEY), before);
    assert.ok(!site.stores.badminton.data.conversations.some((c) => c.subject === "Not saved"));

    s3.state.failPuts = 0;
    const retry = await postJSON(`${site.base}/api/badminton/conversations`, message("Saved later"));
    assert.equal(retry.status, 200);
    assert.ok(conversations().includes("Saved later"));
  } finally {
    await site.close();
  }
});

test("a slow S3 can't hold up the site: the save gives up with an error", async (t) => {
  t.mock.method(console, "error", () => {});
  const site = await startSite(S3_ENV, { s3Client: clientFor(300) });
  try {
    s3.state.delayMs = 2000;
    const started = Date.now();
    const res = await postJSON(`${site.base}/api/badminton/conversations`, message("Too slow"));
    assert.equal(res.status, 503);
    assert.ok(Date.now() - started < 5000, "gives up in seconds, not minutes");
  } finally {
    s3.state.delayMs = 0;
    await site.close();
  }
});

test("data in S3 that can't be read stops the server and is left untouched", async () => {
  s3.putDirect(KEY, "{ this is not json");
  await assert.rejects(openStores(testConfig(S3_ENV), { s3Client: client }), /s3:\/\/club-bucket\/club-data\/badminton\.json.*It was left as it is/);
  assert.equal(s3.text(KEY), "{ this is not json");
  assert.equal(s3.requests.filter((r) => r.method === "PUT" && r.key === KEY).length, 0);
});

test("without permission, the server stops and says to check its AWS permissions", async () => {
  s3.state.denyAll = true;
  await assert.rejects(openStores(testConfig(S3_ENV), { s3Client: client }), /AccessDenied.*\(403\).*AWS permissions/);
});

test("a wrong bucket name stops the server instead of starting from sample data", async () => {
  await assert.rejects(openStores(testConfig({ ...S3_ENV, S3_BUCKET: "no-such-bucket" }), { s3Client: client }), /NoSuchBucket/);
  assert.equal(s3.requests.filter((r) => r.method === "PUT").length, 0);
});

test("missing S3 settings are reported at startup", async () => {
  await assert.rejects(openStores(testConfig({ DATA_STORE: "s3", AWS_REGION: "us-west-2" })), /S3_BUCKET/);
  await assert.rejects(openStores(testConfig({ DATA_STORE: "s3", S3_BUCKET: BUCKET })), /AWS_REGION/);
  await assert.rejects(openStores(testConfig({ DATA_STORE: "dropbox" })), /must be "local" or "s3"/);
});
