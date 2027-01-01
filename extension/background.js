const { sizes, secondsLeft, formatSize, formatTime } = YttoEstimate;
const WAITING_S = 20;
const GIVE_UP_S = 10 * 60;

let job = null; // { id, video, format, bitrate, tabId, channel, capture, output, size, segments, content, inits, estimate, lowered, percent, elapsed, waited, timer, error, building }
let text = "";
let percent;

const setStatus = (message, badge = "", done) => {
  text = message;
  percent = done;
  browser.browserAction.setBadgeText({ text: badge });
};
const status = () => ({ busy: !!job, cancellable: !!job && !job.building, text, percent, video: job?.video });

// The extension's private disk storage, once files left behind by a crash are gone.
const storage = navigator.storage.getDirectory().then(async (root) => {
  for (const name of await Array.fromAsync(root.keys())) await root.removeEntry(name).catch(console.error);
  return root;
});
storage.catch(console.error);
const captureName = ({ id }) => `${id}.capture`;
const outputName = ({ id, format }) => `${id}.${format}`;
const removeFile = async (name) => (await storage).removeEntry(name).catch((e) => { if (e.name !== "NotFoundError") console.error(e); });

const closeTab = (tabId) => browser.tabs.remove(tabId).catch(() => {}); // already closed
const discard = async (old) => {
  clearInterval(old.timer);
  old.channel?.close();
  if (old.tabId !== undefined) closeTab(old.tabId);
  // An open file can't be removed. Aborting one that already closed or broke just rejects.
  await Promise.allSettled([old.capture?.abort(), old.output?.abort()]);
  await Promise.all([removeFile(captureName(old)), removeFile(outputName(old))]);
};
const endJob = (message, badge) => {
  const old = job;
  job = null;
  setStatus(message, badge);
  discard(old).catch(console.error);
};
const fail = (error) => endJob(`Nothing was saved. ${error}`, "!");
const reason = (e) => {
  if (!/Quota|SPACE/.test(e.name)) return e.message;
  return `There isn't enough disk space.${job.estimate ? ` This download needs about ${formatSize(job.estimate.space)} free.` : ""}`;
};

const showCapture = () => {
  const { percent, waited, elapsed, estimate, lowered } = job;
  const waiting = waited >= WAITING_S;
  const left = elapsed < 30 ? "Estimating time…" : `about ${formatTime(secondsLeft(elapsed, percent))} left`;
  setStatus([
    `${!waiting ? "Capturing" : job.error ? "YouTube showed an error, trying again" : "Waiting for YouTube"}… ${Math.floor(percent)}%`,
    ...(waiting ? [] : [left]),
    ...(lowered ? ["over 1 h 30 min, so 720p"] : []),
    ...(estimate ? [`file about ${formatSize(estimate.file)}`, `needs about ${formatSize(estimate.space)} free`] : []),
  ].join(" · "), `${Math.floor(percent)}%`, percent);
};
const everySecond = () => {
  job.waited++;
  if (job.waited >= GIVE_UP_S) fail(job.error ? `YouTube player error: ${job.error}` : "YouTube sent nothing new for 10 minutes.");
  else {
    if (job.waited === WAITING_S) showCapture();
    if (job.error && job.waited % 60 === 10) browser.tabs.reload(job.tabId).catch(() => {}); // closed meanwhile
  }
};

const start = async ({ video, format, quality, bitrate }) => {
  if (job) return;
  const mine = job = {
    id: crypto.randomUUID(), video, format, bitrate: Number(bitrate),
    size: 0, segments: [], content: [], inits: new Map(), percent: 0, elapsed: 0, waited: 0,
  };
  setStatus("Starting…", "…");
  try {
    await navigator.storage.persist(); // without it Firefox stops at about 10 GB
    const file = await (await storage).getFileHandle(captureName(mine), { create: true });
    mine.capture = await file.createWritable();
    if (job !== mine) return discard(mine); // cancelled meanwhile
    // Muted before YouTube loads, so it never makes a sound.
    const tab = await browser.tabs.create({ active: false, url: "about:blank" });
    mine.tabId = tab.id;
    if (job !== mine) return discard(mine);
    mine.timer = setInterval(everySecond, 1000);
    await browser.tabs.update(tab.id, { muted: true, url: `https://www.youtube.com/watch?v=${encodeURIComponent(video.id)}#ytto=${format}-${quality}` });
  } catch (e) {
    if (job === mine) fail(reason(e));
    else await discard(mine);
  }
};

const fileName = (title, format) =>
  `${title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_").slice(0, 150).replace(/^[.\s]+|[.\s]+$/g, "") || "video"}.${format}`;

