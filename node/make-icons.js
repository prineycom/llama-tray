// Generates three colored-circle icons as Windows ICO (PNG-embedded, 22x22).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 22;

function makePng(r, g, b) {
  const W = SIZE, H = SIZE;
  const raw = Buffer.alloc((W * 4 + 1) * H, 0);
  for (let y = 0; y < H; y++) {
    raw[y * (W * 4 + 1)] = 0;
    for (let x = 0; x < W; x++) {
      const dx = x - (W - 1) / 2, dy = y - (H - 1) / 2;
      const d = Math.sqrt(dx * dx + dy * dy);
      const off = y * (W * 4 + 1) + 1 + x * 4;
      if (d <= 9.5) {
        raw[off] = r; raw[off + 1] = g; raw[off + 2] = b; raw[off + 3] = 255;
      } else if (d <= 10.5) {
        const a = Math.round(255 * (10.5 - d));
        raw[off] = 20; raw[off + 1] = 20; raw[off + 2] = 20; raw[off + 3] = a;
      } else {
        raw[off + 3] = 0;
      }
    }
  }
  const idat = zlib.deflateSync(raw);
  const crcTable = (() => {
    const t = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  const crc32 = (buf) => {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) crc = crcTable[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const typeBuf = Buffer.from(type);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function pngToIco(png) {
  // ICONDIR (6) + one ICONDIRENTRY (16) + PNG payload
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);         // reserved
  dir.writeUInt16LE(1, 2);         // type = icon
  dir.writeUInt16LE(1, 4);         // count
  const entry = Buffer.alloc(16);
  entry[0] = SIZE >= 256 ? 0 : SIZE;  // width
  entry[1] = SIZE >= 256 ? 0 : SIZE;  // height
  entry[2] = 0;                    // color palette
  entry[3] = 0;                    // reserved
  entry.writeUInt16LE(1, 4);       // planes
  entry.writeUInt16LE(32, 6);      // bpp
  entry.writeUInt32LE(png.length, 8);        // size
  entry.writeUInt32LE(6 + 16, 12); // offset
  return Buffer.concat([dir, entry, png]);
}

const colors = {
  'icon-stopped.ico':  [200, 60, 60],
  'icon-starting.ico': [240, 180, 30],
  'icon-running.ico':  [40, 200, 80],
};
for (const [name, [r, g, b]] of Object.entries(colors)) {
  const ico = pngToIco(makePng(r, g, b));
  fs.writeFileSync(path.join(__dirname, name), ico);
  console.log('wrote', name, ico.length, 'bytes');
}
// clean up any old PNGs from previous run
for (const p of ['icon-stopped.png', 'icon-starting.png', 'icon-running.png']) {
  try { fs.unlinkSync(path.join(__dirname, p)); } catch {}
}
