// Tweet screenshot + the tweet's video(s) -> an MP4 with the original audio, sized to
// fit under a byte limit. Video is re-encoded with WebCodecs; audio packets are copied
// from the source file untouched.

import { parseMp4, FrameStream } from './mp4.js';
import { buildBase, drawMedia, changingRegion } from './render.js';
import { avcStsd, writeMp4 } from './mp4-writer.js';
import { SCALES } from './settings.js';
import { abortError } from './util.js';

// High, Main, then Baseline profile (Chrome's software encoder only does Baseline).
const CODECS = ['avc1.640034', 'avc1.4d0034', 'avc1.42e034'];
const MIN_BPP = 0.05; // auto size: smallest bits per video pixel per frame worth keeping


// sources: [{ kind: 'gif' | 'video', buffer }] in the same order as info.media.
// scale: a number, or 'auto' for the largest size (up to maxScale) the limit allows.
export async function exportVideo({ segments, info, sources, scale, maxScale, limitBytes, onProgress, signal }) {
  const parsed = sources.map((s) => parseMp4(s.buffer));
  // The longest real video sets the timeline and supplies the sound.
  let m = 0;
  parsed.forEach((p, k) => {
    const better = sources[k].kind === 'video' && (sources[m].kind !== 'video' || p.video.duration > parsed[m].video.duration);
    if (better) m = k;
  });
  const master = parsed[m].video, audio = parsed[m].audio;
  const duration = master.duration;
  const fps = master.samples.length / Math.max(duration, 0.001);

  const audioBytes = audio ? audio.samples.reduce((a, s) => a + s.size, 0) : 0;
  const overhead = 4096 + 16 * (master.samples.length + (audio ? audio.samples.length : 0));
  const floor = 100_000; // never go below ~100 kbps of video
  const budget = limitBytes - audioBytes - overhead; // first guess; real sizes take over after pass 1

  // Plenty for this size: past this, more bits don't visibly help, so a short clip can
  // land well under the limit without being compressed any harder than it needs.
  const mediaArea = info.media.reduce((a, x) => a + Math.max(0, x.visible.w) * Math.max(0, x.visible.h), 0) || info.width * info.height;
  const capFor = (s) => Math.min(25e6, Math.max(3e6, 0.4 * mediaArea * s * s * fps));
  const startRate = (s) => Math.max(floor, Math.min(capFor(s), ((budget * 8) / duration) * 0.95));

  const scales = SCALES.filter((s) => s <= maxScale + 0.01).sort((a, b) => b - a);
  let chosen = Number(scale);
  if (scale === 'auto' || !scales.includes(chosen)) {
    chosen = scales.find((s) => startRate(s) / (mediaArea * s * s * fps) >= MIN_BPP) || scales[scales.length - 1];
  }
  const cap = capFor(chosen);

  const mux = (out) => writeMp4([
    { handler: 'vide', timescale: master.timescale, width: out.width, height: out.height, stsd: avcStsd(out.width, out.height, out.avcC), samples: out.samples, delay: out.delay + master.lead, mediaTime: out.mediaTime },
    ...(audio ? [audioTrack(sources[m].buffer, audio)] : []),
  ]);

  // Encode, measure the real file, and re-aim. Done when the file is 90–100% of the
  // limit, or the video is at the bitrate where it stops needing more. Encoders don't
  // hit a bitrate exactly, so later guesses interpolate between passes that landed
  // over and under.
  const tries = [];
  let bitrate = startRate(chosen), best = null, last = null;
  for (let pass = 0; pass < 5; pass++) {
    const label = pass === 0 ? 'Encoding video…' : `Re-encoding to fit (pass ${pass + 1})…`;
    const out = await encodePass({ segments, info, sources, parsed, m, scale: chosen, bitrate, fps, signal, onProgress: (v) => onProgress && onProgress(v, label) });
    const bytes = mux(out);
    last = { out, bytes };
    const size = bytes.length, fits = size <= limitBytes;
    tries.push({ bitrate, size });
    if (fits && (!best || size > best.bytes.length)) best = last;

    if (fits && size >= limitBytes * 0.9) break;
    if (fits && bitrate >= cap * 0.99) break;
    const prev = tries[tries.length - 2];
    // Asked for a lot more and barely grew: the encoder has all it wants.
    if (fits && prev && prev.size <= limitBytes && bitrate > prev.bitrate * 1.25 && size < prev.size * 1.05) break;
    if (!fits && bitrate <= floor * 1.01) break; // the audio alone leaves no room

    const fixed = size - out.videoBytes; // audio + container, exact
    const goal = limitBytes * 0.95;
    let next = bitrate * Math.max(0, goal - fixed) / out.videoBytes;
    const under = tries.filter((t) => t.size <= limitBytes).sort((x, y) => y.size - x.size)[0];
    const over = tries.filter((t) => t.size > limitBytes).sort((x, y) => x.size - y.size)[0];
    if (under && over) next = under.bitrate + ((goal - under.size) / (over.size - under.size)) * (over.bitrate - under.bitrate);
    if (pass === 3 && !best) next *= 0.85; // last try and nothing fits yet: make sure this one does
    bitrate = Math.max(floor, Math.min(cap, next));
  }
  const pick = best || last;
  return {
    bytes: pick.bytes, width: pick.out.width, height: pick.out.height, scale: chosen, duration,
    overLimit: pick.bytes.length > limitBytes, hasAudio: !!audio, passes: tries,
  };
}

