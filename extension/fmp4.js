// Reads the fragmented MP4 stream that YouTube's player feeds to the browser.
var YttoFmp4 = (() => {
  const viewOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const typeAt = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

  const concat = (parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  };

  // Turns chunks cut at arbitrary points into whole top-level boxes.
  class BoxSplitter {
    parts = [];
    length = 0;
    push(chunk) {
      this.parts.push(chunk);
      this.length += chunk.length;
      const boxes = [];
      while (this.length >= 16) {
        if (this.parts[0].length < 16) this.parts = [concat(this.parts)];
        const head = viewOf(this.parts[0]);
        const size = head.getUint32(0) === 1 ? Number(head.getBigUint64(8)) : head.getUint32(0);
        if (size < 8) throw new Error("Unreadable media data");
        if (this.length < size) break;
        const all = concat(this.parts);
        boxes.push({ type: typeAt(all, 4), data: all.slice(0, size) });
        const rest = all.subarray(size);
        this.parts = rest.length ? [rest] : [];
        this.length = rest.length;
      }
      return boxes;
    }
    // The player gave up on a half-sent box.
    reset() { this.parts = []; this.length = 0; }
  }

  function* children(box, start = 8) {
    const v = viewOf(box);
    for (let o = start; o + 8 <= box.length;) {
      const size = v.getUint32(o);
      if (size < 8 || o + size > box.length) return;
      yield { type: typeAt(box, o + 4), data: box.subarray(o, o + size) };
      o += size;
    }
  }
  const find = (box, ...path) => {
    for (const type of path) {
      box = [...children(box)].find((c) => c.type === type)?.data;
      if (!box) throw new Error(`Missing ${type} in media data`);
    }
    return box;
  };

  // `key` is equal for two inits exactly when their segments can share one track.
  const parseInit = (moov) => {
    const mdhd = find(moov, "trak", "mdia", "mdhd");
    const timescale = viewOf(mdhd).getUint32(mdhd[8] === 1 ? 28 : 20);
    const kind = typeAt(find(moov, "trak", "mdia", "hdlr"), 16) === "vide" ? "video" : "audio";
    const stsd = find(moov, "trak", "mdia", "minf", "stbl", "stsd");
    const v = viewOf(stsd);
    return {
      kind, timescale,
      width: kind === "video" ? v.getUint16(48) : 0,
      height: kind === "video" ? v.getUint16(50) : 0,
      defaultDuration: viewOf(find(moov, "mvex", "trex")).getUint32(20),
      key: `${timescale}:${Array.from(stsd, (n) => n.toString(16).padStart(2, "0")).join("")}`,
    };
  };

  // Start and end of a segment, in seconds.
  const parseMoof = (moof, init) => {
    const traf = find(moof, "traf");
    const tfdt = viewOf(find(traf, "tfdt"));
    const start = tfdt.getUint8(8) === 1 ? Number(tfdt.getBigUint64(12)) : tfdt.getUint32(12);
    const tfhd = viewOf(find(traf, "tfhd"));
    const flags = tfhd.getUint32(8) & 0xffffff;
    const skip = (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
    const each = flags & 8 ? tfhd.getUint32(16 + skip) : init.defaultDuration;
    let ticks = 0;
    for (const { type, data } of children(traf)) {
      if (type !== "trun") continue;
      const trun = viewOf(data);
      const f = trun.getUint32(8) & 0xffffff;
      const count = trun.getUint32(12);
      if (!(f & 0x100)) { ticks += count * each; continue; }
      const stride = 4 * [0x100, 0x200, 0x400, 0x800].filter((bit) => f & bit).length;
      let o = 16 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
      for (let i = 0; i < count; i++, o += stride) ticks += trun.getUint32(o);
    }
    return { start: start / init.timescale, end: (start + ticks) / init.timescale };
  };

  // Sorted, without repeats. Stops at the first gap; `end` says how far it got.
  const joinSegments = (segments) => {
    const kept = [];
    let end = 0;
    for (const s of [...segments].sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (s.end <= end + 0.001) continue;
      if (s.start > end + 0.1) break;
      if (kept.length && s.start < end - 0.001) throw new Error("Captured parts do not line up");
      kept.push(s);
      end = s.end;
    }
    return { kept, end };
  };

  return { BoxSplitter, concat, parseInit, parseMoof, joinSegments };
})();
if (typeof module !== "undefined") module.exports = YttoFmp4;
