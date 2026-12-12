/**
 * Independent container inspection for exported videos (MP4 / fragmented MP4 / WebM).
 * Reads the bytes directly, without any browser: track list, codecs, dimensions,
 * and per-track first timestamp and total duration, so audio/video alignment can
 * be checked at the container level.
 */
import { readFileSync } from 'node:fs';

export function inspect(path) {
  const buf = readFileSync(path);
  if (buf.length >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') return inspectMp4(buf);
  if (buf.readUInt32BE(0) === 0x1a45dfa3) return inspectWebm(buf);
  throw new Error('Unknown container');
}

/* ───────────── MP4 ───────────── */

function boxes(buf, start, end, cb) {
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(p + 8));
      header = 16;
    } else if (size === 0) size = end - p;
    if (size < header || p + size > end) break;
    cb(type, p + header, p + size);
    p += size;
  }
}

function inspectMp4(buf) {
  const tracks = new Map(); // id → { type, codec, width, height, timescale, first, total, samples }
  const trex = new Map();
  let movieDuration = null;
  let fragmented = false;

  const parseTrak = (s, e) => {
    const t = { type: null, codec: null, width: null, height: null, timescale: null, first: null, total: 0, samples: 0 };
    let id = null;
    boxes(buf, s, e, (type, bs, be) => {
      if (type === 'tkhd') {
        const v = buf[bs];
        id = buf.readUInt32BE(bs + (v === 1 ? 20 : 12));
        t.width = buf.readUInt32BE(be - 8) / 65536;
        t.height = buf.readUInt32BE(be - 4) / 65536;
      }
      if (type === 'mdia') {
        boxes(buf, bs, be, (mt, ms, me) => {
          if (mt === 'mdhd') {
            const v = buf[ms];
            t.timescale = buf.readUInt32BE(ms + (v === 1 ? 20 : 12));
            const dur = v === 1 ? Number(buf.readBigUInt64BE(ms + 24)) : buf.readUInt32BE(ms + 16);
            t.mdhdDuration = dur;
          }
          if (mt === 'hdlr') t.type = buf.toString('latin1', ms + 8, ms + 12) === 'vide' ? 'video' : buf.toString('latin1', ms + 8, ms + 12) === 'soun' ? 'audio' : 'other';
          if (mt === 'minf') {
            boxes(buf, ms, me, (nt, ns, ne) => {
              if (nt !== 'stbl') return;
              boxes(buf, ns, ne, (st, ss, se) => {
                if (st === 'stsd') t.codec = buf.toString('latin1', ss + 12, ss + 16);
                if (st === 'stts') {
                  const n = buf.readUInt32BE(ss + 4);
                  for (let i = 0; i < n; i++) {
                    const count = buf.readUInt32BE(ss + 8 + i * 8);
                    const delta = buf.readUInt32BE(ss + 12 + i * 8);
                    t.total += count * delta;
                    t.samples += count;
                  }
                  if (n) t.first = 0;
                }
              });
            });
          }
        });
      }
    });
    if (id !== null) tracks.set(id, t);
  };

  boxes(buf, 0, buf.length, (type, s, e) => {
    if (type === 'moov') {
      boxes(buf, s, e, (mt, ms, me) => {
        if (mt === 'mvhd') {
          const v = buf[ms];
          const scale = buf.readUInt32BE(ms + (v === 1 ? 20 : 12));
          const dur = v === 1 ? Number(buf.readBigUInt64BE(ms + 24)) : buf.readUInt32BE(ms + 16);
          movieDuration = scale ? dur / scale : null;
        }
        if (mt === 'trak') parseTrak(ms, me);
        if (mt === 'mvex') {
          boxes(buf, ms, me, (xt, xs) => {
            if (xt === 'trex') trex.set(buf.readUInt32BE(xs + 4), buf.readUInt32BE(xs + 12));
          });
        }
      });
    }
    if (type === 'moof') {
      fragmented = true;
      boxes(buf, s, e, (ft, fs, fe) => {
        if (ft !== 'traf') return;
        let id = null;
        let defDur = 0;
        boxes(buf, fs, fe, (tt, ts, te) => {
          if (tt === 'tfhd') {
            const flags = buf.readUInt32BE(ts) & 0xffffff;
            id = buf.readUInt32BE(ts + 4);
            let p = ts + 8;
            if (flags & 0x1) p += 8;
            if (flags & 0x2) p += 4;
            defDur = flags & 0x8 ? buf.readUInt32BE(p) : trex.get(id) || 0;
          }
          const t = tracks.get(id);
          if (!t) return;
          if (tt === 'tfdt') {
            const v = buf[ts];
            const base = v === 1 ? Number(buf.readBigUInt64BE(ts + 4)) : buf.readUInt32BE(ts + 4);
            if (t.first === null || base < t.first) t.first = base;
          }
          if (tt === 'trun') {
            const flags = buf.readUInt32BE(ts) & 0xffffff;
            const count = buf.readUInt32BE(ts + 4);
            let p = ts + 8;
            if (flags & 0x1) p += 4;
            if (flags & 0x4) p += 4;
            for (let i = 0; i < count; i++) {
              let d = defDur;
              if (flags & 0x100) {
                d = buf.readUInt32BE(p);
                p += 4;
              }
              if (flags & 0x200) p += 4;
              if (flags & 0x400) p += 4;
              if (flags & 0x800) p += 4;
              t.total += d;
              t.samples++;
            }
          }
        });
      });
    }
  });

  const out = [...tracks.values()].map((t) => ({
    type: t.type,
    codec: t.codec,
    width: t.type === 'video' ? t.width : undefined,
    height: t.type === 'video' ? t.height : undefined,
    start: t.timescale && t.first !== null ? t.first / t.timescale : null,
    duration: t.timescale ? (t.total || t.mdhdDuration || 0) / t.timescale : null,
    samples: t.samples,
  }));
  return { container: fragmented ? 'mp4 (fragmented)' : 'mp4', duration: movieDuration, tracks: out };
}

