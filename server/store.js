"use strict";
// Each sport's club data (events, registrations, spotlights, announcements, messages) is one JSON
// document, so the sports never mix. The server keeps it in memory while it runs and saves it after
// every change. Where it is saved depends on the backend (server/backends.js): a local file
// (server/data/<sport>.json, the default) or an object in Amazon S3 (DATA_STORE=s3).
//
// Changes run one at a time, each inside transact(): the request's handler edits a copy of the
// data, the copy is saved, and only then does anyone see it. If the handler throws or the save
// fails, nothing changes.

/** A save that failed or clashed with another one. Its message is safe to show to visitors. */
class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** "AccessDenied (403)"-style summary of an error, for logs and startup messages. */
function describeError(err) {
  if (!err) return "unknown error";
  const status = err.$metadata && err.$metadata.httpStatusCode;
  const name = err.name && err.name !== "Error" ? err.name : "";
  const text = name && err.message && err.message !== name ? `${name}: ${err.message}` : name || err.message || String(err);
  return status ? `${text} (${status})` : text;
}

/**
 * Load a sport's data through `backend` and return its store:
 *   store.data          the data everyone sees (read-only outside a change)
 *   store.transact(fn)  run fn() as one change; resolves with fn's result once the change is saved
 *   store.update(fn)    inside a change: edit the data, fn(data)
 *   store.reset()       inside a change: go back to the sample data
 * The backend is { name, load(): text|null, save(text), replaceUnreadable }.
 */
async function openStore(backend, { seed, version, upgrade = (d) => d }) {
  const serialize = (d) => JSON.stringify(d, null, 2);

  /** Saved text -> data in the current format. Throws (marked unreadable) if it can't be used. */
  function parse(text) {
    try {
      const stored = JSON.parse(text);
      const data = upgrade(stored);
      if (!data || data.version !== version) throw new Error(`unsupported data version ${data && data.version}`);
      return { data, from: stored.version };
    } catch (err) {
      err.unreadable = true;
      throw err;
    }
  }

  let committed;
  let note = null; // why the loaded data has to be saved straight away
  try {
    const text = await backend.load();
    if (text === null) {
      committed = seed();
      note = "new";
    } else {
      const { data, from } = parse(text);
      committed = data;
      if (from !== data.version) note = `Updated ${backend.name} from data version ${from} to ${data.version}`;
    }
  } catch (err) {
    if (!backend.replaceUnreadable) {
      // Never replace data that couldn't be read: say what went wrong and leave it for a person.
      const advice = err.unreadable
        ? "It was left as it is: fix it or restore an earlier version"
        : "Check the bucket name, the region and this server's AWS permissions";
      throw new Error(`Could not load ${backend.name}: ${describeError(err)}. ${advice}, then start the server again.`);
    }
    console.warn(`Could not use ${backend.name} (${err.message}); starting from sample data.`);
    committed = seed();
    note = "replaced";
  }
  if (note) {
    await backend.save(serialize(committed));
    if (note.startsWith("Updated")) console.info(note);
  }

  let working = null; // the copy that the change now running edits
  let dirty = false;
  let queue = Promise.resolve();

  /** Turn a failed save into a StoreError (after reloading, if someone else saved first). */
  async function saveFailed(err) {
    if (err && err.conflict) {
      // A newer version was saved elsewhere (another server, or an edit by hand). Load it so the
      // next try starts from it, rather than writing over it.
      try {
        const text = await backend.load();
        if (text !== null) committed = parse(text).data;
        console.warn(`${backend.name} was changed outside this server, so it was loaded again.`);
      } catch (reloadErr) {
        console.error(`Could not load ${backend.name} again: ${describeError(reloadErr)}`);
      }
      return new StoreError(409, "The club data was just changed somewhere else. Please try again.");
    }
    console.error(`Could not save ${backend.name}: ${describeError(err)}`);
    return new StoreError(503, "The club server couldn't save that just now. Please try again in a moment.");
  }

  async function run(fn) {
    let result, next, changed;
    working = structuredClone(committed);
    dirty = false;
    try {
      result = fn();
      // Other requests read store.data as soon as fn returns, so fn must not wait for anything.
      if (result && typeof result.then === "function") throw new Error("store.transact() needs a function that doesn't wait (no async/await)");
    } finally {
      next = working;
      changed = dirty;
      working = null;
      dirty = false;
    }
    if (changed) {
      try {
        await backend.save(serialize(next));
      } catch (err) {
        throw await saveFailed(err);
      }
      committed = next;
    }
    return result;
  }

  const inChange = (what) => {
    if (!working) throw new Error(`store.${what}() only works inside store.transact()`);
  };

  return {
    get data() { return working || committed; },
    transact(fn) {
      const result = queue.then(() => run(fn));
      queue = result.catch(() => {});
      return result;
    },
    update(fn) {
      inChange("update");
      const result = fn(working);
      dirty = true;
      return result;
    },
    reset() {
      inChange("reset");
      working = seed();
      dirty = true;
    },
  };
}

module.exports = { openStore, StoreError, describeError };
