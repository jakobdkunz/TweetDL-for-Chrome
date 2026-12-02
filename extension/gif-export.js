// GIF encoding in a worker: the tweet with its GIF(s) composited in, or just a GIF's
// own video turned back into a GIF.

import { buildBase, renderFrames, gifDelay } from './render.js';
import { abortError } from './util.js';

// Compression (0-300) is the one size knob: how far colors may drift for better
// compression, plus ignoring tiny frame-to-frame changes a bit more as it goes up.
const knobs = (compression) => ({ tolerance: 2 + Math.round(compression / 25), lossy: compression });

// Runs the encoder worker. produce(samples, frame) sends the palette samples and then
// every frame; resolves to the finished GIF bytes.
async function runEncoder({ width, height, colors, tolerance, lossy, signal, produce }) {
  const worker = new Worker('encoder-worker.js', { type: 'module' });
  const acks = [];
  let doneResolve, doneReject, failure = null;
  const done = new Promise((res, rej) => { doneResolve = res; doneReject = rej; });
  done.catch(() => {});
  // Stops everything: rejects the result and releases any frame() waiting for an ack.
  const fail = (err) => {
    if (!failure) failure = err;
    worker.terminate();
    doneReject(failure);
    acks.splice(0).forEach((r) => r());
  };
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ack') acks.shift()?.();
    else if (m.type === 'done') doneResolve(m.bytes);
    else if (m.type === 'error') fail(new Error(m.message));
  };
  worker.onerror = () => fail(new Error('The encoder crashed.'));
  const onAbort = () => fail(abortError());
  signal?.addEventListener('abort', onAbort);
  try {
    worker.postMessage({ type: 'init', width, height, colors, tolerance, lossy });
    const inflight = [];
    await produce(
      async (buf) => { worker.postMessage({ type: 'samples', buffer: buf.buffer }, [buf.buffer]); },
      async (rgba, x, y, w, h, delay) => {
        if (failure) throw failure;
        inflight.push(new Promise((r) => acks.push(r)));
        worker.postMessage({ type: 'frame', buffer: rgba.buffer, x, y, w, h, delay }, [rgba.buffer]);
        if (inflight.length > 2) await inflight.shift();
        if (failure) throw failure;
      },
    );
    if (failure) throw failure;
    worker.postMessage({ type: 'finish' });
    return await done;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}

// The post as a GIF.
export async function encodeTweetGif({ segments, info, clips, scale, colors, compression, signal, onProgress }) {
  const base = buildBase(segments, info, scale);
  let frames = 0;
  const bytes = await runEncoder({
    width: base.width, height: base.height, colors, ...knobs(compression), signal,
    produce: (samples, frame) => renderFrames({
      base, info, clips, scale, samples,
      cancelled: () => !!signal?.aborted,
      emit: async (rgba, x, y, w, h, delay, i, total) => {
        await frame(rgba, x, y, w, h, delay);
        frames = total;
        onProgress?.((i + 1) / total);
      },
    }),
  });
  return { bytes, width: base.width, height: base.height, frames };
}

// A GIF's video back as a plain GIF, at its own size and timing.
export async function encodeClipGif(clip, { colors = 256, compression = 0, signal, onProgress } = {}) {
  const W = clip.width, H = clip.height, f = clip.frames;
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = (bitmap) => { ctx.clearRect(0, 0, W, H); ctx.drawImage(bitmap, 0, 0); return ctx.getImageData(0, 0, W, H).data; };
  return runEncoder({
    width: W, height: H, colors, ...knobs(compression), signal,
    produce: async (samples, frame) => {
      const K = Math.min(8, f.length), len = W * H * 4;
      const buf = new Uint8Array(K * len);
      for (let k = 0; k < K; k++) buf.set(pixels(f[Math.floor((k * f.length) / K)].bitmap), k * len);
      await samples(buf);
      for (let i = 0; i < f.length; i++) {
        const delay = gifDelay(f[i].t, f[i].d);
        if (delay <= 0) continue;
        await frame(pixels(f[i].bitmap), 0, 0, W, H, delay);
        onProgress?.((i + 1) / f.length);
      }
    },
  });
}

