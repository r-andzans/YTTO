// Runs background.js against a stand-in for Firefox, its disk storage and the converter.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
const named = (name) => Object.assign(new Error(name), { name });

const setup = ({ leftovers = [], convert, download = "complete" } = {}) => {
  const files = new Map(leftovers.map((name) => [name, { data: Buffer.alloc(0) }]));
  const world = { files, tabs: new Set(), saved: [], events: {}, failWrites: false, beforeTab: () => {} };
  const root = {
    keys: async function* () { yield* [...files.keys()]; },
    removeEntry: async (name) => {
      if (!files.has(name)) throw named("NotFoundError");
      if (files.get(name).open) throw named("NoModificationAllowedError");
      files.delete(name);
    },
    getFileHandle: async (name, { create } = {}) => {
      if (!files.has(name)) { if (!create) throw named("NotFoundError"); files.set(name, { data: Buffer.alloc(0) }); }
      const file = files.get(name);
      return {
        getFile: async () => new Blob([file.data]),
        createWritable: async () => {
          let data = Buffer.alloc(0), broken = false;
          file.open = true;
          const alive = () => { if (broken || !file.open) throw new TypeError("not writable"); };
          return {
            truncate: async () => { alive(); data = Buffer.alloc(0); },
            write: async (bytes) => {
              alive();
              if (world.failWrites) { broken = true; throw named("QuotaExceededError"); }
              data = Buffer.concat([data, bytes]);
            },
            close: async () => { alive(); file.data = data; file.open = false; },
            abort: async () => { if (!file.open) throw new TypeError("closed"); file.open = false; },
          };
        },
      };
    },
  };
  const event = (name) => ({ addListener: (f) => (world.events[name] = f), removeListener: () => {} });
  let nextTab = 1;
  const channels = new Map();
  const context = vm.createContext({
    BroadcastChannel: class { constructor(name) { this.name = name; channels.set(name, this); } close() { channels.delete(this.name); } },
    Blob, console: { error: () => {} }, crypto, encodeURIComponent, ...require("node:timers"),
    setInterval: (f) => { world.second = f; return 1; },
    clearInterval: () => { world.second = undefined; },
    URL: { createObjectURL: (blob) => blob, revokeObjectURL: () => {} },
    navigator: { storage: { persist: async () => true, getDirectory: async () => root } },
    convert: convert ?? (async (format, bitrate, tracks, file) => {
      for (const blob of Object.values(tracks)) await file.write(Buffer.from(await blob.arrayBuffer()));
    }),
    browser: {
      browserAction: { setBadgeText: () => {} },
      runtime: { onConnect: event("connect"), onMessage: event("message") },
      tabs: {
        onRemoved: event("removed"),
        create: async () => { world.beforeTab(); world.tabs.add(nextTab); return { id: nextTab++ }; },
        update: async (id) => { if (!world.tabs.has(id)) throw new Error("Invalid tab"); },
        reload: async () => { world.reloads++; },
        remove: async (id) => { if (!world.tabs.delete(id)) throw new Error("Invalid tab"); },
      },
      downloads: {
        onChanged: event("changed"),
        download: async ({ url }) => { world.filesWhileSaving = files.size; world.saved.push(Buffer.from(await url.arrayBuffer()).toString()); return 1; },
        search: async () => [{ state: download, error: "FILE_FAILED" }],
      },
    },
  });
  for (const file of ["fmp4.js", "estimate.js", "background.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension", file), "utf8"), context);
  }
  world.send = (message) => world.events.message(message);
  world.channels = channels;
  world.start = () => world.send({ type: "start", video: { id: "x", title: "x" }, format: "mp4", quality: "360", bitrate: "192" });
  world.connect = () => {
    let channel, viaPort;
    const replies = [];
    world.events.connect({
      sender: { tab: { id: [...world.tabs].at(-1) } }, disconnect() {},
      onMessage: { addListener: (f) => (viaPort = f) },
      postMessage: (m) => { if (m.session) { channel = channels.get(m.session); replies.kept = m.kept; } else replies.push(m); },
    });
    return Object.assign((data) => channel.onmessage({ data }), { viaPort, replies });
  };
  return world;
};
const chunk = (key, start, bytes, source = 0) =>
  ({ type: "segment", kind: key, key, source, start, end: start + 5, init: Buffer.from(`[${key}]`), bytes: Buffer.from(bytes) });