/* ───────────── WebM ───────────── */

function vint(buf, p, keepMarker = false) {
  const first = buf[p];
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && !(first & mask)) {
    mask >>= 1;
    len++;
  }
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[p + i];
    if (buf[p + i] !== 0xff) allOnes = false;
  }
  return { value, len, unknown: allOnes };
}

const uint = (buf, p, n) => {
  let v = 0;
  for (let i = 0; i < n; i++) v = v * 256 + buf[p + i];
  return v;
};

function inspectWebm(buf) {
  let scale = 1e6;
  let duration = null;
  const tracks = new Map();
  const CLUSTER = 0x1f43b675;
  const TOP = new Set([CLUSTER, 0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x114d9b74, 0x1254c367]);

  // EBML header, then Segment
  let p = 0;
  let id = vint(buf, p, true);
  let size = vint(buf, p + id.len);
  p += id.len + size.len + size.value;
  id = vint(buf, p, true);
  size = vint(buf, p + id.len);
  p += id.len + size.len;
  const segEnd = size.unknown ? buf.length : Math.min(buf.length, p + size.value);

  const walk = (start, end, depth, onEl) => {
    let q = start;
    while (q < end) {
      const eid = vint(buf, q, true);
      const esz = vint(buf, q + eid.len);
      const data = q + eid.len + esz.len;
      let stop = esz.unknown ? end : Math.min(end, data + esz.value);
      if (esz.unknown && eid.value === CLUSTER) {
        // Live clusters have unknown size: they end where the next top-level element begins.
        let r = data;
        while (r < end) {
          const cid = vint(buf, r, true);
          if (TOP.has(cid.value)) break;
          const csz = vint(buf, r + cid.len);
          r += cid.len + csz.len + csz.value;
        }
        stop = r;
      }
      onEl(eid.value, data, stop, esz.value);
      q = stop;
    }
  };

  let clusterTime = 0;
  walk(p, segEnd, 0, (eid, ds, de) => {
    if (eid === 0x1549a966) {
      walk(ds, de, 1, (cid, cs, ce, csz) => {
        if (cid === 0x2ad7b1) scale = uint(buf, cs, csz);
        if (cid === 0x4489) duration = csz === 8 ? buf.readDoubleBE(cs) : buf.readFloatBE(cs);
      });
    }
    if (eid === 0x1654ae6b) {
      walk(ds, de, 1, (cid, cs, ce) => {
        if (cid !== 0xae) return;
        const t = { number: null, type: null, codec: null, width: null, height: null, first: null, last: null, blocks: 0 };
        walk(cs, ce, 2, (tid, ts, te, tsz) => {
          if (tid === 0xd7) t.number = uint(buf, ts, tsz);
          if (tid === 0x83) t.type = uint(buf, ts, tsz) === 1 ? 'video' : uint(buf, ts, tsz) === 2 ? 'audio' : 'other';
          if (tid === 0x86) t.codec = buf.toString('latin1', ts, ts + tsz);
          if (tid === 0xe0) {
            walk(ts, te, 3, (vid, vs, ve, vsz) => {
              if (vid === 0xb0) t.width = uint(buf, vs, vsz);
              if (vid === 0xba) t.height = uint(buf, vs, vsz);
            });
          }
        });
        tracks.set(t.number, t);
      });
    }
    if (eid === CLUSTER) {
      walk(ds, de, 1, (cid, cs, ce, csz) => {
        if (cid === 0xe7) clusterTime = uint(buf, cs, csz);
        // SimpleBlock (0xa3), or a BlockGroup (0xa0) wrapping a Block (0xa1).
        if (cid === 0xa0) {
          walk(cs, ce, 2, (bid, bs) => {
            if (bid !== 0xa1) return;
            const tn = vint(buf, bs);
            const t = tracks.get(tn.value);
            if (!t) return;
            const ts = clusterTime + buf.readInt16BE(bs + tn.len);
            if (t.first === null || ts < t.first) t.first = ts;
            if (t.last === null || ts > t.last) t.last = ts;
            t.blocks++;
          });
        }
        if (cid === 0xa3) {
          const tn = vint(buf, cs);
          const rel = buf.readInt16BE(cs + tn.len);
          const t = tracks.get(tn.value);
          if (!t) return;
          const ts = clusterTime + rel;
          if (t.first === null || ts < t.first) t.first = ts;
          if (t.last === null || ts > t.last) t.last = ts;
          t.blocks++;
        }
      });
    }
  });

  const toSec = (ticks) => (ticks * scale) / 1e9;
  return {
    container: 'webm',
    duration: duration !== null ? toSec(duration) : null,
    tracks: [...tracks.values()].map((t) => ({
      type: t.type,
      codec: t.codec,
      width: t.width ?? undefined,
      height: t.height ?? undefined,
      start: t.first !== null ? toSec(t.first) : null,
      // last block timestamp (block durations aren't stored in SimpleBlocks)
      duration: t.last !== null ? toSec(t.last - t.first) : null,
      samples: t.blocks,
    })),
  };
}
