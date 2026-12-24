"use strict";
// A small stand-in for Amazon S3, for the tests: one bucket, GET and PUT of whole objects, ETags,
// If-Match / If-None-Match on PUT, and S3's XML errors. The real AWS SDK talks to it over HTTP.
const http = require("http");
const crypto = require("crypto");

/** Undo the SDK's "aws-chunked" upload encoding: <hex size>[;...]\r\n<data>\r\n ... 0\r\n<trailers> */
function decodeAwsChunked(buf) {
  const parts = [];
  let i = 0;
  while (i < buf.length) {
    const lineEnd = buf.indexOf("\r\n", i);
    if (lineEnd < 0) break;
    const size = parseInt(buf.subarray(i, lineEnd).toString().split(";")[0], 16);
    if (!size) break;
    parts.push(buf.subarray(lineEnd + 2, lineEnd + 2 + size));
    i = lineEnd + 2 + size + 2;
  }
  return Buffer.concat(parts);
}

const etagOf = (body) => `"${crypto.createHash("md5").update(body).digest("hex")}"`;

function startFakeS3({ bucket }) {
  const objects = new Map(); // key -> { body: Buffer, etag }
  const state = {};
  const requests = [];
  const reset = () => {
    objects.clear();
    requests.length = 0;
    Object.assign(state, { failPuts: 0, denyAll: false, delayMs: 0 });
  };
  reset();

  const sendError = (res, status, code, message) => {
    if (res.destroyed) return;
    res.writeHead(status, { "Content-Type": "application/xml" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message><RequestId>fake</RequestId></Error>`);
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const url = new URL(req.url, "http://fake-s3");
      const [, inBucket, ...rest] = url.pathname.split("/");
      const key = decodeURIComponent(rest.join("/"));
      let body = Buffer.concat(chunks);
      if (String(req.headers["content-encoding"] || "").includes("aws-chunked")) body = decodeAwsChunked(body);
      requests.push({ method: req.method, key, ifMatch: req.headers["if-match"], ifNoneMatch: req.headers["if-none-match"] });

      if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      if (res.destroyed) return; // the client gave up waiting: the request never "reached" S3
      if (state.denyAll) return sendError(res, 403, "AccessDenied", "Access Denied");
      if (inBucket !== bucket) return sendError(res, 404, "NoSuchBucket", "The specified bucket does not exist");

      if (req.method === "GET") {
        const obj = objects.get(key);
        if (!obj) return sendError(res, 404, "NoSuchKey", "The specified key does not exist.");
        res.writeHead(200, { ETag: obj.etag, "Content-Type": "application/json", "Content-Length": obj.body.length });
        return res.end(obj.body);
      }
      if (req.method === "PUT") {
        if (state.failPuts > 0) {
          state.failPuts -= 1;
          return sendError(res, 500, "InternalError", "We encountered an internal error. Please try again.");
        }
        const obj = objects.get(key);
        const ifMatch = req.headers["if-match"];
        const ifNoneMatch = req.headers["if-none-match"];
        if ((ifNoneMatch === "*" && obj) || (ifMatch && (!obj || obj.etag !== ifMatch))) {
          return sendError(res, 412, "PreconditionFailed", "At least one of the pre-conditions you specified did not hold");
        }
        const etag = etagOf(body);
        objects.set(key, { body, etag });
        res.writeHead(200, { ETag: etag });
        return res.end();
      }
      sendError(res, 405, "MethodNotAllowed", "The specified method is not allowed against this resource.");
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      endpoint: `http://127.0.0.1:${server.address().port}`,
      state,
      requests,
      reset,
      text: (key) => (objects.has(key) ? objects.get(key).body.toString("utf8") : null),
      /** Change an object the way another server or a person editing by hand would. */
      putDirect: (key, text) => objects.set(key, { body: Buffer.from(text), etag: etagOf(Buffer.from(text)) }),
      close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }),
    }));
  });
}

module.exports = { startFakeS3 };
