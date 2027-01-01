const test = require("node:test");
const assert = require("node:assert");
const { sizes, secondsLeft, formatSize, formatTime } = require("../extension/estimate.js");

test("sizes use the listed size, or the bitrate when there is none", () => {
  const streams = [{ contentLength: "1000", bitrate: 1 }, { bitrate: 80 }];
  assert.deepStrictEqual(sizes({ format: "mp4", streams, length: 10 }), { file: 1100, space: 2200 });
  assert.strictEqual(sizes({ format: "mp4", streams: [{ contentLength: "1000" }, {}], length: 10 }), undefined);
});

test("an MP3 needs room for itself plus the larger of the capture and the saved copy", () => {
  const of = (captured) => sizes({ format: "mp3", bitrate: 128, streams: [{ contentLength: captured }], length: 10 });
  assert.deepStrictEqual(of("100000"), { file: 160000, space: 320000 });
  assert.deepStrictEqual(of("200000"), { file: 160000, space: 360000 });
});

test("time left follows the speed so far", () => {
  assert.strictEqual(secondsLeft(60, 25), 180);
});

test("sizes and times are rounded for reading", () => {
  assert.deepStrictEqual([1, 300 * 2 ** 20, 1010 * 2 ** 20, 3.6 * 2 ** 30].map(formatSize), ["1 MB", "300 MB", "1.0 GB", "3.6 GB"]);
  assert.deepStrictEqual([5, 1500, 5400, 10800].map(formatTime), ["1 min", "25 min", "1.5 h", "3 h"]);
});
