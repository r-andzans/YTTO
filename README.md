<div align="center">

<img src="extension/icon.svg" width="96" alt="">

# YTTO

**Save the YouTube video you're watching as MP4 or MP3, right from Firefox.**

![Firefox 130+](https://img.shields.io/badge/Firefox-130%2B-FF7139?logo=firefoxbrowser&logoColor=white)
![Version 1.2.0](https://img.shields.io/badge/version-1.2.0-c4302b)

</div>

## Features

- **MP4 video** (H.264) at 1080p, 720p, 480p or 360p, or the closest available
- **MP3 audio** at 128, 192 or 320 kbps
- **No length limit.** The video is captured to disk rather than held in memory
- **Size shown up front,** along with the free disk space needed
- **Stays out of your way.** It works in a separate muted tab while you keep watching
- **Nothing else to install.** No external programs or servers, and no data collection

## Installation

Requires Firefox 130 or newer.

1. Download the `.xpi` file from the [latest release](../../releases/latest).
2. In Firefox, open `about:addons`.
3. Click the gear icon, choose **Install Add-on From File…** and select the file.

## Usage

1. Open a YouTube video.
2. Click the YTTO icon in the toolbar.
3. Choose the format and quality, then click **Download**.

The file is named after the video and saved where Firefox normally puts downloads.

## How it works

Most downloaders request the video streams from YouTube themselves. YTTO instead copies the audio and video that YouTube's own player loads in a background tab, then builds the file inside the extension. This is slower than a direct download, but there is no extraction code to keep repairing and nothing like `yt-dlp` or `ffmpeg` to install.

## Limitations

- Videos over 1 hour 30 minutes are saved at 720p at most.
- Live streams and DRM-protected videos are not supported.
- One download at a time.
- On a playlist, only the current video is downloaded.
- YTTO depends on how YouTube's player behaves, so a change on YouTube's side can break it.

## Development

Load the extension without signing it:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `extension/manifest.json`.

Run the tests with Node.js:

```sh
node --test
```

To sign your own build, first change the `id` in `extension/manifest.json`, then run `sign.bat` with your [Mozilla API keys](https://addons.mozilla.org/developers/addon/api/key/).

## Disclaimer

Downloading videos can break YouTube's Terms of Service. Use YTTO only for content you own or have permission to save. This project is not affiliated with YouTube or Google.

## Credits

- [Mediabunny](https://mediabunny.dev) and its MP3 encoder (MPL-2.0)
- [LAME](https://lame.sourceforge.io) MP3 encoder (LGPL)
