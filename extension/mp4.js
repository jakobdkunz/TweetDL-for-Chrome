// MP4 reading: sample tables for the video and audio tracks (regular or fragmented
// files) and WebCodecs decoding. Timestamps come straight from the file, so output
// timing matches the original frame for frame.

function boxes(view, start, end) {
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    let size = view.getUint32(o);
    const type = fourcc(view, o + 4);
    let header = 8;
    if (size === 1) { size = Number(view.getBigUint64(o + 8)); header = 16; }
    else if (size === 0) size = end - o;
    if (size < header) break;
    out.push({ type, start: o, body: o + header, end: Math.min(o + size, end) });
    o += size;
  }
  return out;
}
const fourcc = (view, o) => String.fromCharCode(view.getUint8(o), view.getUint8(o + 1), view.getUint8(o + 2), view.getUint8(o + 3));
const child = (view, box, type) => box && boxes(view, box.body, box.end).find((b) => b.type === type);
const children = (view, box, type) => (box ? boxes(view, box.body, box.end).filter((b) => b.type === type) : []);
const path = (view, box, ...types) => types.reduce((b, t) => b && child(view, b, t), box);

function readTrack(view, buffer, trak) {
  const tkhd = child(view, trak, 'tkhd');
  const id = view.getUint32(tkhd.body + (view.getUint8(tkhd.body) === 1 ? 20 : 12));
  const hdlr = path(view, trak, 'mdia', 'hdlr');
  const handler = hdlr ? fourcc(view, hdlr.body + 8) : '';
  const mdhd = path(view, trak, 'mdia', 'mdhd');
  const timescale = view.getUint32(mdhd.body + (view.getUint8(mdhd.body) === 1 ? 20 : 12));
  const stbl = path(view, trak, 'mdia', 'minf', 'stbl');
  const get = (t) => child(view, stbl, t);

  const stsd = get('stsd');
  const entry = stsd && boxes(view, stsd.body + 8, stsd.end)[0];
  const t = {
    id, handler, timescale, entryType: entry ? entry.type : '',
    // The whole sample description box, so audio can be copied into a new file untouched.
    stsd: stsd ? new Uint8Array(buffer.slice(stsd.start, stsd.end)) : null,
    sizes: [], offsets: [], dts: [], durs: [], cts: [], keys: [], edits: [],
  };
  if (handler === 'vide' && entry && /^avc[13]$/.test(entry.type)) {
    t.width = view.getUint16(entry.body + 24);
    t.height = view.getUint16(entry.body + 26);
    const avcC = boxes(view, entry.body + 78, entry.end).find((b) => b.type === 'avcC');
    if (avcC) {
      t.description = new Uint8Array(buffer.slice(avcC.body, avcC.end));
      const hex = (n) => n.toString(16).padStart(2, '0');
      t.codec = `avc1.${hex(t.description[1])}${hex(t.description[2])}${hex(t.description[3])}`;
    }
  }

  // Sample tables (empty in fragmented files; those samples come from the moofs).
  const stsz = get('stsz');
  const count = stsz ? view.getUint32(stsz.body + 8) : 0;
  if (count) {
    const fixed = view.getUint32(stsz.body + 4);
    for (let i = 0; i < count; i++) t.sizes.push(fixed || view.getUint32(stsz.body + 12 + i * 4));

    const co = get('stco') || get('co64');
    const is64 = co.type === 'co64';
    const chunkCount = view.getUint32(co.body + 4);
    const stsc = get('stsc');
    const runs = [];
    for (let i = 0, n = view.getUint32(stsc.body + 4); i < n; i++) {
      runs.push({ first: view.getUint32(stsc.body + 8 + i * 12), per: view.getUint32(stsc.body + 12 + i * 12) });
    }
    for (let c = 0, s = 0, r = 0; c < chunkCount && s < count; c++) {
      while (r + 1 < runs.length && runs[r + 1].first <= c + 1) r++;
      let off = is64 ? Number(view.getBigUint64(co.body + 8 + c * 8)) : view.getUint32(co.body + 8 + c * 4);
      for (let k = 0; k < runs[r].per && s < count; k++, s++) { t.offsets.push(off); off += t.sizes[s]; }
    }

    const stts = get('stts');
    for (let i = 0, n = view.getUint32(stts.body + 4), time = 0; i < n; i++) {
      const c = view.getUint32(stts.body + 8 + i * 8), d = view.getUint32(stts.body + 12 + i * 8);
      for (let k = 0; k < c; k++) { t.dts.push(time); t.durs.push(d); time += d; }
    }
    t.cts = new Array(count).fill(0);
    const ctts = get('ctts');
    if (ctts) {
      for (let i = 0, n = view.getUint32(ctts.body + 4), s = 0; i < n; i++) {
        const c = view.getUint32(ctts.body + 8 + i * 8), off = view.getInt32(ctts.body + 12 + i * 8);
        for (let k = 0; k < c && s < count; k++) t.cts[s++] = off;
      }
    }
    const stss = get('stss');
    if (stss) {
      t.keys = new Array(count).fill(false);
      for (let i = 0, n = view.getUint32(stss.body + 4); i < n; i++) t.keys[view.getUint32(stss.body + 8 + i * 4) - 1] = true;
    } else {
      t.keys = new Array(count).fill(true);
    }
  }

  const elst = path(view, trak, 'edts', 'elst');
  if (elst) {
    const v1 = view.getUint8(elst.body) === 1;
    for (let i = 0, n = view.getUint32(elst.body + 4), o = elst.body + 8; i < n; i++, o += v1 ? 20 : 12) {
      t.edits.push(v1
        ? { dur: Number(view.getBigUint64(o)), mediaTime: Number(view.getBigInt64(o + 8)) }
        : { dur: view.getUint32(o), mediaTime: view.getInt32(o + 4) });
    }
  }
  return t;
}

