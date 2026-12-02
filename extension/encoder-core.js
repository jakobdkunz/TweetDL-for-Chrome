// GIF encoding. The first frame is the whole tweet. Every frame after that only
// stores the pixels that changed; everything else is transparent, so the static
// parts of the tweet are stored once and repeated frames cost nothing.
import { quantize as rawQuantize, applyPalette as rawApplyPalette } from './vendor/gifenc.js';
import { createGifWriter } from './gif-writer.js';

// The quantizer averages similar colors together, which turns a big flat background
// like pure black into "almost black". So: find colors that cover a real share of the
// image exactly, give each its own palette entry, and quantize the rest.
function quantize(rgba, maxColors) {
  const px = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length >> 2);
  const counts = new Map();
  const step = px.length > 400000 ? 3 : 1; // sampling is plenty to find dominant colors
  for (let i = 0; i < px.length; i += step) {
    const c = px[i] & 0xffffff;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const min = (px.length / step) * 0.002;
  const exact = [...counts].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1])
    .slice(0, Math.min(32, maxColors >> 2))
    .map(([c]) => [c & 255, (c >> 8) & 255, (c >> 16) & 255]);
  const rest = rawQuantize(rgba, maxColors - exact.length);
  const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  return [...exact, ...rest.filter((c) => !exact.some((e) => same(e, c)))];
}

// gifenc maps colors through a coarse cache, so a pixel can land on a neighbouring
// entry even when the palette has its exact color. Fix those up.
function applyPalette(rgba, palette) {
  const index = rawApplyPalette(rgba, palette);
  const exact = new Map(palette.map((c, i) => [c[0] | (c[1] << 8) | (c[2] << 16), i]));
  const px = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length >> 2);
  for (let i = 0; i < px.length; i++) {
    const e = exact.get(px[i] & 0xffffff);
    if (e !== undefined) index[i] = e;
  }
  return index;
}

// lossy: the Compression setting, 0-300. Maps to how far (in RGB distance) the compressor may move a pixel's
// color to get better compression. Only applied to frames after the first, so the
// tweet's text and layout are always exact.
export const lossyToError = (lossy) => 3 * (lossy * 0.4) ** 2;

export function createEncoder({ width, height, colors = 256, tolerance = 0, lossy = 0 }) {
  const W = width, H = height;
  const gif = createGifWriter(W, H);
  const maxError = lossyToError(lossy);
  // The source colors we last encoded at each pixel. Change detection compares
  // against these (not the palette-reduced colors on screen), so an identical
  // frame is recognised as identical instead of "different by the rounding error".
  const written = new Uint8ClampedArray(W * H * 4);
  let pending = null; // frames are written one late so empty frames can extend the previous delay
  let frameCount = 0;
  let shared = null; // one palette for every frame after the first, built from sample frames

  // samples: RGBA pixels taken from a spread of frames. Quantizing once is much faster
  // than per frame, and keeps colors from flickering between frames.
  function setSamples(samples) {
    shared = quantize(samples, colors - 1); // leave room for the transparent index
  }

  function flush() {
    if (!pending) return;
    const p = pending;
    gif.frame(p);
    frameCount++;
    pending = null;
  }

  // data: RGBA for the rect (x, y, w, h). The first call must cover the full image.
  // delay is in centiseconds.
  function addFrame(data, x, y, w, h, delay) {
    if (frameCount === 0 && !pending) {
      if (x !== 0 || y !== 0 || w !== W || h !== H) throw new Error('first frame must be full size');
      const palette = quantize(data, colors);
      written.set(data);
      pending = { index: applyPalette(data, palette), w: W, h: H, left: 0, top: 0, palette, delay, transparentIndex: -1 };
      return;
    }

    // Find pixels that moved more than the tolerance away from what we last encoded.
    const changed = new Uint8Array(w * h);
    let count = 0, minX = w, minY = h, maxX = -1, maxY = -1;
    for (let j = 0; j < h; j++) {
      let p = j * w * 4, q = ((y + j) * W + x) * 4;
      for (let i = 0; i < w; i++, p += 4, q += 4) {
        const d = Math.max(Math.abs(data[p] - written[q]), Math.abs(data[p + 1] - written[q + 1]), Math.abs(data[p + 2] - written[q + 2]));
        if (d > tolerance) {
          changed[j * w + i] = 1; count++;
          if (i < minX) minX = i; if (i > maxX) maxX = i;
          if (j < minY) minY = j; if (j > maxY) maxY = j;
        }
      }
    }
    if (count === 0) { pending.delay += delay; return; }

    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    const compact = new Uint8Array(count * 4);
    const rgb = maxError > 0 ? new Uint8Array(bw * bh * 3) : null; // source colors for lossy matching
    for (let j = minY, k = 0; j <= maxY; j++) {
      for (let i = minX; i <= maxX; i++) {
        if (!changed[j * w + i]) continue;
        const p = (j * w + i) * 4, q = ((y + j) * W + (x + i)) * 4;
        written[q] = compact[k++] = data[p];
        written[q + 1] = compact[k++] = data[p + 1];
        written[q + 2] = compact[k++] = data[p + 2];
        compact[k++] = 255;
        if (rgb) {
          const r = ((j - minY) * bw + (i - minX)) * 3;
          rgb[r] = data[p]; rgb[r + 1] = data[p + 1]; rgb[r + 2] = data[p + 2];
        }
      }
    }
    const needsTransparency = count < bw * bh;
    const palette = shared || quantize(compact, needsTransparency ? colors - 1 : colors);
    const ci = applyPalette(compact, palette);
    const tIndex = palette.length;
    const index = new Uint8Array(bw * bh).fill(tIndex);
    for (let j = minY, k = 0; j <= maxY; j++) {
      for (let i = minX; i <= maxX; i++) {
        if (changed[j * w + i]) index[(j - minY) * bw + (i - minX)] = ci[k++];
      }
    }
    flush();
    pending = {
      index, w: bw, h: bh, left: x + minX, top: y + minY, delay,
      palette: needsTransparency ? [...palette, [0, 0, 0]] : palette,
      transparentIndex: needsTransparency ? tIndex : -1,
      rgb, maxError,
    };
  }

  function finish() {
    flush();
    return gif.finish();
  }

  return { setSamples, addFrame, finish };
}
