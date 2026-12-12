/**
 * MediaRecorder writes WebM as a live stream: the Segment › Info element has no
 * Duration, so players show "Infinity" and seeking is unreliable. This inserts
 * (or overwrites) Info › Duration so the exported file behaves like a normal video.
 * Only the first ~64 KB are touched; the media data is passed through untouched.
 */
const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, INFO: 0x1549a966, DURATION: 0x4489, TIMECODE_SCALE: 0x2ad7b1 };

function readVint(bytes, pos, keepMarker) {
  const first = bytes[pos];
  if (first === undefined) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    mask >>= 1;
    length++;
  }
  if (length > 8 || pos + length > bytes.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let unknown = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[pos + i];
    if (bytes[pos + i] !== 0xff) unknown = false;
  }
  return { value, length, unknown };
}

function writeSize(size, length) {
  const out = new Uint8Array(length);
  let v = size;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = v % 256;
    v = Math.floor(v / 256);
  }
  out[0] |= 0x80 >> (length - 1);
  return out;
}

function readUint(bytes, pos, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + bytes[pos + i];
  return v;
}

/** @returns {Promise<Blob>} the fixed blob, or the original if the layout is unexpected. */
export async function fixWebmDuration(blob, durationMs) {
  if (!blob || !(durationMs > 0)) return blob;
  const headLength = Math.min(blob.size, 65536);
  const head = new Uint8Array(await blob.slice(0, headLength).arrayBuffer());

  // EBML header
  let pos = 0;
  const ebmlId = readVint(head, pos, true);
  if (!ebmlId || ebmlId.value !== ID.EBML) return blob;
  const ebmlSize = readVint(head, pos + ebmlId.length);
  pos += ebmlId.length + ebmlSize.length + ebmlSize.value;

  // Segment (size is usually "unknown" for live recordings)
  const segId = readVint(head, pos, true);
  if (!segId || segId.value !== ID.SEGMENT) return blob;
  const segSize = readVint(head, pos + segId.length);
  pos += segId.length + segSize.length;

  // Find Segment › Info
  while (pos < head.length) {
    const id = readVint(head, pos, true);
    const size = id && readVint(head, pos + id.length);
    if (!id || !size || size.unknown) return blob;
    if (id.value === ID.INFO) {
      const infoStart = pos;
      const payloadStart = pos + id.length + size.length;
      const payloadEnd = payloadStart + size.value;
      if (payloadEnd > head.length) return blob;

      // Scan Info for TimecodeScale and an existing Duration.
      let scale = 1e6;
      let durationAt = -1;
      let durationLen = 0;
      let p = payloadStart;
      while (p < payloadEnd) {
        const cid = readVint(head, p, true);
        const csize = cid && readVint(head, p + cid.length);
        if (!cid || !csize) return blob;
        const data = p + cid.length + csize.length;
        if (cid.value === ID.TIMECODE_SCALE) scale = readUint(head, data, csize.value) || 1e6;
        if (cid.value === ID.DURATION) {
          durationAt = data;
          durationLen = csize.value;
        }
        p = data + csize.value;
      }
      const ticks = (durationMs * 1e6) / scale;

      if (durationAt >= 0) {
        // Overwrite in place.
        const out = head.slice();
        const view = new DataView(out.buffer);
        if (durationLen === 8) view.setFloat64(durationAt, ticks);
        else if (durationLen === 4) view.setFloat32(durationAt, ticks);
        else return blob;
        return new Blob([out, blob.slice(headLength)], { type: blob.type });
      }

      // Insert Duration (float64) at the end of Info and grow Info's size.
      const element = new Uint8Array(11);
      element[0] = 0x44;
      element[1] = 0x89;
      element[2] = 0x88; // size = 8
      new DataView(element.buffer).setFloat64(3, ticks);
      const newSize = size.value + element.length;
      if (newSize >= 2 ** (7 * size.length) - 1) return blob; // would not fit the size field
      return new Blob(
        [
          head.subarray(0, infoStart + id.length),
          writeSize(newSize, size.length),
          head.subarray(payloadStart, payloadEnd),
          element,
          head.subarray(payloadEnd),
          blob.slice(headLength),
        ],
        { type: blob.type },
      );
    }
    pos += id.length + size.length + size.value;
  }
  return blob;
}
