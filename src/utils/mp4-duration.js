/**
 * MediaRecorder's MP4 output is fragmented and written live, so the movie header says
 * duration 0. Fresh players then guess a wrong length (e.g. 3.6 s for a 15 s clip) and
 * scrub badly. This fills in mvhd / tkhd / mdhd durations and adds an mvex › mehd box
 * (the fragmented-MP4 "total duration"). Only the moov box at the start of the file is
 * changed. Fragments use default-base-is-moof offsets, so growing moov is safe.
 */
function boxes(view, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = view.getUint32(p);
    const type = String.fromCharCode(view.getUint8(p + 4), view.getUint8(p + 5), view.getUint8(p + 6), view.getUint8(p + 7));
    let header = 8;
    if (size === 1) {
      size = Number(view.getBigUint64(p + 8));
      header = 16;
    } else if (size === 0) size = end - p;
    if (size < header || p + size > end) break;
    out.push({ type, start: p, data: p + header, end: p + size });
    p += size;
  }
  return out;
}

function setDuration(view, box, timescaleOffset, seconds, timescaleOverride) {
  // Layout after version/flags: v0 → c(4) m(4) [ts|id](4) …; v1 → c(8) m(8) …
  const v = view.getUint8(box.data);
  const base = box.data + 4;
  const tsPos = base + (v === 1 ? 16 : 8) + timescaleOffset;
  const timescale = timescaleOverride ?? view.getUint32(tsPos);
  const durPos = base + (v === 1 ? 16 : 8) + 4 + (timescaleOffset ? 4 : 0);
  const value = Math.round(seconds * timescale);
  if (v === 1) view.setBigUint64(durPos, BigInt(value));
  else view.setUint32(durPos, Math.min(value, 0xffffffff));
  return timescale;
}

/** @returns {Promise<Blob>} the fixed blob, or the original if the layout is unexpected. */
export async function fixMp4Duration(blob, durationMs) {
  if (!blob || !(durationMs > 0)) return blob;
  try {
    const headLength = Math.min(blob.size, 1 << 20);
    const head = new Uint8Array(await blob.slice(0, headLength).arrayBuffer());
    const view = new DataView(head.buffer);
    const top = boxes(view, 0, head.length);
    const moov = top.find((b) => b.type === 'moov');
    if (!moov) return blob;
    const seconds = durationMs / 1000;
    const inner = boxes(view, moov.data, moov.end);
    const mvhd = inner.find((b) => b.type === 'mvhd');
    if (!mvhd) return blob;
    // mvhd: timescale directly after creation/modification times.
    const movieScale = setDuration(view, mvhd, 0, seconds);

    for (const trak of inner.filter((b) => b.type === 'trak')) {
      const parts = boxes(view, trak.data, trak.end);
      const tkhd = parts.find((b) => b.type === 'tkhd');
      // tkhd: track_ID (4) + reserved (4) sit where the timescale would be; duration uses the movie timescale.
      if (tkhd) {
        const v = view.getUint8(tkhd.data);
        const durPos = tkhd.data + 4 + (v === 1 ? 16 : 8) + 8;
        const value = Math.round(seconds * movieScale);
        if (v === 1) view.setBigUint64(durPos, BigInt(value));
        else view.setUint32(durPos, Math.min(value, 0xffffffff));
      }
      const mdia = parts.find((b) => b.type === 'mdia');
      const mdhd = mdia && boxes(view, mdia.data, mdia.end).find((b) => b.type === 'mdhd');
      if (mdhd) setDuration(view, mdhd, 0, seconds);
    }

    const mvex = inner.find((b) => b.type === 'mvex');
    if (!mvex) return new Blob([head, blob.slice(headLength)], { type: blob.type });
    const existing = boxes(view, mvex.data, mvex.end).find((b) => b.type === 'mehd');
    const fragmentDuration = Math.round(seconds * movieScale);
    if (existing) {
      const v = view.getUint8(existing.data);
      if (v === 1) view.setBigUint64(existing.data + 4, BigInt(fragmentDuration));
      else view.setUint32(existing.data + 4, fragmentDuration);
      return new Blob([head, blob.slice(headLength)], { type: blob.type });
    }

    // Insert mehd (version 1, 64-bit duration) as mvex's first child; grow mvex and moov.
    const mehd = new Uint8Array(20);
    const mv = new DataView(mehd.buffer);
    mv.setUint32(0, 20);
    mehd.set([0x6d, 0x65, 0x68, 0x64], 4); // 'mehd'
    mv.setUint32(8, 0x01000000); // version 1, flags 0
    mv.setBigUint64(12, BigInt(fragmentDuration));
    if (view.getUint32(moov.start) === 1 || view.getUint32(mvex.start) === 1) return blob; // 64-bit sizes: not expected here
    view.setUint32(moov.start, view.getUint32(moov.start) + 20);
    view.setUint32(mvex.start, view.getUint32(mvex.start) + 20);
    return new Blob([head.subarray(0, mvex.data), mehd, head.subarray(mvex.data), blob.slice(headLength)], { type: blob.type });
  } catch {
    return blob;
  }
}
