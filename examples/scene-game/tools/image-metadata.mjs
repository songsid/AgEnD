// Image headers and metadata stripping, adapted from AgEnD src/web-image-meta.ts (MIT).
export const MEDIA_MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", woff2: "font/woff2" };
export const MEDIA_EXT = { png: "png", jpeg: "jpg", webp: "webp", gif: "gif", woff2: "woff2" };
export function sniffMedia(b) {
  const at = (k, ...v) => v.every((x, j) => b[k + j] === x);
  if (b.length >= 8 && at(0, 137, 80, 78, 71, 13, 10, 26, 10)) return "png";
  if (b.length >= 3 && at(0, 255, 216, 255)) return "jpeg";
  if (b.length >= 12 && at(0, 82, 73, 70, 70) && at(8, 87, 69, 66, 80)) return "webp";
  if (b.length >= 6 && (at(0, 71, 73, 70, 56, 55, 97) || at(0, 71, 73, 70, 56, 57, 97))) return "gif";
  if (b.length >= 4 && at(0, 119, 79, 70, 50)) return "woff2";
  return null;
}
const u16be = (b, k) => b[k] << 8 | b[k + 1];
const u32be = (b, k) => (b[k] << 24 >>> 0) + (b[k + 1] << 16) + (b[k + 2] << 8) + b[k + 3];
const u16le = (b, k) => b[k] | b[k + 1] << 8;
const u24le = (b, k) => b[k] | b[k + 1] << 8 | b[k + 2] << 16;
const u32le = (b, k) => (b[k] | b[k + 1] << 8 | b[k + 2] << 16 | b[k + 3] << 24) >>> 0;
export function imageSize(b, kind) {
  if (kind === "png") return b.length >= 24 && String.fromCharCode(...b.subarray(12, 16)) === "IHDR" ? { width: u32be(b, 16), height: u32be(b, 20) } : null;
  if (kind === "gif") return b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8) } : null;
  if (kind === "jpeg") {
    let k = 2;
    while (k + 4 <= b.length) {
      if (b[k] !== 255) return null;
      const m = b[k + 1];
      if (m === 255) {
        k++;
        continue;
      }
      if (m === 216 || m === 1 || m >= 208 && m <= 215) {
        k += 2;
        continue;
      }
      const len = u16be(b, k + 2);
      if (m >= 192 && m <= 207 && m !== 196 && m !== 200 && m !== 204) return k + 9 <= b.length ? { height: u16be(b, k + 5), width: u16be(b, k + 7) } : null;
      if (m === 218 || m === 217) return null;
      k += 2 + len;
    }
    return null;
  }
  if (kind === "webp") {
    if (b.length < 30) return null;
    const fourcc = String.fromCharCode(...b.subarray(12, 16));
    if (fourcc === "VP8X") return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    if (fourcc === "VP8 " && b[23] === 157 && b[24] === 1 && b[25] === 42) return { width: u16le(b, 26) & 16383, height: u16le(b, 28) & 16383 };
    if (fourcc === "VP8L" && b[20] === 47) {
      const bits = u32le(b, 21);
      return { width: (bits & 16383) + 1, height: (bits >>> 14 & 16383) + 1 };
    }
    return null;
  }
  return null;
}
export function jpegOrientation(b) {
  let k = 2;
  while (k + 4 <= b.length) {
    if (b[k] !== 255) return 1;
    const m = b[k + 1];
    if (m === 255) {
      k++;
      continue;
    }
    if (m === 216 || m === 1 || m >= 208 && m <= 215) {
      k += 2;
      continue;
    }
    if (m === 218 || m === 217) return 1;
    const len = u16be(b, k + 2), end = Math.min(b.length, k + 2 + len);
    if (m === 225 && k + 10 <= end && String.fromCharCode(...b.subarray(k + 4, k + 10)) === "Exif\0\0") {
      const t = k + 10;
      if (t + 8 > end) return 1;
      const le = b[t] === 73 && b[t + 1] === 73;
      if (!le && !(b[t] === 77 && b[t + 1] === 77)) return 1;
      const r16 = (o) => le ? u16le(b, o) : u16be(b, o);
      const r32 = (o) => le ? u32le(b, o) : u32be(b, o);
      const ifd = t + r32(t + 4);
      if (ifd + 2 > end) return 1;
      const n = r16(ifd);
      for (let i = 0; i < n; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > end) return 1;
        if (r16(e) === 274) {
          const v = r16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    k += 2 + len;
  }
  return 1;
}
export function displaySize(b) {
  const kind = sniffMedia(b);
  if (!kind || kind === "woff2") return null;
  const size = imageSize(b, kind);
  if (!size || size.width < 1 || size.height < 1 || size.width > 65535 || size.height > 65535) return null;
  return kind === "jpeg" && jpegOrientation(b) >= 5 ? { width: size.height, height: size.width } : size;
}
const PNG_DROP = /* @__PURE__ */ new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);
const WEBP_DROP = /* @__PURE__ */ new Set(["EXIF", "XMP "]);
export function stripMetadata(b, kind) {
  if (kind === "png") {
    const parts = [b.subarray(0, 8)];
    let k = 8, sawEnd = false;
    while (k + 12 <= b.length) {
      const len = u32be(b, k), type = String.fromCharCode(...b.subarray(k + 4, k + 8)), end = k + 12 + len;
      if (end > b.length) return null;
      if (!PNG_DROP.has(type)) parts.push(b.subarray(k, end));
      k = end;
      if (type === "IEND") {
        sawEnd = true;
        break;
      }
    }
    return sawEnd ? concat(parts) : null;
  }
  if (kind === "jpeg") {
    const parts = [b.subarray(0, 2)];
    let k = 2;
    for (; ; ) {
      if (k + 2 > b.length || b[k] !== 255) return null;
      const m = b[k + 1];
      if (m === 255) {
        k++;
        continue;
      }
      if (m === 217) {
        parts.push(b.subarray(k, k + 2));
        return concat(parts);
      }
      if (m === 1 || m >= 208 && m <= 215) {
        parts.push(b.subarray(k, k + 2));
        k += 2;
        continue;
      }
      if (k + 4 > b.length) return null;
      const len = u16be(b, k + 2), end = k + 2 + len;
      if (len < 2 || end > b.length) return null;
      const drop = m >= 225 && m <= 239 || m === 254;
      if (!drop) parts.push(b.subarray(k, end));
      k = end;
      if (m !== 218) continue;
      let j = k;
      for (; ; ) {
        if (j + 1 >= b.length) return null;
        if (b[j] === 255) {
          const n = b[j + 1];
          if (n === 0 || n >= 208 && n <= 215) {
            j += 2;
            continue;
          }
          if (n === 255) {
            j++;
            continue;
          }
          break;
        }
        j++;
      }
      parts.push(b.subarray(k, j));
      k = j;
    }
  }
  if (kind === "webp") {
    const parts = [];
    let k = 12;
    const riffEnd = 8 + u32le(b, 4);
    if (riffEnd > b.length || riffEnd < 12) return null;
    while (k + 8 <= riffEnd) {
      const type = String.fromCharCode(...b.subarray(k, k + 4)), len = u32le(b, k + 4), end = k + 8 + len + (len & 1);
      if (k + 8 + len > riffEnd) return null;
      if (!WEBP_DROP.has(type)) {
        const chunk = Uint8Array.from(b.subarray(k, Math.min(end, riffEnd)));
        if (type === "VP8X" && chunk.length >= 9) chunk[8] = chunk[8] & ~12;
        parts.push(chunk);
      }
      k = end;
    }
    if (k < riffEnd) return null;
    const body = concat(parts);
    const out = new Uint8Array(12 + body.length);
    out.set(b.subarray(0, 4), 0);
    const size = 4 + body.length;
    out[4] = size & 255;
    out[5] = size >>> 8 & 255;
    out[6] = size >>> 16 & 255;
    out[7] = size >>> 24 & 255;
    out.set(b.subarray(8, 12), 8);
    out.set(body, 12);
    return out;
  }
  return b;
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let k = 0;
  for (const p of parts) {
    out.set(p, k);
    k += p.length;
  }
  return out;
}