const save = async (blob, filename) => {
  const url = URL.createObjectURL(blob);
  try {
    await new Promise((resolve, reject) => {
      let id;
      const check = async () => {
        const [item] = id === undefined ? [] : await browser.downloads.search({ id });
        if (item?.state === "complete") done(resolve);
        if (item?.state === "interrupted") done(() => reject(new Error(`Saving failed (${item.error}).`)));
      };
      const done = (settle) => { browser.downloads.onChanged.removeListener(check); settle(); };
      browser.downloads.onChanged.addListener(check);
      browser.downloads.download({ url, filename, conflictAction: "uniquify" })
        .then((started) => { id = started; return check(); })
        .catch((e) => done(() => reject(e)));
    });
  } finally {
    URL.revokeObjectURL(url);
  }
};

const finish = async ({ title, keys, sources, end }) => {
  const mine = job;
  const { format, bitrate, tabId, segments, inits } = mine;
  mine.building = true;
  clearInterval(mine.timer);
  mine.tabId = undefined; // closing the tab is no longer a failure
  closeTab(tabId);
  setStatus("Building the file…", "…");
  try {
    const root = await storage;
    await mine.capture.close();
    const captured = await (await root.getFileHandle(captureName(mine))).getFile();
    const tracks = {};
    for (const [kind, key] of Object.entries(keys)) {
      const joined = YttoFmp4.joinSegments(segments.filter((s) => s.key === key && sources.includes(s.source)));
      if (!joined.kept.length || joined.end < end - 0.1) throw new Error("Part of the video is missing.");
      tracks[kind] = new Blob([inits.get(key), ...joined.kept.map((s) => captured.slice(s.offset, s.offset + s.size))]);
    }
    const output = await root.getFileHandle(outputName(mine), { create: true });
    mine.output = await output.createWritable();
    await convert(format, bitrate, tracks, mine.output, (p) => setStatus(`Converting to MP3… ${Math.floor(p * 100)}%`, "…", p * 100));
    await mine.output.close();
    await removeFile(captureName(mine));
    const name = fileName(title, format);
    await save(await output.getFile(), name);
    endJob(`Saved: ${name}`, "✓");
  } catch (e) {
    console.error(e);
    if (job === mine) fail(reason(e)); // a failed capture write has already ended the job
  }
};

browser.runtime.onConnect.addListener((port) => {
  if (!job || port.sender.tab?.id !== job.tabId) return port.disconnect();
  const mine = job;
  // After a reload the capture goes on from the chunks it has. The page sees them as its source 0.
  // The chunks arrive through relay.js, on a channel only this page load knows, or through the port if that fails.
  mine.channel?.close();
  const channel = mine.channel = new BroadcastChannel(crypto.randomUUID());
  const writeFailed = (e) => { if (job === mine) fail(reason(e)); };
  mine.segments = mine.segments.filter((s) => mine.content.includes(s.source)).map((s) => ({ ...s, source: 0 }));
  mine.content = [0];
  const receive = (m) => {
    if (job !== mine || mine.channel !== channel || mine.building) return;
    if (m.type === "ready") port.postMessage({ ready: true });
    else if (m.type === "segment") {
      if (!mine.inits.has(m.key)) mine.inits.set(m.key, m.init);
      mine.segments.push({ kind: m.kind, key: m.key, width: m.width, height: m.height, source: m.source, start: m.start, end: m.end, offset: mine.size, size: m.bytes.length });
      mine.size += m.bytes.length;
      mine.capture.write(m.bytes).catch(writeFailed);
    } else if (m.type === "progress") {
      if (mine.waited < WAITING_S) mine.elapsed += mine.waited;
      mine.waited = 0;
      mine.percent = m.percent;
      mine.content = m.sources;
      showCapture();
    } else if (m.type === "size") Object.assign(mine, { estimate: sizes({ ...mine, ...m }), lowered: m.lowered });
    else if (m.type === "error") mine.error = m.error;
    else if (m.type === "done") finish(m);
    else if (m.type === "fail") fail(m.error);
  };
  channel.onmessage = (e) => receive(e.data);
  port.onMessage.addListener(receive);
  port.postMessage({
    session: channel.name,
    kept: mine.segments.map(({ kind, key, width, height, start, end }) => ({ kind, key, width, height, start, end })),
  });
});

browser.tabs.onRemoved.addListener((tabId) => {
  if (job?.tabId === tabId) { job.tabId = undefined; fail("The capture tab was closed."); }
});

browser.runtime.onMessage.addListener(async (m) => {
  if (m.type === "start") await start(m);
  else if (m.type === "cancel") { if (job && !job.building) endJob("Cancelled. Nothing was saved."); }
  else if (!job) browser.browserAction.setBadgeText({ text: "" }); // the popup has shown the result
  return status();
});