// Fragmented MP4: samples are listed in moof/traf/trun boxes after the moov.
function readFragments(view, top, moov, tracks) {
  const trex = new Map();
  for (const tx of children(view, child(view, moov, 'mvex'), 'trex')) {
    trex.set(view.getUint32(tx.body + 4), {
      dur: view.getUint32(tx.body + 12), size: view.getUint32(tx.body + 16), flags: view.getUint32(tx.body + 20),
    });
  }
  const next = new Map();
  for (const moof of top.filter((b) => b.type === 'moof')) {
    for (const traf of children(view, moof, 'traf')) {
      const tfhd = child(view, traf, 'tfhd');
      const flags = view.getUint32(tfhd.body) & 0xffffff;
      const t = tracks.find((x) => x.id === view.getUint32(tfhd.body + 4));
      if (!t) continue;
      const ex = trex.get(t.id) || { dur: 0, size: 0, flags: 0 };
      let o = tfhd.body + 8, base = moof.start;
      let dDur = ex.dur, dSize = ex.size, dFlags = ex.flags;
      if (flags & 0x1) { base = Number(view.getBigUint64(o)); o += 8; }
      if (flags & 0x2) o += 4;
      if (flags & 0x8) { dDur = view.getUint32(o); o += 4; }
      if (flags & 0x10) { dSize = view.getUint32(o); o += 4; }
      if (flags & 0x20) { dFlags = view.getUint32(o); o += 4; }
      const tfdt = child(view, traf, 'tfdt');
      let time = tfdt
        ? (view.getUint8(tfdt.body) === 1 ? Number(view.getBigUint64(tfdt.body + 4)) : view.getUint32(tfdt.body + 4))
        : next.get(t.id) || 0;
      let pos = base;
      for (const trun of children(view, traf, 'trun')) {
        const v = view.getUint8(trun.body), tf = view.getUint32(trun.body) & 0xffffff;
        const n = view.getUint32(trun.body + 4);
        let p = trun.body + 8;
        if (tf & 0x1) { pos = base + view.getInt32(p); p += 4; }
        let first = null;
        if (tf & 0x4) { first = view.getUint32(p); p += 4; }
        for (let i = 0; i < n; i++) {
          let dur = dDur, size = dSize, fl = i === 0 && first != null ? first : dFlags, c = 0;
          if (tf & 0x100) { dur = view.getUint32(p); p += 4; }
          if (tf & 0x200) { size = view.getUint32(p); p += 4; }
          if (tf & 0x400) { fl = view.getUint32(p); p += 4; }
          if (tf & 0x800) { c = v ? view.getInt32(p) : view.getUint32(p); p += 4; }
          t.sizes.push(size); t.offsets.push(pos); t.dts.push(time); t.durs.push(dur); t.cts.push(c);
          t.keys.push(!(fl & 0x10000));
          pos += size; time += dur;
        }
      }
      next.set(t.id, time);
    }
  }
}

