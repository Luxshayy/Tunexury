/**
 * Minimal ID3v2.3 / v2.4 reader for title, artist, album and embedded artwork.
 * Reads only the tag header region of the file. Returns {} when there is no
 * usable tag; callers fall back to the filename.
 */
const MAX_TAG_BYTES = 12 * 1024 * 1024;

export async function readId3(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {}; // "ID3"
    const major = head[3];
    if (major !== 3 && major !== 4) return {};
    const flags = head[5];
    const size = syncsafe(head, 6);
    if (size <= 0 || size > MAX_TAG_BYTES) return {};

    const tag = new Uint8Array(await file.slice(10, 10 + size).arrayBuffer());
    let offset = 0;
    if (flags & 0x40) {
      // Extended header: skip it.
      const extSize = major === 4 ? syncsafe(tag, 0) : u32(tag, 0) + 4;
      offset += extSize;
    }

    const out = {};
    while (offset + 10 <= tag.length) {
      const id = String.fromCharCode(tag[offset], tag[offset + 1], tag[offset + 2], tag[offset + 3]);
      if (!/^[A-Z0-9]{4}$/.test(id)) break; // padding reached
      const frameSize = major === 4 ? syncsafe(tag, offset + 4) : u32(tag, offset + 4);
      const start = offset + 10;
      const end = start + frameSize;
      if (frameSize <= 0 || end > tag.length) break;
      const body = tag.subarray(start, end);

      if (id === 'TIT2') out.title = decodeText(body);
      else if (id === 'TPE1') out.artist = decodeText(body);
      else if (id === 'TALB') out.album = decodeText(body);
      else if (id === 'APIC' && !out.picture) out.picture = decodePicture(body);

      offset = end;
    }
    return out;
  } catch {
    return {};
  }
}

function syncsafe(b, i) {
  return ((b[i] & 0x7f) << 21) | ((b[i + 1] & 0x7f) << 14) | ((b[i + 2] & 0x7f) << 7) | (b[i + 3] & 0x7f);
}
function u32(b, i) {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

function decoderFor(encoding) {
  switch (encoding) {
    case 0: return new TextDecoder('latin1');
    case 1: return new TextDecoder('utf-16'); // BOM decides endianness
    case 2: return new TextDecoder('utf-16be');
    default: return new TextDecoder('utf-8');
  }
}

function decodeText(body) {
  if (!body.length) return '';
  return decoderFor(body[0]).decode(body.subarray(1)).replace(/\0+$/g, '').split('\0')[0].trim();
}

function decodePicture(body) {
  const encoding = body[0];
  let i = 1;
  let mime = '';
  while (i < body.length && body[i] !== 0) mime += String.fromCharCode(body[i++]);
  i++; // null
  i++; // picture type
  // description, terminated by 0x00 (single-byte encodings) or 0x00 0x00 (UTF-16)
  if (encoding === 1 || encoding === 2) {
    while (i + 1 < body.length && !(body[i] === 0 && body[i + 1] === 0)) i += 2;
    i += 2;
  } else {
    while (i < body.length && body[i] !== 0) i++;
    i++;
  }
  if (i >= body.length) return null;
  if (!mime || mime === '-->') return null;
  if (!mime.includes('/')) mime = `image/${mime.toLowerCase() === 'jpg' ? 'jpeg' : mime.toLowerCase()}`;
  return new Blob([body.slice(i)], { type: mime });
}

/** "Artist - Title.mp3" → { artist, title } */
export function parseFilename(name) {
  const base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const parts = base.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
  return { title: base };
}
