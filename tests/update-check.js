const assert = require("assert");
const path = require("path");

const STATE_PATH = "@data/update-check.json";
const HOUR = 60 * 60 * 1000;

function makeFile(store) {
  return {
    exists(p) { return Object.prototype.hasOwnProperty.call(store, p); },
    read(p) { return store[p] || ""; },
    write(p, v) { store[p] = String(v); }
  };
}

function load(store, options) {
  const modulePath = path.resolve(__dirname, "../update-check.js");
  delete require.cache[modulePath];
  const updates = require("../update-check.js");
  const calls = [];
  const clock = { now: options.now || 1000000000000 };
  updates.configure({
    file: makeFile(store),
    currentVersion: options.current,
    now: function () { return clock.now; },
    request: async function (method, url) {
      calls.push(method + " " + url);
      if (options.fail) throw new Error("curl: (6) Could not resolve host");
      return { statusCode: options.status || 200, body: options.remote === undefined ? {} : { version: options.remote } };
    }
  });
  return { updates, calls, clock };
}

async function test(name, fn) {
  try {
    await fn();
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}

async function run() {
  await test("compares versions part by part", function () {
    const { updates } = load({}, { current: "0.4.0" });
    assert.strictEqual(updates.compareVersions("0.5.0", "0.4.0"), 1);
    assert.strictEqual(updates.compareVersions("0.4.0", "0.4.0"), 0);
    assert.strictEqual(updates.compareVersions("0.4.0", "0.10.0"), -1);
    assert.strictEqual(updates.compareVersions("1.0", "0.99.99"), 1);
  });

  await test("reads the version IINA's updater reads, and reports a newer one", async function () {
    const store = {};
    const { updates, calls } = load(store, { current: "0.4.0", remote: "0.5.0" });
    await updates.check();
    assert.deepStrictEqual(calls, ["GET https://raw.githubusercontent.com/Kuameh/traktina/main/Info.json"]);
    assert.deepStrictEqual(updates.getStatus(), {
      available: true,
      version: "0.5.0",
      url: "https://github.com/Kuameh/traktina/releases/latest"
    });
  });

  await test("shows nothing when you're up to date or ahead", async function () {
    const same = load({}, { current: "0.4.0", remote: "0.4.0" });
    await same.updates.check();
    assert.strictEqual(same.updates.getStatus().available, false);
    const ahead = load({}, { current: "0.5.0", remote: "0.4.0" });
    await ahead.updates.check();
    assert.strictEqual(ahead.updates.getStatus().available, false);
  });

  await test("checks at most every 12 hours unless forced", async function () {
    const store = {};
    const { updates, calls, clock } = load(store, { current: "0.4.0", remote: "0.5.0" });
    await updates.check();
    clock.now += 11 * HOUR;
    await updates.check();
    assert.strictEqual(calls.length, 1);
    await updates.check({ force: true });
    assert.strictEqual(calls.length, 2);
    clock.now += 13 * HOUR;
    await updates.check();
    assert.strictEqual(calls.length, 3);
  });

  await test("Later hides the notice until a newer version comes out", async function () {
    const store = {};
    const first = load(store, { current: "0.4.0", remote: "0.5.0" });
    await first.updates.check();
    first.updates.dismiss("0.5.0");
    assert.strictEqual(first.updates.getStatus().available, false);

    const next = load(store, { current: "0.4.0", remote: "0.6.0" });
    await next.updates.check({ force: true });
    assert.deepStrictEqual(next.updates.getStatus().version, "0.6.0");
    assert.strictEqual(next.updates.getStatus().available, true);
  });

  await test("a failed check throws and keeps what it knew", async function () {
    const store = {};
    const ok = load(store, { current: "0.4.0", remote: "0.5.0" });
    await ok.updates.check();
    const failing = load(store, { current: "0.4.0", fail: true });
    await assert.rejects(failing.updates.check({ force: true }), /Could not resolve host/);
    assert.strictEqual(failing.updates.getStatus().version, "0.5.0");

    const empty = load({}, { current: "0.4.0", status: 404 });
    await assert.rejects(empty.updates.check(), /no version/);
    assert.strictEqual(empty.updates.getStatus().available, false);
  });

  await test("a corrupt saved file just means checking again", async function () {
    const store = { [STATE_PATH]: "not json {" };
    const { updates, calls } = load(store, { current: "0.4.0", remote: "0.5.0" });
    assert.strictEqual(updates.getStatus().available, false);
    await updates.check();
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(updates.getStatus().available, true);
  });

  console.log("update check tests passed");
}

run().catch(function (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