// Presentation times with the edit list applied: 0 is the track's first frame.
// `delay` is an initial gap (empty edit) in seconds and `mediaTime` the media time
// that plays first; both are kept so audio can be copied with the same timing.
// Without an edit list the first frame can still start late (B-frame delay); `lead`
// is that gap in seconds, so video and audio stay in sync.
function finish(t, movieTimescale) {
  let delay = 0, mediaTime = null;
  for (const e of t.edits) {
    if (e.mediaTime < 0) { if (mediaTime == null) delay += e.dur; } else { mediaTime = e.mediaTime; break; }
  }
  const pts = t.dts.map((d, i) => d + t.cts[i]);
  const minPts = pts.length ? Math.min(...pts) : 0;
  const zero = mediaTime == null ? minPts : mediaTime;
  t.lead = mediaTime == null ? minPts / t.timescale : 0;
  t.delay = delay / movieTimescale;
  t.mediaTime = mediaTime == null ? 0 : mediaTime;
  const start = Math.round(t.delay * t.timescale);
  t.samples = t.sizes.map((size, i) => ({
    offset: t.offsets[i], size, dts: t.dts[i], pts: pts[i] - zero + start, duration: t.durs[i], key: t.keys[i],
  }));
  // Where the last frame ends, on the same clock as `pts`.
  t.end = t.durs.reduce((a, b) => a + b, 0) + minPts - zero + start;
  t.duration = t.end / t.timescale;
  return t;
}

export function parseMp4(buffer) {
  const view = new DataView(buffer);
  const top = boxes(view, 0, buffer.byteLength);
  const moov = top.find((b) => b.type === 'moov');
  if (!moov) throw new Error('not an mp4 (no moov box)');
  const mvhd = child(view, moov, 'mvhd');
  const movieTimescale = view.getUint32(mvhd.body + (view.getUint8(mvhd.body) === 1 ? 20 : 12));
  const tracks = children(view, moov, 'trak').map((trak) => readTrack(view, buffer, trak));
  if (child(view, moov, 'mvex')) readFragments(view, top, moov, tracks);
  tracks.forEach((t) => finish(t, movieTimescale));

  const video = tracks.find((t) => t.handler === 'vide' && t.samples.length);
  if (!video) throw new Error('no video track');
  if (!video.codec) throw new Error(`unsupported video codec ${video.entryType}`);
  const audio = tracks.find((t) => t.handler === 'soun' && t.samples.length && t.stsd) || null;
  return { movieTimescale, video, audio };
}

const decoderConfig = (v) => ({ codec: v.codec, description: v.description, codedWidth: v.width, codedHeight: v.height });