const done = { type: "done", title: "x", end: 10, keys: { video: "v", audio: "a" }, sources: [0] };
const clean = async (world) => {
  await settle();
  assert.deepStrictEqual([...world.files.keys()], []);
  assert.strictEqual(world.tabs.size, 0);
  assert.strictEqual(world.channels.size, 0);
  const status = await world.send({ type: "status" });
  assert.strictEqual(status.busy, false);
  return status.text;
};

test("chunks are read back from their positions, also after YouTube reloads the tab", async () => {
  const world = setup();
  await world.start();
  const before = world.connect();
  for (const c of [chunk("v", 0, "ad", 1), chunk("v", 0, "video1", 2), chunk("a", 0, "Aud1", 2)]) before(c);
  before({ type: "progress", percent: 50, sources: [0, 2] });
  const port = world.connect();
  before(chunk("v", 5, "late", 2));
  assert.deepStrictEqual(Array.from(port.replies.kept, (s) => [s.kind, s.start, s.end]), [["v", 0, 5], ["a", 0, 5]]);
  for (const c of [chunk("v", 0, "ad", 1), chunk("a", 5, "A2", 2), chunk("v", 5, "vid2", 2)]) port(c);
  port({ ...done, sources: [0, 2] });
  assert.match(await clean(world), /^Saved: x\.mp4/);
  assert.deepStrictEqual(world.saved, ["[v]video1vid2[a]Aud1A2"]);
  assert.strictEqual(world.filesWhileSaving, 1);
});

test("the page hears that the relay works, and chunks sent through the port still count", async () => {
  const world = setup();
  await world.start();
  const port = world.connect();
  port({ type: "ready" });
  assert.strictEqual(port.replies.length, 1);
  port(chunk("v", 0, "video1"));
  for (const c of [chunk("v", 5, "vid2"), chunk("a", 0, "Aud1"), chunk("a", 5, "A2"), done]) port.viaPort(c);
  assert.match(await clean(world), /^Saved: x\.mp4/);
  assert.deepStrictEqual(world.saved, ["[v]video1vid2[a]Aud1A2"]);
});

test("files left by a crash are removed at startup", async () => {
  assert.strictEqual(await clean(setup({ leftovers: ["a.capture", "a.mp4"] })), "");
});

test("cancelling cleans up, and a new download can start at once", async () => {
  const world = setup();
  await world.start();
  const port = world.connect();
  port(chunk("v", 0, "video"));
  assert.strictEqual((await world.send({ type: "cancel" })).text, "Cancelled. Nothing was saved.");
  await world.start();
  port(chunk("v", 5, "late"));
  await settle();
  assert.strictEqual(world.files.size, 1);
  assert.strictEqual(world.tabs.size, 1);
  await world.send({ type: "cancel" });
  await clean(world);
});

test("cancelling while the download is still starting cleans up", async () => {
  const early = setup();
  const starting = early.start();
  early.send({ type: "cancel" });
  await starting;
  assert.match(await clean(early), /^Cancelled/);

  const world = setup();
  world.beforeTab = () => world.send({ type: "cancel" });
  await world.start();
  assert.match(await clean(world), /^Cancelled/);
});

test("closing the capture tab cleans up", async () => {
  const world = setup();
  await world.start();
  const [id] = world.tabs;
  world.tabs.delete(id);
  world.events.removed(id);
  assert.match(await clean(world), /tab was closed/);
});

