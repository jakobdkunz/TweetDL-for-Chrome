// The toolbar popup, and the Options window from X's share menu (same page, in a panel
// on x.com when Chrome won't open the popup).
//   no params          -> toolbar popup (active tab)
//   ?tab=N&mode=panel  -> in-page panel for the tweet whose share menu was used

import { captureTweet } from './capture.js';
import { resolveSources, fetchBuffer } from './sources.js';
import { decodeClips } from './mp4.js';
import { encodeTweetGif } from './gif-export.js';
import { exportVideo } from './video-export.js';
import { loadDefaults, pickScale, SCALES } from './settings.js';
import { formatBytes, isAbort, tweetFilename, photosOutcome, closeClips, closeSegments } from './util.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const embedded = params.get('mode') === 'panel';
const pageOrigin = embedded && location.ancestorOrigins && location.ancestorOrigins[0];
const tellPage = (msg) => { if (pageOrigin) window.parent.postMessage({ tweetgif: true, ...msg }, pageOrigin); };

const state = {
  tab: null,
  cap: null,       // { info, segments, maxScale }
  sources: [],     // [{ kind, url, buffer }]
  clips: [],       // decoded GIFs (GIF mode)
  kind: 'gif',     // 'gif' or 'video': what this tweet becomes
  settings: null,
  abort: null,
  running: null,
  result: null,    // { url, bytes, ext }
};

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
  $('status').hidden = !text;
}
function setProgress(frac, label) {
  $('progress').hidden = frac == null;
  if (frac != null) { $('progress').value = frac; if (label) setStatus(label); }
}

async function load() {
  setStatus('Capturing tweet…');
  setProgress(null);
  // Recapturing: let go of the last capture's bitmaps first.
  closeClips(state.clips);
  state.clips = [];
  if (state.cap) closeSegments(state.cap.segments);
  state.cap = null;
  state.cap = await captureTweet(state.tab, { preferTarget: embedded });
  const { info } = state.cap;
  const found = await resolveSources(info.media, info.tweetId, state.tab.id);
  state.kind = found.some((s) => s.kind === 'video') ? 'video' : 'gif';
  setStatus(state.kind === 'video' ? 'Downloading video…' : 'Downloading GIF…');
  const buffers = await Promise.all(found.map((s) => fetchBuffer(s.url)));
  state.sources = found.map((s, i) => ({ ...s, buffer: buffers[i] }));
  if (state.kind === 'gif') {
    try {
      state.clips = await decodeClips(buffers);
    } catch (err) {
      throw new Error(`Couldn't decode the GIF video: ${err.message}`);
    }
  }
}

function fillControls() {
  const { info, maxScale } = state.cap;
  const video = state.kind === 'video';
  const sel = $('scale');
  sel.innerHTML = '';
  const options = SCALES.filter((s) => s <= maxScale + 0.01);
  if (video) sel.append(new Option('Auto (best that fits)', 'auto'));
  for (const s of options) sel.append(new Option(`${s}× · ${Math.round(info.width * s)}px wide`, s));
  if (video) {
    const v = state.settings.videoScale;
    sel.value = v === 'auto' || !options.includes(Number(v)) ? 'auto' : String(v);
    state.settings.videoScale = sel.value === 'auto' ? 'auto' : Number(sel.value);
  } else {
    state.settings.scale = pickScale(state.settings.scale, options);
    sel.value = state.settings.scale;
  }
  $('colors').value = state.settings.colors;
  $('compression').value = state.settings.compression;
  $('compressionValue').textContent = state.settings.compression;
  $('limit').value = state.settings.videoLimitMB;
  for (const el of document.querySelectorAll('[data-for]')) el.hidden = el.dataset.for !== state.kind;
  $('download').textContent = video ? 'Download video' : 'Download GIF';
  $('controls').hidden = false;
}

function showResult(blob, ext, infoText) {
  if (state.result) URL.revokeObjectURL(state.result.url);
  state.result = { url: URL.createObjectURL(blob), bytes: blob.size, ext };
  const img = $('preview'), vid = $('previewVideo');
  img.hidden = ext !== 'gif';
  vid.hidden = ext === 'gif';
  if (ext === 'gif') { img.src = state.result.url; vid.removeAttribute('src'); }
  else { vid.src = state.result.url; img.removeAttribute('src'); }
  $('info').textContent = infoText;
  $('download').disabled = false;
}

