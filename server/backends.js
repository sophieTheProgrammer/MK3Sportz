"use strict";
// Where each sport's club data is saved (see store.js). Both kinds save the whole file at once,
// so nobody ever reads half a save:
//   fileBackend  a local file, server/data/<sport>.json            (DATA_STORE=local, the default)
//   s3Backend    an object in Amazon S3, s3://<bucket>/club-data/<sport>.json   (DATA_STORE=s3)
const fs = require("fs");
const path = require("path");

function fileBackend(file, { legacyFile } = {}) {
  return {
    name: file,
    // Local files keep their old behaviour: a file that can't be read is replaced with sample data.
    replaceUnreadable: true,
    async load() {
      // Keep data saved under an older file name (e.g. server/data/club-data.json for badminton).
      if (legacyFile && !fs.existsSync(file) && fs.existsSync(legacyFile)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.renameSync(legacyFile, file);
        console.info(`Moved ${path.basename(legacyFile)} to ${path.basename(file)}`);
      }
      try {
        return fs.readFileSync(file, "utf8");
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
    },
    async save(text) {
      // Write a temporary file, then rename it over the real one, so a crash can't leave half a file.
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}

// The AWS SDK is only loaded when S3 is used, so local runs start as fast as before.
const sdk = () => require("@aws-sdk/client-s3");

/**
 * An S3 client for the bucket's region. Credentials come from the usual AWS places: the server's
 * IAM role on EC2, or AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY in .env. `endpoint` is for
 * S3-compatible services and tests; `credentials` is for tests only.
 */
function createS3Client({ region, endpoint, credentials, requestTimeoutMs = 8000 }) {
  const { S3Client } = sdk();
  return new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
    ...(credentials ? { credentials } : {}),
    maxAttempts: 3,
    // Without these, a request that never gets an answer would hold up every later save. (The SDK
    // only logs a warning when requestTimeout passes, unless throwOnRequestTimeout is set.)
    requestHandler: { connectionTimeout: 3000, requestTimeout: requestTimeoutMs, throwOnRequestTimeout: true },
  });
}

/** True when S3 refused a save because the object is no longer the version this server had. */
function isConflict(err) {
  const status = err && err.$metadata && err.$metadata.httpStatusCode;
  return status === 412 || status === 409 || (!!err && (err.name === "PreconditionFailed" || err.name === "ConditionalRequestConflict"));
}

function s3Backend({ client, bucket, key }) {
  const { GetObjectCommand, PutObjectCommand } = sdk();
  let etag = null; // the version this server last loaded or saved (null: the object doesn't exist yet)
  return {
    name: `s3://${bucket}/${key}`,
    // Never replace data in S3 that couldn't be read: the server stops and says why instead.
    replaceUnreadable: false,
    async load() {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const text = await out.Body.transformToString("utf8");
        etag = out.ETag || null;
        return text;
      } catch (err) {
        if (err && err.name === "NoSuchKey") {
          etag = null;
          return null;
        }
        throw err;
      }
    },
    async save(text) {
      try {
        const out = await client.send(new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: text,
          ContentType: "application/json; charset=utf-8",
          // Only replace the version this server has, or create the object if there was none, so a
          // change saved somewhere else in the meantime is never written over.
          ...(etag ? { IfMatch: etag } : { IfNoneMatch: "*" }),
        }));
        etag = out.ETag || null;
      } catch (err) {
        if (isConflict(err)) err.conflict = true;
        throw err;
      }
    },
  };
}

module.exports = { fileBackend, s3Backend, createS3Client };
