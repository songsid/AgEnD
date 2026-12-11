// Game scene runtime: sealed.
const aesSbox = new Uint8Array(256);
{
  let p = 1, q = 1;
  do {
    p = p ^ p << 1 & 255 ^ (p & 128 ? 27 : 0);
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q &= 255;
    if (q & 128) q ^= 9;
    const x = q ^ (q << 1 | q >>> 7) & 255 ^ (q << 2 | q >>> 6) & 255 ^ (q << 3 | q >>> 5) & 255 ^ (q << 4 | q >>> 4) & 255;
    aesSbox[p] = (x ^ 99) & 255;
  } while (p !== 1);
  aesSbox[0] = 99;
}
const aesXtime = (b) => (b << 1 ^ (b & 128 ? 27 : 0)) & 255;
function aesExpandKey(key) {
  const w = new Uint8Array(240);
  w.set(key);
  let rcon = 1;
  for (let i = 32; i < 240; i += 4) {
    let [a, b, c, d] = w.subarray(i - 4, i);
    if (i % 32 === 0) {
      [a, b, c, d] = [aesSbox[b] ^ rcon, aesSbox[c], aesSbox[d], aesSbox[a]];
      rcon = aesXtime(rcon);
    } else if (i % 32 === 16) {
      [a, b, c, d] = [aesSbox[a], aesSbox[b], aesSbox[c], aesSbox[d]];
    }
    w[i] = w[i - 32] ^ a;
    w[i + 1] = w[i - 31] ^ b;
    w[i + 2] = w[i - 30] ^ c;
    w[i + 3] = w[i - 29] ^ d;
  }
  return w;
}
function aesEncryptBlock(w, input, output) {
  const s = Uint8Array.from(input);
  for (let i = 0; i < 16; i++) s[i] ^= w[i];
  const t = new Uint8Array(16);
  for (let round = 1; round <= 14; round++) {
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[c * 4 + r] = aesSbox[s[(c + r) % 4 * 4 + r]];
    if (round < 14) {
      for (let c = 0; c < 4; c++) {
        const [a0, a1, a2, a3] = t.subarray(c * 4, c * 4 + 4);
        const all = a0 ^ a1 ^ a2 ^ a3;
        s[c * 4] = a0 ^ all ^ aesXtime(a0 ^ a1);
        s[c * 4 + 1] = a1 ^ all ^ aesXtime(a1 ^ a2);
        s[c * 4 + 2] = a2 ^ all ^ aesXtime(a2 ^ a3);
        s[c * 4 + 3] = a3 ^ all ^ aesXtime(a3 ^ a0);
      }
    } else s.set(t);
    for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
  }
  output.set(s);
}
function ghashMultiply(x, h) {
  let z0 = 0, z1 = 0, z2 = 0, z3 = 0;
  let v0 = h[0], v1 = h[1], v2 = h[2], v3 = h[3];
  for (let i = 0; i < 128; i++) {
    if (x[i >>> 5] >>> 31 - (i & 31) & 1) {
      z0 ^= v0;
      z1 ^= v1;
      z2 ^= v2;
      z3 ^= v3;
    }
    const carry = v3 & 1;
    v3 = v3 >>> 1 | v2 << 31;
    v2 = v2 >>> 1 | v1 << 31;
    v1 = v1 >>> 1 | v0 << 31;
    v0 >>>= 1;
    if (carry) v0 ^= 3774873600;
  }
  x[0] = z0 >>> 0;
  x[1] = z1 >>> 0;
  x[2] = z2 >>> 0;
  x[3] = z3 >>> 0;
}
const blockWords = (bytes, at = 0) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset + at, 16);
  return [view.getUint32(0), view.getUint32(4), view.getUint32(8), view.getUint32(12)];
};
async function aesGcmOpen(key, iv, sealed) {
  if (!(key?.length === 32 && iv?.length === 12 && sealed?.length >= 16)) return null;
  const w = aesExpandKey(key);
  const hBytes = new Uint8Array(16);
  aesEncryptBlock(w, new Uint8Array(16), hBytes);
  const h = blockWords(hBytes);
  const counter = new Uint8Array(16);
  counter.set(iv);
  counter[15] = 1;
  const tagMask = new Uint8Array(16);
  aesEncryptBlock(w, counter, tagMask);
  const length = sealed.length - 16;
  const plain = new Uint8Array(length);
  const x = [0, 0, 0, 0];
  const stream = new Uint8Array(16);
  const padded = new Uint8Array(16);
  let ctr = 1;
  for (let at = 0; at < length; at += 16) {
    const end = Math.min(16, length - at);
    padded.fill(0);
    padded.set(sealed.subarray(at, at + end));
    const words = blockWords(padded);
    for (let i = 0; i < 4; i++) x[i] ^= words[i];
    ghashMultiply(x, h);
    ctr = ctr + 1 >>> 0;
    new DataView(counter.buffer).setUint32(12, ctr);
    aesEncryptBlock(w, counter, stream);
    for (let i = 0; i < end; i++) plain[at + i] = sealed[at + i] ^ stream[i];
    if ((at & 1048575) === 0 && at) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const bits = length * 8;
  x[2] ^= Math.floor(bits / 2 ** 32) >>> 0;
  x[3] ^= bits >>> 0;
  ghashMultiply(x, h);
  const tag = new Uint8Array(16);
  const view = new DataView(tag.buffer);
  x.forEach((word, i) => view.setUint32(i * 4, word));
  let differs = 0;
  for (let i = 0; i < 16; i++) differs |= tag[i] ^ tagMask[i] ^ sealed[length + i];
  return differs ? null : plain;
}
async function startKeyMaterial(account, password, kdf) {
  const secret = new TextEncoder().encode(`${account.normalize("NFC")}
${password.normalize("NFC")}`);
  const master = await pbkdf2Sha256(secret, hexBytes(kdf.salt), kdf.iterations);
  const label = (text) => hmacSha256Prepared(master).long(new TextEncoder().encode(text));
  return { verify: label("start-key/verify"), wrap: label("start-key/wrap") };
}
async function sealedPngPayload(bytes) {
  const data = new Uint8Array(bytes);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let width = 0, height = 0;
  const parts = [];
  for (let at = 8; at + 8 <= data.length; ) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
    }
    if (type === "IDAT") parts.push(data.subarray(at + 8, at + 8 + size));
    at += 12 + size;
  }
  if (!width || !height || !parts.length || typeof DecompressionStream !== "function") return null;
  const inflated = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (inflated.length !== (width + 1) * height) return null;
  const pixels = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    if (inflated[row * (width + 1)] !== 0) return null;
    pixels.set(inflated.subarray(row * (width + 1) + 1, (row + 1) * (width + 1)), row * width);
  }
  const length = new DataView(pixels.buffer).getUint32(0);
  if (length + 16 > pixels.length) return null;
  return { iv: pixels.slice(4, 16), sealed: pixels.slice(16, 16 + length) };
}
async function openStartKey(account, password) {
  const key = content.pack?.startKey;
  if (key?.version !== 2) return null;
  const { verify, wrap } = await startKeyMaterial(account, password, key.kdf);
  const hash = bytesHex(verify);
  let differs = hash.length === key.verify.length ? 0 : 1;
  for (let i = 0; i < hash.length; i++) differs |= hash.charCodeAt(i) ^ key.verify.charCodeAt(i);
  if (differs) return null;
  return aesGcmOpen(wrap, hexBytes(key.wrap.iv), base64Bytes(key.wrap.data));
}
const base64Bytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
async function openSealedJson(contentKey, box) {
  const plain = await aesGcmOpen(contentKey, base64Bytes(box.iv), base64Bytes(box.data));
  return plain && JSON.parse(new TextDecoder().decode(plain));
}
async function openSealedPicture(contentKey, bytes) {
  const payload = await sealedPngPayload(bytes);
  return payload && aesGcmOpen(contentKey, payload.iv, payload.sealed);
}
