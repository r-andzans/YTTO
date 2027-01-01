// Rough sizes and times shown while a download runs.
var YttoEstimate = (() => {
  // Bytes for the finished file and for the free disk space needed, or undefined if YouTube lists no size or bitrate.
  const sizes = ({ format, bitrate, streams, length }) => {
    const captured = streams.reduce((sum, s) => sum + (Number(s.contentLength) || s.bitrate * length / 8), 0);
    if (!(captured > 0)) return;
    const file = format === "mp3" ? bitrate * 1000 / 8 * length : captured;
    // The file is first built next to the capture, then copied to the downloads folder.
    return { file, space: file + Math.max(file, captured) };
  };

  const secondsLeft = (elapsed, percent) => elapsed / percent * (100 - percent);

  const formatSize = (bytes) => {
    const mb = bytes / 2 ** 20;
    return mb < 1000 ? `${Math.max(1, Math.round(mb))} MB` : `${(mb / 1024).toFixed(1)} GB`;
  };
  const formatTime = (seconds) => {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 30) / 2} h`;
  };

  return { sizes, secondsLeft, formatSize, formatTime };
})();
if (typeof module !== "undefined") module.exports = YttoEstimate;
