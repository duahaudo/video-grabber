# Video Grabber

A Chrome extension that finds videos on the page you are viewing and saves them to your computer.

## What it does

- Detects videos while you browse and shows them in the toolbar popup (the icon badge counts what was found).
- Downloads HLS streams (`.m3u8`), including AES-128 encrypted, byte-range and fMP4 streams, and converts them to a single MP4 using mux.js.
- Downloads direct video files (MP4, WebM, MOV, MKV).
- Downloads YouTube and X videos through a small local helper that runs yt-dlp.
- Sends the page's Referer with its own requests, so videos on hotlink-protected CDNs still download.
- Marks videos you already downloaded and lets you jump to the file.
- Keeps a download history (last 200) with "show in folder".
- Settings: notifications, maximum concurrent downloads.
- Can run in the browser side panel as well as the popup.

## Install

Requires Chrome 116 or newer and Node.js.

```sh
npm install
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `dist` folder.

## YouTube and X helper (optional, macOS)

YouTube and X cannot be downloaded by the extension alone (X splits picture and sound into separate streams). Install the helper once:

```sh
brew install yt-dlp ffmpeg
helper/install.sh [extension-id]
```

The extension id is shown on the extension's card in `chrome://extensions` (a 32-letter code). The script defaults to the id `caflfeinifhfflobjiendfnlndgopmbg`, so pass yours if it differs. The id changes if you load the extension from a different folder. Settings shows whether the helper is installed and can update yt-dlp.

The "Use my Chrome login" setting (on by default) lets the helper use your Chrome login for sensitive X posts and for YouTube videos that need it (age-restricted, members-only); YouTube is tried without login first, and macOS asks once for Keychain access to "Chrome Safe Storage" (click Always Allow).

The script writes a small launcher to `~/Library/Application Support/VideoGrabber/host.sh` and registers it with Chrome. Nothing inside the repository is modified. Re-run it if you move the repository or change the Python install.

## Usage

1. Open a page and play the video; many sites only load it once playback starts.
2. Click the Video Grabber icon. Each detected video appears as a card.
3. Pick a quality, optionally rename the file, and press Download.
4. Use the arrow next to Download to copy the URL instead.
5. Files go to your Chrome downloads folder (YouTube and X: `~/Downloads`). On X, open the post itself so the URL contains `/status/`.

Nothing showing up? Open the "No video?" help in the popup footer.

## Limitations

- DRM-protected sites (Netflix, Spotify and similar) are not supported.
- DASH (`.mpd`) streams are detected but can only be copied as a URL.
- HLS streams with a separate audio playlist may download without sound; such qualities are labelled.
- X posts that are private or need a login, and posts with several videos, may not work.
- HLS downloads are assembled in memory, so very large streams can fail.

## Development

| Script              | Purpose                          |
| ------------------- | -------------------------------- |
| `npm run dev`       | Rebuild `dist` on every change   |
| `npm run build`     | Typecheck, then production build |
| `npm test`          | HLS parser tests                 |
| `npm run typecheck` | `tsc --noEmit`                   |
| `npm run format`    | Prettier on `src`                |

Reload the extension in `chrome://extensions` after a rebuild.

Architecture:

- `src/background.ts`: service worker. Sniffs media requests per tab, owns the download queue, history and notifications, and installs Referer rules.
- `src/offscreen.ts`: offscreen document that fetches HLS segments, decrypts and transmuxes them, and builds the blob (service workers cannot create blob URLs).
- `src/popup/`: React UI shared by the popup and the side panel. `src/hls.ts` parses playlists.
- `helper/video_grabber_host.py`: Chrome native-messaging host that runs yt-dlp. `helper/test_host.py` is a smoke test (needs yt-dlp and network).

## Legal

Only download content you own or have permission to save, and respect the terms of the sites you use. You are responsible for how you use this tool.

## Author and license

Author: Stiger. Licensed under the MIT License, see `LICENSE`.
