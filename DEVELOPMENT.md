# Development

After editing any files, hit the reload arrow on the extension's card and reload your x.com tabs.

## Settings in detail

**GIF posts** (defaults: 1.5×, compression 100, 256 colors). Frame timing always matches the original GIF exactly; it reads each frame's timestamp from the video file.
- **Size**: output scale. 1× is the post's CSS width (~600px), 2× is Retina-sharp. Above 1× needs a Retina screen; otherwise it uses the largest scale it can.
- **Compression**: 0 is exact. Higher lets the video's colors drift slightly so the GIF compresses better (lossy LZW like gifsicle's `--lossy`, with error diffusion). The post's text and layout are never affected. Goes up to 300. 100 cuts about 45%; past ~200 the video gets grainy.
- **Colors**: palette size. Save GIF uses the same compression and colors.

**Video posts** (defaults: 6 MB, size Auto).
- **Size limit (MB)**: the file always comes in at or under it (1 MB = 1,000,000 bytes). It aims for 90–100% of the limit so the video isn't compressed harder than it needs to be. The audio is copied untouched and counts against the limit. If the audio alone doesn't fit, the file goes over and the pill says so.
- **Size**: Auto picks the biggest scale (up to 2× on Retina) where the video still gets enough bits per pixel, so long videos come out smaller. A fixed size overrides it.

**Screenshots**: your screen's resolution, capped at 2×.

## How it works

1. **Capture.** Hides the media (and its badges and controls) and any sticky headers, then screenshots the post with `captureVisibleTab`. Tall posts get scrolled and stitched (`capture.js`, `page-scripts.js`).
2. **Find the media.** GIFs have a plain `video.twimg.com` URL on the page. Videos stream through a blob, so their files come from X's own data for the post, highest-bitrate variant first:
   - `page-hook.js` runs in the page from the start and keeps a copy of the video lists in X's API responses.
   - For posts it missed, it reads them from X's React props.
   - That covers private and age-restricted posts. Twitter's public embed API is the last resort (`sources.js`).
3. **Read the MP4.** `mp4.js` parses regular and fragmented files, video and audio tracks, and edit lists. It decodes with WebCodecs and keeps the file's own timestamps.
4. **Composite.** For each source frame, it draws the video into the hole, clipped to the same rounded corners and cropped like X does (`render.js`).
5. **GIF.** Encoded in a worker by the GIF writer (`gif-writer.js`, `encoder-core.js`). The first frame is the whole post, exact. Later frames only store changed pixels, and repeated frames are merged.
6. **Video.** Decoded a few frames at a time and re-encoded to H.264 with WebCodecs (`video-export.js`), at a bitrate worked out from the size limit minus the audio. After each pass it builds the real file (`mp4-writer.js`, with the original audio packets and timing) and checks its size. If it's over the limit or under 90% of it, it re-aims and encodes again, at most 5 passes.
7. **Photos.** `background.js` hands every finished download to the native messaging helper in `photos-helper/`, if it's installed. The helper is a small Swift app. It checks the file is one TweetDL just saved to `~/Downloads`, adds it with PhotoKit using add-only access, and moves it to the Trash only after Photos confirms the import. Then it sets the new item's caption to the post's link over AppleScript, since PhotoKit has no way to set captions. That step needs permission to control Photos and only fills in an empty caption on the item it just added.

Share-menu actions run in a hidden extension iframe (`job.js`) and report to the page's toast (`content.js`). Options and the toolbar icon share `popup.html`.

## Tests

```sh
cd test
npm install
./make-fixtures.sh            # generates the test videos (needs ffmpeg)
node run.js out 900           # end-to-end test against a fake post
node encoder-test.mjs 0 2 6   # GIF encoder accuracy
```

The end-to-end test needs Playwright's Chrome for Testing build (`npx playwright install chromium`). It loads a copy of the extension into headless Chrome, routes x.com to `mock-tweet.html`, and writes the result next to it.

Usage: `node run.js <name> <viewportHeight> [extraText] [defaultsJSON]`. Options are environment variables:

- `MODE`: `popup` (default), `quick`, `save`, `screenshot` or `panel`. Everything except `popup` goes through the fake share menu.
- `VIDEO=some.mp4`: the file the fake video server returns. `video.mp4` and `video-frag.mp4` have audio.
- `VIDEOTWEET=1`: a normal video post with a blob: src.
- `CLIENT`: how the fake X app holds the video's files: `xhr` (default) or `fetch` for an API response, `react` for React props, `none` for nothing.
- `NOSYND=1`: makes the public embed API fail.
- `MISS=0.5`: simulates an encoder that misses its bitrate target (any factor works).
- `TEXT=1`: a post with no media.
- `TIMELINE=1`: adds a second post and captures that one.
- `NOPOPUP=1`: forces the in-page Options panel.
- `FORCE2=1`: pretends the screen is 2×. Headless Chrome only captures at 1×.
- `SQUARE=1`, `DARK=1`: change the fake page's media shape and theme.
- `PHOTOS=1` (or `PHOTOS=fail`): registers a fake Photos helper that logs what it's asked and never touches Photos. Without it, the setting is off in tests.