async function encode() {
  state.abort?.abort();
  try { await state.running; } catch {}
  const ac = new AbortController();
  state.abort = ac;
  const { info, segments, maxScale } = state.cap;
  const s = state.settings;
  $('download').disabled = true;
  setProgress(0, 'Encoding…');
  const started = performance.now();
  const secs = () => `${((performance.now() - started) / 1000).toFixed(1)}s`;

  state.running = (async () => {
    if (state.kind === 'gif') {
      const res = await encodeTweetGif({
        segments, info, clips: state.clips, scale: s.scale, colors: s.colors, compression: s.compression,
        signal: ac.signal, onProgress: (v) => setProgress(v),
      });
      if (ac.signal.aborted) return;
      showResult(new Blob([res.bytes], { type: 'image/gif' }), 'gif',
        `${formatBytes(res.bytes.length)} · ${res.width}×${res.height} · ${res.frames} frames · ${secs()}`);
    } else {
      const res = await exportVideo({
        segments, info, maxScale, sources: state.sources, scale: s.videoScale,
        limitBytes: s.videoLimitMB * 1e6, signal: ac.signal,
        onProgress: (v, label) => setProgress(v, label),
      });
      if (ac.signal.aborted) return;
      const notes = [res.hasAudio ? null : 'no audio', res.overLimit ? `over ${s.videoLimitMB} MB` : null].filter(Boolean);
      showResult(new Blob([res.bytes], { type: 'video/mp4' }), 'mp4',
        `${formatBytes(res.bytes.length)} · ${res.width}×${res.height} (${res.scale}×) · ${res.duration.toFixed(1)}s · ${secs()}${notes.length ? ` · ${notes.join(', ')}` : ''}`);
    }
    setProgress(null);
    setStatus('');
  })();
  await state.running;
}

function run(fn) {
  return fn().catch((err) => {
    if (isAbort(err)) return;
    console.error(err);
    setProgress(null);
    setStatus(err.message || String(err), true);
  });
}

async function start() {
  state.settings = await loadDefaults();
  if (embedded) state.tab = await chrome.tabs.get(Number(params.get('tab')));
  else [state.tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!state.tab || !/^https:\/\/(x|twitter)\.com\//.test(state.tab.url || '')) {
    setStatus('Open a tweet on x.com first.', true);
    return;
  }
  await load();
  fillControls();
  await encode();
}

if (embedded) {
  // Let the page size the panel's iframe to fit.
  new ResizeObserver(() => tellPage({ type: 'resize', height: document.documentElement.scrollHeight }))
    .observe(document.body);
}

let debounce = 0;
function onSetting(key, parse) {
  return (e) => {
    const v = parse(e.target.value);
    if (v == null) return;
    state.settings[key] = v;
    if (key === 'compression') $('compressionValue').textContent = v;
    clearTimeout(debounce);
    debounce = setTimeout(() => run(encode), key === 'videoLimitMB' ? 600 : 250);
  };
}
const scaleValue = (v) => (v === 'auto' ? 'auto' : Number(v));
$('scale').addEventListener('change', (e) => onSetting(state.kind === 'video' ? 'videoScale' : 'scale', scaleValue)(e));
$('colors').addEventListener('change', onSetting('colors', Number));
$('compression').addEventListener('input', onSetting('compression', Number));
$('limit').addEventListener('input', onSetting('videoLimitMB', (v) => (Number(v) > 0 ? Number(v) : null)));

$('download').addEventListener('click', () => run(async () => {
  if (!state.result) return;
  const id = await chrome.downloads.download({ url: state.result.url, filename: tweetFilename(state.cap.info.tweetId, state.result.ext) });
  // With "Add to Photos" on, the background page sends it to Photos once it's saved.
  if (!state.settings.toPhotos) return;
  setStatus('Adding to Photos…');
  const r = await photosOutcome([id]);
  setStatus(r.note ? `${r.note}${r.warn ? '' : '.'}` : '', r.warn);
}));
$('settings').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
$('recapture').addEventListener('click', () => run(async () => {
  state.abort?.abort();
  try { await state.running; } catch {}
  await load();
  fillControls();
  await encode();
}));

run(start);
