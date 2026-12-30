// A small MP4 writer: one H.264 track and, if there is sound, one AAC or Opus track.

const enc = new TextEncoder();
const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n) => [(n >>> 8) & 255, n & 255];
const zeros = (n) => new Array(n).fill(0);

function join(parts) {
  const flat = parts.map((p) => (p instanceof Uint8Array ? p : typeof p === 'string' ? enc.encode(p) : Uint8Array.from(p)));
  const out = new Uint8Array(flat.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of flat) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
function box(type, ...parts) {
  const b = join(parts);
  return join([u32(b.length + 8), type, b]);
}
const full = (type, version, flags, ...parts) => box(type, [version, ...u32(flags).slice(1)], ...parts);
const table = (type, rows, flat) => full(type, 0, 0, u32(rows), Uint8Array.from(flat));
const MATRIX = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);

function esds(asc) {
  const d = (tag, body) => [tag, 0x80, 0x80, 0x80, body.length, ...body];
  return full('esds', 0, 0, d(3, [0, 1, 0, ...d(4, [0x40, 0x15, 0, 0, 0, ...u32(192000), ...u32(160000), ...d(5, [...asc])]), ...d(6, [2])]));
}
function dops(head, channels) {
  // "OpusHead" stores numbers little-endian, the MP4 box big-endian.
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength), ok = head.length >= 19;
  return box('dOps', [0, channels, ...u16(ok ? v.getUint16(10, true) : 312), ...u32(ok ? v.getUint32(12, true) : 48000), 0, 0, 0]);
}

/**
 * samples: [{ data: Uint8Array, dur, key }], `dur` in the track's timescale.
 * video: { width, height, avcC, samples, timescale }; audio: { codec: 'aac' | 'opus', rate, channels, config, samples } or null.
 */
export function writeMp4(video, audio) {
  const tracks = [{ ...video, kind: 'vide' }, ...(audio?.samples.length ? [{ ...audio, kind: 'soun', timescale: audio.rate }] : [])];
  const ftyp = box('ftyp', 'isom', u32(512), 'isomiso2avc1mp41');
  const TS = 1000;
  const total = (t) => t.samples.reduce((n, s) => n + s.dur, 0);
  const ms = (t) => Math.round((total(t) / t.timescale) * TS);

  const moov = (offsets) => box('moov',
    full('mvhd', 0, 0, zeros(8), u32(TS), u32(Math.max(...tracks.map(ms))), u32(0x10000), [1, 0], zeros(10), MATRIX, zeros(24), u32(tracks.length + 1)),
    ...tracks.map((t, n) => {
      const vid = t.kind === 'vide';
      const stts = [];
      for (const s of t.samples) {
        const l = stts[stts.length - 1];
        if (l && l[1] === s.dur) l[0]++;
        else stts.push([1, s.dur]);
      }
      const keys = t.samples.flatMap((s, i) => (s.key ? [i + 1] : []));
      const entry = vid
        ? box('avc1', zeros(6), u16(1), zeros(16), u16(t.width), u16(t.height), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), [255, 255], box('avcC', t.avcC))
        : box(t.codec === 'aac' ? 'mp4a' : 'Opus', zeros(6), u16(1), zeros(8), u16(t.channels), u16(16), zeros(4), u32(t.rate * 65536), t.codec === 'aac' ? esds(t.config) : dops(t.config, t.channels));
      return box('trak',
        full('tkhd', 0, 3, zeros(8), u32(n + 1), zeros(4), u32(ms(t)), zeros(8), zeros(4), u16(vid ? 0 : 0x100), zeros(2), MATRIX, u32(vid ? t.width * 65536 : 0), u32(vid ? t.height * 65536 : 0)),
        box('mdia',
          full('mdhd', 0, 0, zeros(8), u32(t.timescale), u32(total(t)), u16(0x55c4), zeros(2)),
          full('hdlr', 0, 0, zeros(4), t.kind, zeros(12), 'Phosphor\0'),
          box('minf',
            vid ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4)),
            box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
            box('stbl',
              full('stsd', 0, 0, u32(1), entry),
              table('stts', stts.length, stts.flatMap(([c, d]) => [...u32(c), ...u32(d)])),
              ...(vid ? [table('stss', keys.length, keys.flatMap(u32))] : []),
              table('stsc', 1, [...u32(1), ...u32(t.samples.length), ...u32(1)]), // each track is one chunk
              full('stsz', 0, 0, u32(0), u32(t.samples.length), Uint8Array.from(t.samples.flatMap((s) => u32(s.data.length)))),
              table('stco', 1, u32(offsets[n]))))));
    }));

  // The index goes first so the file plays while it downloads; its size does not depend on the offsets in it.
  const size = (t) => t.samples.reduce((n, s) => n + s.data.length, 0);
  const start = ftyp.length + moov(tracks.map(() => 0)).length + 8;
  const offsets = tracks.map((_, n) => start + tracks.slice(0, n).reduce((a, t) => a + size(t), 0));
  const body = tracks.reduce((a, t) => a + size(t), 0);
  return new Blob([ftyp, moov(offsets), join([u32(body + 8), 'mdat']), ...tracks.flatMap((t) => t.samples.map((s) => s.data))], { type: 'video/mp4' });
}
