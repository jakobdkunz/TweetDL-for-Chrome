// Runs in a hidden iframe on x.com for the share menu's one-click actions and reports
// progress to the content script, which shows it in a toast.
//   ?job=quick       the post as a GIF (GIF posts) or MP4 with sound (video posts), default settings
//   ?job=save        the post's own media: the video file, or the GIF as an actual .gif
//   ?job=screenshot  plain PNG of the post

import { captureTweet, exec } from './capture.js';
import { pageTweetMedia } from './page-scripts.js';
import { resolveSources, fetchBuffer } from './sources.js';
import { decodeMp4, decodeClips } from './mp4.js';
import { buildBase } from './render.js';
import { encodeTweetGif, encodeClipGif } from './gif-export.js';
import { exportVideo } from './video-export.js';
import { loadDefaults, pickScale, SCALES } from './settings.js';
import { formatBytes, tweetFilename, waitForDownload, photosOutcome, closeClips, closeSegments } from './util.js';

const params = new URLSearchParams(location.search);
const job = params.get('job');
const tabId = Number(params.get('tab'));
const pageOrigin = location.ancestorOrigins && location.ancestorOrigins[0];
const tell = (msg) => { if (pageOrigin) window.parent.postMessage({ tweetgif: true, ...msg }, pageOrigin); };
const status = (text) => tell({ type: 'status', text });
const progress = (label, value) => tell({ type: 'progress', label, value });

// Blob downloads read from this page, so wait until Chrome has the whole file before
// the content script removes the iframe.
async function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename });
    await waitForDownload(id);
    return id;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// With "Add to Photos" on, the background page hands each finished download to the
// Photos helper. Returns a note for the toast, and whether something went wrong.
async function addToPhotos(ids) {
  if (!ids.length || !(await loadDefaults()).toPhotos) return { note: '' };
  status('Adding to Photos…');
  // The first time, macOS asks for permission; keep the toast from timing out meanwhile.
  const beat = setInterval(() => status('Adding to Photos…'), 20000);
  try {
    const r = await photosOutcome(ids);
    return { note: r.note ? ` · ${r.note.replace(/^Added/, 'added')}` : '', warn: r.warn };
  } finally {
    clearInterval(beat);
  }
}

async function screenshot(tab) {
  status('Taking screenshot…');
  const { info, segments, maxScale } = await captureTweet(tab, { preferTarget: true, plain: true });
  try {
    const canvas = buildBase(segments, info, Math.min(2, maxScale));
    const id = await saveBlob(await canvas.convertToBlob({ type: 'image/png' }), tweetFilename(info.tweetId, 'png'));
    return [`Saved screenshot · ${canvas.width}×${canvas.height}`, [id]];
  } finally {
    closeSegments(segments);
  }
}

async function save(tab) {
  status('Finding the media…');
  const page = await exec(tab.id, pageTweetMedia, [true]);
  const sources = await resolveSources(page.media, page.tweetId, tab.id);
  if (!sources.length) throw new Error('No GIF or video in this post.');
  const ids = [];
  for (const [i, s] of sources.entries()) {
    const n = sources.length > 1 ? i + 1 : 0;
    if (s.kind === 'video') {
      status('Downloading video…');
      const id = await chrome.downloads.download({ url: s.url, filename: tweetFilename(page.tweetId, 'mp4', n) });
      const item = await waitForDownload(id);
      if (!item || item.state !== 'complete') throw new Error(`The video download failed${item && item.error ? ` (${item.error})` : ''}.`);
      ids.push(id);
    } else {
      status('Downloading GIF…');
      const clip = await decodeMp4(await fetchBuffer(s.url));
      try {
        const { colors, compression } = await loadDefaults();
        const bytes = await encodeClipGif(clip, { colors, compression, onProgress: (v) => progress('Making GIF…', v) });
        ids.push(await saveBlob(new Blob([bytes], { type: 'image/gif' }), tweetFilename(page.tweetId, 'gif', n)));
      } finally {
        closeClips([clip]);
      }
    }
  }
  const what = sources.every((s) => s.kind === 'gif') ? 'GIF' : 'video';
  return [`Saved ${what}${sources.length > 1 ? 's' : ''}`, ids];
}

async function quick(tab) {
  const settings = await loadDefaults();
  status('Capturing…');
  const { info, segments, maxScale } = await captureTweet(tab, { preferTarget: true });
  let clips = [];
  try {
    const sources = await resolveSources(info.media, info.tweetId, tab.id);
    const video = sources.some((s) => s.kind === 'video');
    status(video ? 'Downloading video…' : 'Downloading GIF…');
    const buffers = await Promise.all(sources.map((s) => fetchBuffer(s.url)));

    if (video) {
      const res = await exportVideo({
        segments, info, maxScale, limitBytes: settings.videoLimitMB * 1e6,
        sources: sources.map((s, i) => ({ kind: s.kind, buffer: buffers[i] })),
        scale: settings.videoScale,
        onProgress: (v, label) => progress(label, v),
      });
      const id = await saveBlob(new Blob([res.bytes], { type: 'video/mp4' }), tweetFilename(info.tweetId, 'mp4'));
      return [`Saved · ${formatBytes(res.bytes.length)}${res.overLimit ? ` (couldn't get under ${settings.videoLimitMB} MB)` : ''}`, [id]];
    }

    clips = await decodeClips(buffers);
    const res = await encodeTweetGif({
      segments, info, clips, colors: settings.colors, compression: settings.compression,
      scale: pickScale(settings.scale, SCALES.filter((s) => s <= maxScale + 0.01)),
      onProgress: (v) => progress('Encoding GIF…', v),
    });
    const id = await saveBlob(new Blob([res.bytes], { type: 'image/gif' }), tweetFilename(info.tweetId, 'gif'));
    return [`Saved · ${formatBytes(res.bytes.length)}`, [id]];
  } finally {
    closeClips(clips);
    closeSegments(segments);
  }
}

(async () => {
  const tab = await chrome.tabs.get(tabId);
  const run = { quick, save, screenshot }[job];
  if (!run) throw new Error(`unknown job ${job}`);
  const [text, ids] = await run(tab);
  const photos = await addToPhotos(ids);
  return { text: text + photos.note, warn: photos.warn };
})().then(
  ({ text, warn }) => tell({ type: 'done', text, warn }),
  (err) => { console.error(err); tell({ type: 'error', text: err.message || String(err) }); },
);
