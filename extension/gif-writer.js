// GIF89a writer with its own LZW compressor. The compressor has an optional lossy
// mode (same idea as gifsicle --lossy): when the next pixel's exact color doesn't
// continue the current dictionary string but a close-enough color does, it uses that
// one, so strings get longer and the file gets smaller.

class Bytes {
  constructor() { this.buf = new Uint8Array(1 << 20); this.n = 0; }
  ensure(k) {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const b = new Uint8Array(size);
    b.set(this.buf.subarray(0, this.n));
    this.buf = b;
  }
  byte(v) { this.ensure(1); this.buf[this.n++] = v; }
  u16(v) { this.ensure(2); this.buf[this.n++] = v & 255; this.buf[this.n++] = (v >> 8) & 255; }
  str(s) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  result() { return this.buf.slice(0, this.n); }
}

const MAX_CODE = 4096;
// Exact-match table shared across frames: key = prefix * 256 + suffix.
const table = new Int16Array(MAX_CODE * 256);
const stamp = new Uint16Array(MAX_CODE * 256);
let generation = 0;
// Trie links for the lossy search: children of each code.
const firstChild = new Int16Array(MAX_CODE);
const nextSibling = new Int16Array(MAX_CODE);
const suffix = new Uint8Array(MAX_CODE);

// indices: palette index per pixel. rgb: source color per pixel (3 bytes each), used
// only in lossy mode. maxError: largest allowed squared RGB distance (0 = lossless).
// noLossyIndex: an index that must match exactly (the transparent one), or -1.
function lzw(out, indices, width, minCodeSize, palette, rgb, maxError, noLossyIndex) {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let codeSize = minCodeSize + 1, next = eoi + 1;
  let bits = 0, nbits = 0;
  const block = new Uint8Array(255);
  let bn = 0;
  const flushBlock = () => { out.byte(bn); out.ensure(bn); out.buf.set(block.subarray(0, bn), out.n); out.n += bn; bn = 0; };
  const emit = (code) => {
    bits |= code << nbits;
    nbits += codeSize;
    while (nbits >= 8) {
      block[bn++] = bits & 255;
      if (bn === 255) flushBlock();
      bits >>>= 8;
      nbits -= 8;
    }
  };
  const reset = () => {
    if (++generation === 65536) { stamp.fill(0); generation = 1; }
    firstChild.fill(-1, 0, clear);
    next = eoi + 1;
    codeSize = minCodeSize + 1;
  };

  out.byte(minCodeSize);
  reset();
  emit(clear);
  let cur = indices[0];
  const n = indices.length;
  const lossy = maxError > 0;
  // Per-channel cap on how far a substitute may be from the real pixel. A Euclidean
  // limit alone lets one channel swing a long way, which shows up as hue speckles.
  const maxChannel = Math.sqrt(maxError / 3) * 0.8;
  // Color error carried from the previous pixel (error diffusion), so substitutions
  // average out instead of smearing the image toward one color.
  let er = 0, eg = 0, eb = 0;
  const carry = (i, s) => {
    if (s === noLossyIndex || (i % width) === width - 1) { er = eg = eb = 0; return; }
    const p = palette[s];
    er = (tr - p[0]) * 0.75; eg = (tg - p[1]) * 0.75; eb = (tb - p[2]) * 0.75;
  };
  let tr = 0, tg = 0, tb = 0;
  if (lossy) { tr = rgb[0]; tg = rgb[1]; tb = rgb[2]; carry(0, indices[0]); }
  for (let i = 1; i < n; i++) {
    const k = indices[i];
    const key = (cur << 8) | k;
    if (lossy && k !== noLossyIndex) {
      tr = rgb[i * 3] + er; tg = rgb[i * 3 + 1] + eg; tb = rgb[i * 3 + 2] + eb;
      // The exact color continues the string: take it.
      if (stamp[key] === generation) { cur = table[key]; carry(i, k); continue; }
      // Otherwise, the child of the current string whose color is closest to the
      // target (pixel + carried error), if it's within the allowed error.
      // It also has to be close to the actual pixel, or the carried error can pull in
      // off-color speckles.
      const r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      let best = -1, bestErr = maxError;
      for (let c = firstChild[cur]; c >= 0; c = nextSibling[c]) {
        const s = suffix[c];
        if (s === noLossyIndex) continue;
        const p = palette[s];
        const dr = p[0] - tr, dg = p[1] - tg, db = p[2] - tb;
        const e = dr * dr + dg * dg + db * db;
        if (e > bestErr) continue;
        if (Math.abs(p[0] - r) > maxChannel || Math.abs(p[1] - g) > maxChannel || Math.abs(p[2] - b) > maxChannel) continue;
        bestErr = e; best = c;
      }
      if (best >= 0) { cur = best; carry(i, suffix[best]); continue; }
      carry(i, k);
    } else {
      er = eg = eb = 0;
      if (stamp[key] === generation) { cur = table[key]; continue; }
    }
    emit(cur);
    if (next === MAX_CODE) {
      emit(clear);
      reset();
    } else {
      if (next >= 1 << codeSize) codeSize++;
      table[key] = next;
      stamp[key] = generation;
      suffix[next] = k;
      firstChild[next] = -1;
      nextSibling[next] = firstChild[cur];
      firstChild[cur] = next;
      next++;
    }
    cur = k;
  }
  emit(cur);
  emit(eoi);
  if (nbits > 0) { block[bn++] = bits & 255; if (bn === 255) flushBlock(); }
  if (bn > 0) flushBlock();
  out.byte(0);
}

export function createGifWriter(width, height) {
  const out = new Bytes();
  out.str('GIF89a');
  out.u16(width);
  out.u16(height);
  out.byte(0x70); // no global color table; every frame has its own
  out.byte(0);
  out.byte(0);
  // Loop forever
  out.byte(0x21); out.byte(0xff); out.byte(11); out.str('NETSCAPE2.0');
  out.byte(3); out.byte(1); out.u16(0); out.byte(0);

  return {
    // frame: { index, w, h, left, top, palette, delay (cs), transparentIndex (-1 = none),
    //          rgb, maxError }
    frame(f) {
      const t = f.transparentIndex >= 0;
      out.byte(0x21); out.byte(0xf9); out.byte(4);
      out.byte((1 << 2) | (t ? 1 : 0)); // dispose: leave in place
      out.u16(f.delay);
      out.byte(t ? f.transparentIndex : 0);
      out.byte(0);

      const sizeBits = Math.max(1, Math.ceil(Math.log2(f.palette.length)));
      out.byte(0x2c);
      out.u16(f.left); out.u16(f.top); out.u16(f.w); out.u16(f.h);
      out.byte(0x80 | (sizeBits - 1));
      for (let i = 0; i < 1 << sizeBits; i++) {
        const c = f.palette[i] || [0, 0, 0];
        out.byte(c[0]); out.byte(c[1]); out.byte(c[2]);
      }
      lzw(out, f.index, f.w, Math.max(2, sizeBits), f.palette, f.rgb, f.maxError || 0, t ? f.transparentIndex : -1);
    },
    finish() {
      out.byte(0x3b);
      return out.result();
    },
  };
}