// The source's audio packets as-is, with its own timing and edit list.
function audioTrack(buffer, a) {
  const first = a.samples[0].dts; // the new file's decode times start at 0
  const start = Math.round(a.delay * a.timescale);
  return {
    handler: 'soun', timescale: a.timescale, stsd: a.stsd,
    samples: a.samples.map((s) => ({
      data: new Uint8Array(buffer, s.offset, s.size),
      duration: s.duration,
      cts: Math.max(0, s.pts + (a.lead ? Math.round(a.lead * a.timescale) : a.mediaTime) - start - s.dts), // the file's own composition offset
      key: true,
    })),
    delay: a.delay, mediaTime: Math.max(0, a.mediaTime - first),
  };
}

async function pickConfig(width, height, bitrate, fps) {
  for (const codec of CODECS) {
    const config = { codec, width, height, bitrate: Math.round(bitrate), framerate: fps, bitrateMode: 'variable', latencyMode: 'quality', avc: { format: 'avc' } };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported) return config; } catch {}
  }
  throw new Error(`this browser can't encode H.264 video at ${width}×${height}`);
}

async function encodePass({ segments, info, sources, parsed, m, scale, bitrate, fps, signal, onProgress }) {
  const base = buildBase(segments, info, scale);
  // H.264 wants even dimensions; losing the last row/column is invisible.
  const W = base.width & ~1, H = base.height & ~1;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(base, 0, 0);
  const region = changingRegion(info, scale, base.width, base.height);

  const config = await pickConfig(W, H, bitrate, fps);
  const chunks = [];
  let avcC = null, failure = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta && meta.decoderConfig && meta.decoderConfig.description;
      if (d) avcC = ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) : new Uint8Array(d.slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, ts: chunk.timestamp, key: chunk.type === 'key' });
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config);

  const master = parsed[m].video, ts = master.timescale;
  const streams = parsed.map((p, k) => new FrameStream(sources[k].buffer, p.video, { loop: sources[k].kind === 'gif' }));
  const us = (n) => Math.round((n * 1e6) / ts);
  const keyEvery = Math.max(1, Math.round(fps * 5));
  const frames = []; // presentation times + durations of what we encoded
  let cur = null, nxt = null; // frames taken from the master stream are ours to close
  try {
    await Promise.all(streams.map((s) => s.start()));
    const total = master.samples.length;
    let i = 0;
    cur = await streams[m].next();
    while (cur) {
      if (signal && signal.aborted) throw abortError();
      if (failure) throw failure;
      nxt = await streams[m].next();
      const d = nxt ? nxt.p - cur.p : Math.max(1, master.end - cur.p);
      ctx.drawImage(base, region.x, region.y, region.w, region.h, region.x, region.y, region.w, region.h);
      for (let k = 0; k < streams.length; k++) {
        const f = k === m ? cur.frame : await streams[k].frameAt(cur.p / ts);
        if (f) drawMedia(ctx, info.media[k], f, scale);
      }
      const vf = new VideoFrame(canvas, { timestamp: us(cur.p), duration: us(d) });
      try { encoder.encode(vf, { keyFrame: i % keyEvery === 0 }); } finally { vf.close(); }
      frames.push({ p: cur.p, d });
      cur.frame.close();
      cur = nxt;
      nxt = null;
      i++;
      while (encoder.encodeQueueSize > 4) await new Promise((r) => encoder.addEventListener('dequeue', r, { once: true }));
      if (onProgress && i % 5 === 0) onProgress(Math.min(1, i / total));
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (cur) cur.frame.close();
    if (nxt) nxt.frame.close();
    streams.forEach((s) => s.close());
    if (encoder.state !== 'closed') encoder.close();
  }
  if (!chunks.length || !avcC) throw new Error('the video encoder produced nothing');

  // Chunks come out in decode order. Rebuild decode/presentation offsets in track
  // units (handles encoders that reorder frames, though Chrome's don't by default).
  const durOf = new Map(frames.map((f) => [f.p, f.d]));
  const pts = chunks.map((c) => Math.round((c.ts * ts) / 1e6));
  const sorted = [...pts].sort((a, b) => a - b);
  let reorder = 0;
  pts.forEach((p, i) => { reorder = Math.max(reorder, sorted[i] - p); });
  const dts = sorted.map((p) => p - sorted[0]);
  const samples = chunks.map((c, i) => ({
    data: c.data,
    key: c.key,
    cts: pts[i] - sorted[i] + reorder,
    duration: i + 1 < chunks.length ? dts[i + 1] - dts[i] : durOf.get(sorted[sorted.length - 1]) || 1,
  }));
  return {
    width: W, height: H, avcC, samples,
    videoBytes: chunks.reduce((a, c) => a + c.data.length, 0),
    delay: sorted[0] / ts, mediaTime: reorder,
  };
}
