// Small MP4 muxer: H.264 video from VideoEncoder plus an audio track copied byte for
// byte from the source file (same sample description, same packets, same timing).

const text = new TextEncoder();
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function cat(parts) {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
// Box contents can be bytes, strings, arrays of byte values, or (nested) lists of those.
function flatten(p, out = []) {
  if (p instanceof Uint8Array) out.push(p);
  else if (typeof p === 'string') out.push(text.encode(p));
  else if (p.every((x) => typeof x === 'number')) out.push(new Uint8Array(p));
  else p.forEach((x) => flatten(x, out));
  return out;
}
const box = (type, ...parts) => {
  const body = cat(flatten(parts));
  return cat([new Uint8Array(u32(body.length + 8)), text.encode(type), body]);
};
const full = (type, version, flags, ...parts) => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
function table(values, width = 4) {
  const out = new Uint8Array(values.length * width);
  const dv = new DataView(out.buffer);
  values.forEach((v, i) => dv.setUint32(i * width, v));
  return out;
}
const MATRIX = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].flatMap(u32);

// Sample description for H.264 video, using the avcC record VideoEncoder hands out.
export function avcStsd(width, height, avcC) {
  return full('stsd', 0, 0, u32(1), box('avc1',
    [0, 0, 0, 0, 0, 0], u16(1), u16(0), u16(0), u32(0), u32(0), u32(0),
    u16(width), u16(height), u32(0x00480000), u32(0x00480000), u32(0), u16(1),
    new Uint8Array(32), u16(0x18), u16(0xffff),
    box('avcC', avcC)));
}

// tracks: [{ handler: 'vide' | 'soun', timescale, width?, height?, stsd (whole box),
//   samples: [{ data, duration, cts, key }] in decode order,
//   delay (seconds of nothing before the track starts), mediaTime (first media time shown) }]
export function writeMp4(tracks, movieTimescale = 1000) {
  tracks.forEach((t, i) => {
    t.id = i + 1;
    let dts = 0;
    for (const s of t.samples) { s.dts = dts; dts += s.duration; }
    t.mediaDuration = dts;
  });

  // Interleave in chunks of about half a second so players don't have to seek around.
  const chunks = [];
  for (const t of tracks) {
    let cur = null;
    t.samples.forEach((s) => {
      const time = s.dts / t.timescale;
      if (!cur || time - cur.start >= 0.5) { cur = { t, start: time, samples: [], size: 0, offset: 0 }; chunks.push(cur); }
      cur.samples.push(s);
      cur.size += s.data.length;
    });
  }
  chunks.sort((a, b) => a.start - b.start || a.t.id - b.t.id);

  const toMovie = (n, t) => Math.round((n / t.timescale) * movieTimescale);
  const trackDuration = (t) => {
    const shown = Math.max(0, t.mediaDuration - (t.mediaTime || 0));
    return Math.round((t.delay || 0) * movieTimescale) + toMovie(shown, t);
  };

  function trak(t) {
    const mine = chunks.filter((c) => c.t === t);
    const video = t.handler === 'vide';
    const dur = trackDuration(t);
    const edits = [];
    if (t.delay > 0 || t.mediaTime > 0) {
      const list = [];
      if (t.delay > 0) list.push([Math.round(t.delay * movieTimescale), -1]);
      list.push([toMovie(Math.max(0, t.mediaDuration - (t.mediaTime || 0)), t), t.mediaTime || 0]);
      edits.push(box('edts', full('elst', 0, 0, u32(list.length), list.map(([d, m]) => [...u32(d), ...u32(m), ...u16(1), ...u16(0)]))));
    }

    // Decode-time deltas, run-length coded.
    const stts = [];
    for (const s of t.samples) {
      const last = stts[stts.length - 1];
      if (last && last[1] === s.duration) last[0]++; else stts.push([1, s.duration]);
    }
    const ctts = [];
    if (t.samples.some((s) => s.cts)) {
      for (const s of t.samples) {
        const last = ctts[ctts.length - 1];
        if (last && last[1] === s.cts) last[0]++; else ctts.push([1, s.cts]);
      }
    }
    const keys = [];
    t.samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
    const stsc = [];
    mine.forEach((c, i) => {
      const last = stsc[stsc.length - 1];
      if (!last || last[1] !== c.samples.length) stsc.push([i + 1, c.samples.length, 1]);
    });

    const stbl = box('stbl',
      t.stsd,
      full('stts', 0, 0, u32(stts.length), table(stts.flat())),
      ctts.length ? full('ctts', 0, 0, u32(ctts.length), table(ctts.flat())) : [],
      video && keys.length < t.samples.length ? full('stss', 0, 0, u32(keys.length), table(keys)) : [],
      full('stsc', 0, 0, u32(stsc.length), table(stsc.flat())),
      full('stsz', 0, 0, u32(0), u32(t.samples.length), table(t.samples.map((s) => s.data.length))),
      full('stco', 0, 0, u32(mine.length), table(mine.map((c) => c.offset))));

    return box('trak',
      full('tkhd', 0, 3, u32(0), u32(0), u32(t.id), u32(0), u32(dur), u32(0), u32(0),
        u16(0), u16(0), u16(video ? 0 : 0x0100), u16(0), MATRIX,
        u32((t.width || 0) * 65536), u32((t.height || 0) * 65536)),
      edits,
      box('mdia',
        full('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(t.mediaDuration), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, u32(0), t.handler, u32(0), u32(0), u32(0), video ? 'VideoHandler\0' : 'SoundHandler\0'),
        box('minf',
          video ? full('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)) : full('smhd', 0, 0, u16(0), u16(0)),
          box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          stbl)));
  }

  const ftyp = box('ftyp', 'isom', u32(512), 'isom', 'iso2', 'avc1', 'mp41');
  const moov = () => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(movieTimescale), u32(Math.max(...tracks.map(trackDuration))),
      u32(0x00010000), u16(0x0100), u16(0), u32(0), u32(0), MATRIX, new Uint8Array(24), u32(tracks.length + 1)),
    tracks.map(trak));

  // Chunk offsets depend on the moov's size, which doesn't depend on the offsets' values.
  const start = ftyp.length + moov().length + 8;
  let pos = start;
  for (const c of chunks) { c.offset = pos; pos += c.size; }
  if (pos > 0xffffffff) throw new Error('video too large');
  const header = cat([new Uint8Array(u32(pos - start + 8)), text.encode('mdat')]);
  return cat([ftyp, moov(), header, ...chunks.flatMap((c) => c.samples.map((s) => s.data))]);
}