// Decodes every frame up front. Fine for GIFs (short, small); videos use FrameStream.
// Returns { frames: [{ t, d, bitmap }], duration } in seconds, in presentation order.
export async function decodeMp4(buffer) {
  const mp4 = parseMp4(buffer);
  const v = mp4.video;
  const config = decoderConfig(v);
  const support = await VideoDecoder.isConfigSupported(config);
  if (!support.supported) throw new Error(`this browser can't decode ${v.codec}`);
  const pending = [];
  let failure = null;
  const decoder = new VideoDecoder({
    output: (frame) => {
      const ts = frame.timestamp;
      pending.push(createImageBitmap(frame).then((bitmap) => ({ ts, bitmap })).finally(() => frame.close()));
    },
    error: (e) => { failure = e; },
  });
  const us = (n) => Math.round((n * 1e6) / v.timescale);
  try {
    decoder.configure(config);
    for (const s of v.samples) {
      decoder.decode(new EncodedVideoChunk({
        type: s.key ? 'key' : 'delta', timestamp: us(s.pts), duration: us(s.duration),
        data: new Uint8Array(buffer, s.offset, s.size),
      }));
    }
    await decoder.flush();
  } catch (e) {
    failure = failure || e;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  const settled = await Promise.allSettled(pending);
  if (failure || settled.some((r) => r.status === 'rejected')) {
    for (const r of settled) if (r.status === 'fulfilled') r.value.bitmap.close();
    throw failure || settled.find((r) => r.status === 'rejected').reason;
  }

  // Back to the file's own time units (exact: the µs round trip is lossless for timescales up to 1e6).
  const out = settled.map((r) => r.value)
    .map(({ ts, bitmap }) => ({ p: Math.round((ts * v.timescale) / 1e6), bitmap }))
    .sort((a, b) => a.p - b.p);
  const frames = [];
  out.forEach(({ p, bitmap }, i) => {
    if (p < 0) { bitmap.close(); return; } // pre-roll cut by the edit list
    const next = out[i + 1];
    const d = next ? next.p - p : v.end - p > 0 ? v.end - p : v.samples[v.samples.length - 1].duration;
    frames.push({ t: p / v.timescale, d: d / v.timescale, bitmap });
  });
  if (!frames.length) throw new Error('the video has no frames');
  const last = frames[frames.length - 1];
  return { frames, duration: last.t + last.d, width: frames[0].bitmap.width, height: frames[0].bitmap.height };
}

// decodeMp4 for several files. If any fails, the ones that worked are closed again.
export async function decodeClips(buffers) {
  const settled = await Promise.allSettled(buffers.map(decodeMp4));
  const failed = settled.find((r) => r.status === 'rejected');
  if (!failed) return settled.map((r) => r.value);
  for (const r of settled) if (r.status === 'fulfilled') r.value.frames.forEach((f) => f.bitmap.close());
  throw failed.reason;
}

// Decodes a video track a few frames at a time, so long videos don't sit in memory.
// next() walks every frame in order and hands it over: the caller closes it.
// frameAt(t) gives the frame showing at time t, which still belongs to the stream.
export class FrameStream {
  constructor(buffer, track, { loop = false } = {}) {
    this.buffer = buffer;
    this.track = track;
    this.loop = loop;
    this.ready = [];
    this.waiters = [];
    this.cur = null;
    this.peek = null;
  }

  async start() {
    const config = decoderConfig(this.track);
    const support = await VideoDecoder.isConfigSupported(config);
    if (!support.supported) throw new Error(`this browser can't decode ${this.track.codec}`);
    this.reset();
  }

  reset() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    for (const r of this.ready) r.frame.close();
    this.ready = [];
    this.i = 0;
    this.flushing = null;
    this.flushed = false;
    this.error = null;
    const ts = this.track.timescale;
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (decoder !== this.decoder) { frame.close(); return; }
        const p = Math.round((frame.timestamp * ts) / 1e6);
        if (p < 0) frame.close(); // pre-roll cut by the edit list
        else this.ready.push({ p, frame });
        this.wake();
      },
      error: (e) => { this.error = e; this.wake(); },
    });
    this.decoder = decoder;
    decoder.ondequeue = () => this.feed();
    decoder.configure(decoderConfig(this.track));
  }

  wake() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((r) => r());
  }

  feed() {
    const d = this.decoder, s = this.track.samples, ts = this.track.timescale;
    if (d.state !== 'configured') return;
    const us = (n) => Math.round((n * 1e6) / ts);
    while (this.i < s.length && d.decodeQueueSize + this.ready.length < 6) {
      const x = s[this.i++];
      d.decode(new EncodedVideoChunk({
        type: x.key ? 'key' : 'delta', timestamp: us(x.pts), duration: us(x.duration),
        data: new Uint8Array(this.buffer, x.offset, x.size),
      }));
    }
    if (this.i >= s.length && !this.flushing) {
      this.flushing = d.flush().then(
        () => { if (d === this.decoder) { this.flushed = true; this.wake(); } },
        (e) => { if (d === this.decoder) { this.error = e; this.wake(); } },
      );
    }
  }

  // Next frame in presentation order ({ p: time in track units, frame }) or null at the end.
  async next() {
    for (;;) {
      if (this.error) throw this.error;
      if (this.ready.length) {
        const r = this.ready.shift();
        this.feed();
        return r;
      }
      if (this.flushed) return null;
      this.feed();
      await new Promise((r) => this.waiters.push(r));
    }
  }

  // The frame on screen at `t` seconds (looping if asked; otherwise holds the last frame).
  async frameAt(t) {
    let T = t * this.track.timescale + 1e-6;
    if (this.loop && this.track.end > 0) {
      T %= this.track.end;
      if (this.cur && T < this.cur.p - 1e-6) {
        this.cur.frame.close();
        if (this.peek) this.peek.frame.close();
        this.cur = this.peek = null;
        this.reset();
      }
    }
    if (!this.cur) this.cur = await this.next();
    if (!this.cur) return null;
    for (;;) {
      if (!this.peek) this.peek = await this.next();
      if (!this.peek || this.peek.p > T) break;
      this.cur.frame.close();
      this.cur = this.peek;
      this.peek = null;
    }
    return this.cur.frame;
  }

  close() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    for (const r of this.ready) r.frame.close();
    if (this.cur) this.cur.frame.close();
    if (this.peek) this.peek.frame.close();
    this.ready = [];
    this.cur = this.peek = null;
  }
}
