// Feeds the source video's frames straight into the encoder, decodes the GIF with
// ffmpeg and measures how far each output frame is from its source frame.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createEncoder } from '../extension/encoder-core.js';

const W = Number(process.env.W || 480), H = Number(process.env.H || 270), N = Number(process.env.N || 60);
const LOSSY = Number(process.env.LOSSY || 0);
const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', process.env.VIDEO || 'test.mp4', '-vf', `scale=${W}:${H}`, '-frames:v', String(N), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 30 });
const frame = (i) => new Uint8ClampedArray(raw.buffer, raw.byteOffset + i * W * H * 4, W * H * 4).slice();

const SHARED = process.env.SHARED === '1';
for (const tolerance of process.argv.slice(2).map(Number)) {
  const enc = createEncoder({ width: W, height: H, colors: 256, tolerance, lossy: LOSSY });
  const t0 = performance.now();
  if (SHARED) {
    const K = 8, parts = [];
    for (let k = 0; k < K; k++) parts.push(frame(Math.floor((k * N) / K)));
    const s = new Uint8Array(K * W * H * 4);
    parts.forEach((p, k) => s.set(p, k * W * H * 4));
    enc.setSamples(s);
  }
  for (let i = 0; i < N; i++) enc.addFrame(frame(i), 0, 0, W, H, 5);
  const bytes = enc.finish();
  const ms = performance.now() - t0;
  writeFileSync(`enc-${tolerance}.gif`, bytes);
  const out = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', `enc-${tolerance}.gif`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 30 });
  let over = 0, sum = 0, max = 0, n = 0;
  for (let i = 0; i < N; i++) {
    for (let p = 0; p < W * H * 4; p++) {
      if ((p & 3) === 3) continue;
      const d = Math.abs(out[i * W * H * 4 + p] - raw[i * W * H * 4 + p]);
      sum += d; n++; if (d > max) max = d; if (d > 12) over++;
    }
  }
  console.log(`lossy ${LOSSY} tol ${tolerance}: ${(bytes.length / 1e3).toFixed(0)} KB, ${(ms / N).toFixed(1)} ms/frame, mean err ${(sum / n).toFixed(2)}, max ${max}, >12: ${(100 * over / n).toFixed(2)}%`);
}
