globalThis[Symbol.for("@mediabunny/mp3-encoder:workerUrl")] = browser.runtime.getURL("lib/mediabunny-mp3-encoder.worker.js");
MediabunnyMp3Encoder.registerMp3Encoder();
// Without this Mediabunny reserves 4 GB for a small helper buffer, and Firefox counts all of it as used.
delete ArrayBuffer.prototype.resize;

// `bitrate` is in kbps and only used for MP3. `tracks` holds one playable fragmented MP4 Blob per kind.
// Writes to `file` but leaves closing it to the caller.
const convert = async (format, bitrate, tracks, file, onProgress) => {
  const { Input, Output, BlobSource, MP4, Conversion, Mp3OutputFormat, Mp4OutputFormat,
    EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource } = Mediabunny;
  const open = (blob) => new Input({ formats: [MP4], source: new BlobSource(blob) });
  const target = new Mediabunny.StreamTarget(new WritableStream({ write: (chunk) => file.write(chunk) }), { chunked: true });

  if (format === "mp3") {
    const output = new Output({ format: new Mp3OutputFormat(), target });
    const conversion = await Conversion.init({ input: open(tracks.audio), output, audio: { codec: "mp3", bitrate: bitrate * 1000 } });
    if (!conversion.isValid) throw new Error("Firefox can't convert this audio to MP3.");
    conversion.onProgress = onProgress;
    await conversion.execute();
    return;
  }

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const video = await open(tracks.video).getPrimaryVideoTrack();
  const audio = await open(tracks.audio).getPrimaryAudioTrack();
  const lanes = [
    { track: video, source: new EncodedVideoPacketSource("avc") },
    { track: audio, source: new EncodedAudioPacketSource("aac") },
  ];
  output.addVideoTrack(lanes[0].source);
  output.addAudioTrack(lanes[1].source);
  await output.start();
  for (const lane of lanes) {
    lane.packets = new EncodedPacketSink(lane.track).packets();
    lane.next = (await lane.packets.next()).value;
    lane.meta = { decoderConfig: await lane.track.getDecoderConfig() };
  }
  while (true) {
    const lane = lanes.filter((l) => l.next).sort((a, b) => a.next.timestamp - b.next.timestamp)[0];
    if (!lane) break;
    await lane.source.add(lane.next, lane.meta);
    lane.meta = undefined;
    lane.next = (await lane.packets.next()).value;
    if (!lane.next) lane.source.close();
  }
  await output.finalize();
};
