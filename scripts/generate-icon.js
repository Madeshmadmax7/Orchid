// Generates 128x128 marketplace PNG icon matching resources/icon.svg
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 128;
const H = 128;
const buf = Buffer.alloc(H * (1 + W * 4));

function setPixel(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const idx = y * (1 + W * 4) + 1 + x * 4;
  buf[idx] = r;
  buf[idx + 1] = g;
  buf[idx + 2] = b;
  buf[idx + 3] = a;
}

for (let y = 0; y < H; y++) {
  buf[y * (1 + W * 4)] = 0;
  for (let x = 0; x < W; x++) {
    const cx = Math.abs(x - 63.5);
    const cy = Math.abs(y - 63.5);
    const inCorner = cx > 42 && cy > 42 && Math.hypot(cx - 42, cy - 42) > 21.5;
    if (inCorner) {
      setPixel(x, y, 0, 0, 0, 0);
      continue;
    }
    setPixel(
      x,
      y,
      24 + Math.floor(y * 0.12),
      20 + Math.floor(x * 0.1),
      48 + Math.floor(y * 0.2),
      255
    );
  }
}

const petals = [
  [64, 34, 13, 21],
  [94, 64, 21, 13],
  [64, 94, 13, 21],
  [34, 64, 21, 13],
];

for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    for (const [px, py, rx, ry] of petals) {
      const d = ((x - px) / rx) ** 2 + ((y - py) / ry) ** 2;
      if (d <= 1.0) {
        const shade = 1 - d * 0.22;
        setPixel(
          x,
          y,
          Math.min(255, Math.floor(178 * shade)),
          Math.min(255, Math.floor(118 * shade)),
          Math.min(255, Math.floor(245 * shade)),
          255
        );
      }
    }
    if (Math.hypot(x - 64, y - 64) <= 11) {
      setPixel(x, y, 250, 215, 110, 255);
    }
  }
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c;
}

function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) {
    c = (c >>> 8) ^ crcTable[(c ^ b[i]) & 0xff];
  }
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 6;
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(buf)),
  chunk('IEND', Buffer.alloc(0)),
]);

const outPath = path.resolve(__dirname, '..', 'resources', 'icon.png');
fs.writeFileSync(outPath, png);
console.log('Generated resources/icon.png:', png.length, 'bytes');