test("a full disk says how much space is needed", async () => {
  const world = setup();
  await world.start();
  const port = world.connect();
  port({ type: "size", length: 10, streams: [{ contentLength: 2 ** 30 }] });
  world.failWrites = true;
  port(chunk("v", 0, "video"));
  port(chunk("a", 0, "audio"));
  port({ ...done, end: 5 });
  assert.match(await clean(world), /enough disk space.*about 2\.0 GB free/);
});

test("a failed conversion or save cleans up", async () => {
  for (const options of [{ convert: async () => { throw new Error("Bad audio"); } }, { download: "interrupted" }]) {
    const world = setup(options);
    await world.start();
    const port = world.connect();
    port(chunk("v", 0, "video"));
    port(chunk("a", 0, "audio"));
    port({ ...done, end: 5 });
    assert.match(await clean(world), /^Nothing was saved\. (Bad audio|Saving failed)/);
  }
});

test("a file being built can't be cancelled", async () => {
  let finish;
  const world = setup({ convert: () => new Promise((resolve) => (finish = resolve)) });
  await world.start();
  const port = world.connect();
  port(chunk("v", 0, "video"));
  port(chunk("a", 0, "audio"));
  port({ ...done, end: 5 });
  await settle();
  const status = await world.send({ type: "cancel" });
  assert.deepStrictEqual([status.busy, status.cancellable], [true, false]);
  finish();
  assert.match(await clean(world), /^Saved/);
});

test("a stall is shown, leaves the time estimate alone, and ends after 10 minutes", async () => {
  const world = setup();
  await world.start();
  const port = world.connect();
  const seconds = (n) => { for (let i = 0; i < n; i++) world.second(); };
  const text = async () => (await world.send({ type: "status" })).text;
  seconds(10);
  port({ type: "progress", percent: 5.5 });
  assert.strictEqual(await text(), "Capturing… 5% · Estimating time…");
  for (const percent of [10, 20]) { seconds(15); port({ type: "progress", percent }); }
  assert.strictEqual(await text(), "Capturing… 20% · about 3 min left");
  seconds(300);
  assert.strictEqual(await text(), "Waiting for YouTube… 20%");
  port({ type: "progress", percent: 20 });
  assert.strictEqual(await text(), "Capturing… 20% · about 3 min left");
  seconds(599);
  port({ type: "error", error: "Something went wrong" });
  seconds(1);
  assert.strictEqual(await clean(world), "Nothing was saved. YouTube player error: Something went wrong");
});

test("a player error reloads the tab every minute until the capture moves again", async () => {
  const world = setup();
  await world.start();
  world.reloads = 0;
  const seconds = (n) => { for (let i = 0; i < n; i++) world.second(); };
  const text = async () => (await world.send({ type: "status" })).text;
  let port = world.connect();
  port({ type: "progress", percent: 40, sources: [0] });
  port({ type: "error", error: "An error occurred." });
  seconds(9);
  assert.strictEqual(world.reloads, 0);
  seconds(61);
  assert.strictEqual(world.reloads, 2);
  assert.strictEqual(await text(), "YouTube showed an error, trying again… 40%");
  port = world.connect();
  port({ type: "error" });
  port({ type: "progress", percent: 41, sources: [0] });
  seconds(15);
  assert.strictEqual(world.reloads, 2);
  port({ type: "error", error: "An error occurred." });
  seconds(585);
  assert.strictEqual(await clean(world), "Nothing was saved. YouTube player error: An error occurred.");
});

test("the popup says when a long video is lowered to 720p", async () => {
  const world = setup();
  await world.start();
  const port = world.connect();
  port({ type: "size", length: 6000, lowered: true, streams: [{ contentLength: 2 ** 30 }] });
  port({ type: "progress", percent: 5, sources: [0] });
  assert.match((await world.send({ type: "status" })).text, / · over 1 h 30 min, so 720p · file about/);
  await world.send({ type: "cancel" });
  await clean(world);
});
