// Turns the screenshots + decoded GIF videos into frames at a given output scale.

// segments: [{ bitmap, view: {top,left,width,vw}, from, to }] where from/to are the
// CSS px rows of the tweet that this screenshot covers.
export function buildBase(segments, info, scale) {
  const W = Math.round(info.width * scale), H = Math.round(info.height * scale);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  for (const seg of segments) {
    const k = seg.bitmap.width / seg.view.vw; // screenshot px per CSS px
    const dy0 = Math.round(seg.from * scale), dy1 = Math.round(seg.to * scale);
    ctx.drawImage(
      seg.bitmap,
      seg.view.left * k, (seg.view.top + seg.from) * k, seg.view.width * k, (seg.to - seg.from) * k,
      0, dy0, W, dy1 - dy0,
    );
  }
  return canvas;
}

// Where the video's pixels land inside its element, following object-fit/object-position.
export function contentRect(m, vw, vh) {
  const { x, y, w, h } = m.rect;
  if (!vw || !vh) return { x, y, w, h };
  let s;
  switch (m.fit) {
    case 'fill': return { x, y, w, h };
    case 'contain': s = Math.min(w / vw, h / vh); break;
    case 'none': s = 1; break;
    case 'scale-down': s = Math.min(1, w / vw, h / vh); break;
    default: s = Math.max(w / vw, h / vh); // cover
  }
  const cw = vw * s, ch = vh * s;
  const [px, py] = (m.position || '50% 50%').split(/\s+/);
  const off = (v, free) => (v && v.endsWith('%') ? (parseFloat(v) / 100) * free : parseFloat(v) || free / 2);
  return { x: x + off(px, w - cw), y: y + off(py, h - ch), w: cw, h: ch };
}

export function drawMedia(ctx, m, bitmap, scale) {
  const v = m.visible;
  if (v.w <= 0 || v.h <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(v.x * scale, v.y * scale, v.w * scale, v.h * scale);
  ctx.clip();
  if (m.round) {
    const r = m.round;
    ctx.beginPath();
    ctx.roundRect(r.x * scale, r.y * scale, r.w * scale, r.h * scale, r.radii.map((n) => n * scale));
    ctx.clip();
  }
  // ImageBitmaps have width/height; VideoFrames have displayWidth/displayHeight.
  const c = contentRect(m, bitmap.displayWidth || bitmap.width, bitmap.displayHeight || bitmap.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, c.x * scale, c.y * scale, c.w * scale, c.h * scale);
  ctx.restore();
}

// Integer pixel rect (at output scale) covering every GIF, which is all that changes.
export function changingRegion(info, scale, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const m of info.media) {
    const v = m.visible;
    if (v.w <= 0 || v.h <= 0) continue;
    x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y);
    x1 = Math.max(x1, v.x + v.w); y1 = Math.max(y1, v.y + v.h);
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: W, h: H };
  const x = Math.max(0, Math.floor(x0 * scale) - 1), y = Math.max(0, Math.floor(y0 * scale) - 1);
  const xe = Math.min(W, Math.ceil(x1 * scale) + 1), ye = Math.min(H, Math.ceil(y1 * scale) + 1);
  return { x, y, w: xe - x, h: ye - y };
}

// The frame of a clip showing at time t (looping).
function frameAt(clip, t) {
  const f = clip.frames;
  t %= clip.duration;
  let lo = 0, hi = f.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (f[mid].t <= t + 1e-9) lo = mid; else hi = mid - 1;
  }
  return f[lo].bitmap;
}

// Renders every frame and hands it to `emit(rgba, x, y, w, h, delayCs, index, total)`.
// Frames and their timing come straight from the source video (the longest clip if
// there's more than one). The first frame is the full image; the rest are just the
// region where the GIFs are.
export async function renderFrames({ base, info, clips, scale, emit, samples, cancelled }) {
  const W = base.width, H = base.height;
  const master = clips.reduce((a, b) => (b.duration > a.duration ? b : a));
  const total = master.frames.length;
  const region = changingRegion(info, scale, W, H);
  const full = new OffscreenCanvas(W, H);
  const fctx = full.getContext('2d', { willReadFrequently: true });
  const part = new OffscreenCanvas(region.w, region.h);
  const pctx = part.getContext('2d', { willReadFrequently: true });
  const drawAll = (ctx, t) => info.media.forEach((m, k) => drawMedia(ctx, m, frameAt(clips[k], t), scale));
  const drawPart = (t) => {
    pctx.setTransform(1, 0, 0, 1, -region.x, -region.y);
    pctx.drawImage(base, 0, 0);
    drawAll(pctx, t);
    pctx.setTransform(1, 0, 0, 1, 0, 0);
    return pctx.getImageData(0, 0, region.w, region.h).data;
  };

  // A spread of frames for building the shared color palette.
  if (samples) {
    const K = Math.min(8, total), len = region.w * region.h * 4;
    const buf = new Uint8Array(K * len);
    for (let k = 0; k < K; k++) buf.set(drawPart(master.frames[Math.floor((k * total) / K)].t), k * len);
    await samples(buf);
  }

  let first = true;
  for (let i = 0; i < total; i++) {
    if (cancelled()) return;
    const { t, d } = master.frames[i];
    const delay = gifDelay(t, d);
    if (delay <= 0) continue;
    if (first) {
      first = false;
      fctx.drawImage(base, 0, 0);
      drawAll(fctx, t);
      await emit(fctx.getImageData(0, 0, W, H).data, 0, 0, W, H, delay, i, total);
    } else {
      await emit(drawPart(t), region.x, region.y, region.w, region.h, delay, i, total);
    }
  }
}

// GIF delays are in 1/100 s. Rounding each frame's start and end times (not its duration)
// keeps the total length exact; a frame shorter than that rounds to 0 and is dropped.
export const gifDelay = (t, d) => Math.round((t + d) * 100) - Math.round(t * 100);
