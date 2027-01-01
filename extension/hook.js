// Runs in the page itself, before YouTube's scripts. Does nothing outside a capture tab.
(() => {
  const [, format, quality] = location.hash.match(/^#ytto=(mp3|mp4)-(\d+)$/) ?? [];
  if (!format) return;

  const { BoxSplitter, concat, parseInit, parseMoof, joinSegments } = YttoFmp4;
  const id = new URL(location.href).searchParams.get("v");

  let finished = false;
  const send = (message, transfer = []) => window.postMessage({ ytto: true, ...message }, location.origin, transfer);
  const end = (message) => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    send(message);
  };
  const fail = (error) => end({ type: "fail", error });

  // Only offer H.264 and AAC, so an MP4 needs no re-encoding.
  const allowed = (type) => !/vp0?9|av01|opus|vorbis|webm/i.test(type);
  const isTypeSupported = MediaSource.isTypeSupported;
  MediaSource.isTypeSupported = (type) => allowed(type) && isTypeSupported.call(MediaSource, type);
  const canPlayType = HTMLMediaElement.prototype.canPlayType;
  HTMLMediaElement.prototype.canPlayType = function (type) {
    return allowed(type) ? canPlayType.call(this, type) : "";
  };

  let details; // { length, width, height, quality }, once the player knows the video
  const sources = [{ segments: [] }]; // { mediaSource, duration, segments: [{ kind, key, start, end }] }, the first for chunks kept from before a reload
  const current = {}; // kind -> key of the format being loaded now
  const buffers = new WeakMap();
  const kinds = format === "mp4" ? ["video", "audio"] : ["audio"];

  const isContent = (source) => source === sources[0] || Math.abs(source.duration - details.length) <= 2; // ads have their own source and length
  const wanted = (init) => init.kind === "audio" || (init.width === details.width && init.height === details.height);

  const onBox = (state, { type, data }) => {
    if (type === "ftyp") state.ftyp = data;
    else if (type === "moov") {
      state.init = parseInit(data);
      state.initBytes = concat([state.ftyp ?? new Uint8Array(0), data]);
    } else if (type === "moof") state.moof = data;
    else if (type === "mdat" && state.moof && state.init) {
      const { init, moof, source } = state;
      state.moof = null;
      if (!kinds.includes(init.kind)) return;
      const times = parseMoof(moof, init);
      const segment = { kind: init.kind, key: init.key, width: init.width, height: init.height, ...times };
      source.segments.push(segment);
      const bytes = concat([moof, data]);
      send({
        type: "segment", source: sources.indexOf(source), kind: init.kind, key: init.key,
        init: state.initBytes, bytes, width: init.width, height: init.height, ...times,
      }, [bytes.buffer]);
    }
  };

  const addSourceBuffer = MediaSource.prototype.addSourceBuffer;
  MediaSource.prototype.addSourceBuffer = function (mime) {
    const buffer = addSourceBuffer.call(this, mime);
    let source = sources.find((s) => s.mediaSource === this);
    if (!source) sources.push((source = { mediaSource: this, duration: NaN, segments: [] }));
    buffers.set(buffer, { source, splitter: new BoxSplitter() });
    buffer.addEventListener("updateend", () => {
      if (this.duration > 0) source.duration = this.duration;
      tick();
    });
    return buffer;
  };
  const appendBuffer = SourceBuffer.prototype.appendBuffer;
  SourceBuffer.prototype.appendBuffer = function (data) {
    const state = buffers.get(this);
    const copy = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
      : new Uint8Array(data).slice();
    appendBuffer.call(this, data);
    if (finished || !state) return;
    try {
      for (const box of state.splitter.push(copy)) onBox(state, box);
    } catch (e) {
      fail(e.message);
    }
  };
  const abort = SourceBuffer.prototype.abort;
  SourceBuffer.prototype.abort = function () {
    abort.call(this);
    const state = buffers.get(this);
    if (state) { state.splitter.reset(); state.moof = null; }
  };

  const loadDetails = (player) => {
    const response = player.getPlayerResponse?.() ?? window.ytInitialPlayerResponse;
    if (response?.videoDetails?.videoId !== id) return;
    const { playabilityStatus: playable, videoDetails: video, streamingData: streams } = response;
    if (video.isLive || video.isUpcoming) return fail("Live streams can't be downloaded until they have finished.");
    if (playable?.status !== "OK") return fail(playable?.reason || "YouTube won't play this video.");
    if (streams?.licenseInfos?.length) return fail("This video is DRM-protected.");
    const length = Number(video.lengthSeconds);
    const choices = (streams?.adaptiveFormats ?? [])
      .filter((f) => /^video\/mp4.*avc1/.test(f.mimeType) && Math.min(f.width, f.height) <= 1080)
      .sort((a, b) => b.width * b.height - a.width * a.height);
    const lowered = format === "mp4" && length > 90 * 60 && quality > 720; // less data, so less time for YouTube to fail
    const pick = (format === "mp4" && choices.find((f) => parseInt(f.qualityLabel) <= (lowered ? 720 : quality))) || choices.at(-1);
    if (!pick) return fail("YouTube doesn't offer this video in H.264.");
    details = { length, width: pick.width, height: pick.height, quality: pick.quality, title: video.title };
    const audio = streams.adaptiveFormats.filter((f) => /^audio\/mp4.*mp4a/.test(f.mimeType)).sort((a, b) => b.bitrate - a.bitrate)[0];
    send({
      type: "size", length, lowered,
      streams: (format === "mp4" ? [pick, audio] : [audio]).map((f) => ({ contentLength: f?.contentLength, bitrate: f?.bitrate })),
    });
  };

  let progress = 0, lastProgress = performance.now(), lastPlay = -Infinity, lastNudge = -Infinity, adSince = 0, lastError = null;
  let keptEnd; // how far the chunks from before a reload go, once the background has sent them
  const endOf = (segments, keys) => Math.min(...kinds.map((kind) => joinSegments(segments.filter((s) => s.key === keys[kind])).end));
  window.addEventListener("message", (e) => {
    if (e.source !== window || !e.data?.yttoKept || keptEnd !== undefined) return;
    const kept = sources[0].segments = e.data.yttoKept;
    keptEnd = endOf(kept, Object.fromEntries(kept.map((s) => [s.kind, s.key])));
  });
  send({ type: "hello" });

  const tick = () => {
    if (finished || keptEnd === undefined) return;
    const now = performance.now();
    const player = document.getElementById("movie_player");
    const video = player?.querySelector("video");
    if (!video) return;
    const error = player.querySelector(".ytp-error")?.innerText.split("\n")[0];
    // It can be a lost connection, so the background reloads the tab and decides when to give up.
    if (error !== lastError) send({ type: "error", error: (lastError = error) });
    if (!details) loadDetails(player);
    if (!details || finished) return;
    if (player.getVideoData?.().video_id !== id && !player.classList.contains("ad-showing")) return fail("The capture tab moved to another video.");

    video.muted = true;
    if (video.paused && !video.ended && now - lastPlay > 500) {
      lastPlay = now;
      player.playVideo?.();
    }
    if (player.classList.contains("ad-showing")) {
      lastProgress = now;
      adSince ||= now;
      // An ad playing inside the video's own stream would end up in the file.
      if (now - adSince > 3000 && !video.paused && Math.abs(video.duration - details.length) <= 2) fail("An ad was mixed into the video.");
      return;
    }
    adSince = 0;
    if (!(Math.abs(video.duration - details.length) <= 2)) return;

    const content = sources.filter(isContent);
    const segments = content.flatMap((s) => s.segments);
    for (const kind of kinds) current[kind] = segments.findLast((s) => s.kind === kind && wanted(s))?.key;
    let have;
    try {
      have = endOf(segments, current);
    } catch (e) {
      return fail(e.message);
    }
    if (have > progress) {
      progress = have;
      lastProgress = now;
      // What was there before a reload isn't progress, or a broken video would be retried forever.
      if (have !== keptEnd) send({ type: "progress", percent: (have / video.duration) * 100, sources: content.map((s) => sources.indexOf(s)) });
    }
    if (have >= video.duration - 0.5 || (video.ended && have >= video.duration - 2)) {
      return end({
        type: "done", title: details.title, end: have,
        keys: Object.fromEntries(kinds.map((kind) => [kind, current[kind]])),
        sources: content.map((s) => sources.indexOf(s)),
      });
    }
    // A chunk cut off partway leaves the player content with its buffer while we wait for the rest.
    // Jumping past the buffer and back makes it request that chunk again, but only if the jump gets to finish loading.
    if (now - lastProgress > 5000 && now - lastNudge > 15000) {
      lastNudge = now;
      video.currentTime = Math.min(have + 60, video.duration - 5);
    }
    // Stay just behind the end of what has arrived, so the player keeps loading more.
    if (!video.seeking && (video.currentTime < have - 1 || video.currentTime > have + 0.5)) {
      video.currentTime = Math.max(0, have - 0.3);
    }
  };

  const timer = setInterval(() => {
    const player = document.getElementById("movie_player");
    if (details) player?.setPlaybackQualityRange?.(details.quality, details.quality);
    tick();
  }, 250);
  document.addEventListener("encrypted", () => fail("This video is DRM-protected."), true);
})();
