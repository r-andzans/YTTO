// Run with: node --test
const test = require("node:test");
const assert = require("node:assert");
const { BoxSplitter, concat, parseMoof, joinSegments } = require("../extension/fmp4.js");

const u32 = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...body) => {
  const b = body.flatMap((x) => [...x]);
  return new Uint8Array([...u32(b.length + 8), ...Buffer.from(type), ...b]);
};

test("boxes survive being cut at any point", () => {
  const stream = concat([box("moof", new Array(30).fill(1)), box("mdat", new Array(50).fill(2))]);
  for (let size = 1; size < stream.length; size++) {
    const splitter = new BoxSplitter();
    const out = [];
    for (let i = 0; i < stream.length; i += size) out.push(...splitter.push(stream.slice(i, i + size)));
    assert.deepStrictEqual(out.map((b) => b.type), ["moof", "mdat"]);
    assert.deepStrictEqual(concat(out.map((b) => b.data)), stream);
  }
});

test("reset drops a half-sent box", () => {
  const splitter = new BoxSplitter();
  const whole = box("mdat", new Array(50).fill(2));
  assert.strictEqual(splitter.push(whole.slice(0, 40)).length, 0);
  splitter.reset();
  assert.strictEqual(splitter.push(whole).length, 1);
});

test("segment times come from per-sample or default durations", () => {
  const init = { timescale: 10, defaultDuration: 5 };
  const moof = (trun) => box("moof", box("traf", box("tfhd", u32(0), u32(1)), box("tfdt", u32(0), u32(20)), trun));
  assert.deepStrictEqual(parseMoof(moof(box("trun", u32(0x100), u32(2), u32(10), u32(20))), init), { start: 2, end: 5 });
  assert.deepStrictEqual(parseMoof(moof(box("trun", u32(0), u32(4))), init), { start: 2, end: 4 });
});

test("joining drops repeats, stops at gaps and rejects misaligned parts", () => {
  const s = (start, end) => ({ start, end });
  assert.deepStrictEqual(joinSegments([s(5, 10), s(0, 5), s(5, 10), s(10, 12)]), { kept: [s(0, 5), s(5, 10), s(10, 12)], end: 12 });
  assert.strictEqual(joinSegments([s(0, 5), s(6, 10)]).end, 5);
  assert.strictEqual(joinSegments([s(3, 5)]).end, 0);
  assert.throws(() => joinSegments([s(0, 5), s(4, 10)]));
});
