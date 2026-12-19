import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'bun:test';
import { coverDimensions, rasterType } from '../../worker/media-validation';
import { PNG_1X1 } from './worker-fixture';

const png = Buffer.from(PNG_1X1);

function pngChunk(kind: string, data: Uint8Array) {
  const c = Buffer.alloc(data.length + 12);
  c.writeUInt32BE(data.length);
  c.write(kind, 4);
  c.set(data, 8);
  c.writeUInt32BE(crc32(c.subarray(4, -4)), c.length - 4);
  return c;
}
function webpChunk(kind: string, data: Uint8Array) {
  const c = Buffer.alloc(8 + data.length + (data.length % 2));
  c.write(kind);
  c.writeUInt32LE(data.length, 4);
  c.set(data, 8);
  return c;
}
function webp(...chunks: Uint8Array[]) {
  const body = Buffer.concat(chunks);
  const h = Buffer.from('RIFF\0\0\0\0WEBP');
  h.writeUInt32LE(body.length + 4, 4);
  return Buffer.concat([h, body]);
}
const lossy = (w = 32, h = 24) => {
  const d = Buffer.from([0, 0, 0, 0x9d, 1, 0x2a, 0, 0, 0, 0]);
  d.writeUInt16LE(w, 6);
  d.writeUInt16LE(h, 8);
  return d;
};
const lossless = (w = 32, h = 24) => {
  const d = Buffer.alloc(10);
  d[0] = 0x2f;
  d.writeUInt32LE((w - 1) | ((h - 1) << 14), 1);
  return d;
};
const canvas = (flags = 0, w = 32, h = 24) => {
  const d = Buffer.alloc(10);
  d[0] = flags;
  d.writeUIntLE(w - 1, 4, 3);
  d.writeUIntLE(h - 1, 7, 3);
  return d;
};
const jpeg = (...segs: { marker: number; data: Uint8Array }[]) =>
  Buffer.concat([
    Buffer.from([255, 216]),
    ...segs.map(({ marker, data }) => {
      const s = Buffer.alloc(data.length + 4);
      s.set([255, marker]);
      s.writeUInt16BE(data.length + 2, 2);
      s.set(data, 4);
      return s;
    }),
    Buffer.from([255, 217]),
  ]);
const sof = { marker: 0xc0, data: new Uint8Array([8, 0, 24, 0, 32, 3, 1, 17, 0, 2, 17, 1, 3, 17, 1]) };

describe('raster signature and cover dimension guards', () => {
  it('validates raster magic bytes and reads real PNG/JPEG/WebP dimensions', async () => {
    const epWebp = Uint8Array.from(
      readFileSync(new URL('../../public/images/episode-01.webp', import.meta.url)),
    );
    const jp = new Uint8Array(32);
    jp.set([255, 216, 255, 224]);
    jp.set([255, 217], 30);
    for (const [b, mime, extension] of [
      [PNG_1X1, 'image/png', 'png'],
      [jp, 'image/jpeg', 'jpg'],
      [epWebp, 'image/webp', 'webp'],
    ] as const)
      expect(rasterType(b)).toEqual({ mime, extension });
    for (const [b, idxs] of [
      [PNG_1X1, [0, 1, 4, 5, 6, 7, 12, PNG_1X1.length - 8]],
      [jp, [0, 1, 2, 30, 31]],
      [epWebp, [0, 4, 8, 12]],
    ] as const) {
      for (const i of idxs) {
        const broken = b.slice();
        broken[i] = 0;
        expect(() => rasterType(broken)).toThrow();
      }
      expect(() => rasterType(b.slice(0, 10))).toThrow();
    }

    const img = sharp({ create: { width: 80, height: 60, channels: 4, background: '#ff000080' } });
    for (const b of await Promise.all([
      img.clone().png().toBuffer(),
      img.clone().jpeg().toBuffer(),
      img.clone().webp().toBuffer(),
      img.clone().webp({ lossless: true }).toBuffer(),
      img.clone().removeAlpha().webp().toBuffer(),
    ]))
      expect(coverDimensions(Buffer.concat([Buffer.alloc(7), b]).subarray(7))).toEqual({
        width: 80,
        height: 60,
      });
    expect(coverDimensions(png)).toEqual({ width: 1, height: 1 });
    expect(coverDimensions(jpeg(sof))).toEqual({ width: 32, height: 24 });
    expect(coverDimensions(webp(webpChunk('VP8L', lossless())))).toEqual({ width: 32, height: 24 });
    expect(coverDimensions(webp(webpChunk('VP8 ', lossy())))).toEqual({ width: 32, height: 24 });
    expect(coverDimensions(Buffer.concat([Buffer.from([255, 216, 255]), jpeg(sof).subarray(2)]))).toEqual({
      width: 32,
      height: 24,
    });
    expect(
      coverDimensions(
        webp(webpChunk('VP8X', canvas()), webpChunk('VP8 ', lossy()), webpChunk('EXIF', new Uint8Array(1))),
      ),
    ).toEqual({ width: 32, height: 24 });
  });

  it('rejects animated, malformed, oversized PNG/JPEG/WebP containers', async () => {
    const ctrl = Buffer.alloc(8);
    ctrl.writeUInt32BE(2);
    for (const kind of ['acTL', 'fcTL', 'fdAT'])
      expect(() =>
        coverDimensions(Buffer.concat([png.subarray(0, 33), pngChunk(kind, ctrl), png.subarray(33)])),
      ).toThrow('不是静态');
    for (const [off, val] of [
      [8, 12],
      [33, 0xffffffff],
      [png.length - 12, 1],
    ] as const) {
      const b = Buffer.from(png);
      b.writeUInt32BE(val, off);
      expect(() => coverDimensions(b)).toThrow('封面尺寸无效');
    }
    expect(() =>
      coverDimensions(Buffer.concat([png.subarray(0, 33), png.subarray(8, 33), png.subarray(33)])),
    ).toThrow('封面尺寸无效');
    expect(() =>
      coverDimensions(Buffer.concat([png.subarray(0, -12), Buffer.from([0]), png.subarray(-12)])),
    ).toThrow();
    for (const [w, h, status] of [
      [0, 1, 415],
      [1, 0, 415],
      [8193, 1, 413],
      [1, 8193, 413],
      [4096, 4096, 413],
    ] as const) {
      const b = Buffer.from(png);
      b.writeUInt32BE(w, 16);
      b.writeUInt32BE(h, 20);
      expect(() => coverDimensions(b)).toThrow(expect.objectContaining({ status }));
    }
    const maxImg = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: '#293940' } })
      .png()
      .toBuffer();
    expect(coverDimensions(maxImg)).toEqual({ width: 2000, height: 2000 });
    for (const off of [16, 20]) {
      const b = Buffer.from(maxImg);
      b.writeUInt32BE(2001, off);
      expect(() => coverDimensions(b)).toThrow(expect.objectContaining({ status: 413 }));
    }

    for (const b of [
      jpeg({ marker: 0xe0, data: new Uint8Array(12) }),
      jpeg({ marker: 0xc0, data: new Uint8Array(5) }, { marker: 0xda, data: new Uint8Array(4) }),
      jpeg(sof, sof),
    ])
      expect(() => coverDimensions(b)).toThrow('封面尺寸无效');
    for (const [off, val] of [
      [21, 0],
      [4, 0],
      [4, 255],
    ] as const) {
      const b = jpeg(sof, { marker: 0xe0, data: new Uint8Array(8) });
      b[off] = val;
      if (off === 4 && val === 0) b[5] = 1;
      expect(() => coverDimensions(b)).toThrow('封面尺寸无效');
    }

    const px = webpChunk('VP8 ', lossy());
    for (const b of [
      webp(webpChunk('VP8X', canvas(2)), px),
      webp(webpChunk('VP8X', canvas()), webpChunk('ANIM', new Uint8Array(6)), px),
      webp(webpChunk('VP8X', canvas()), webpChunk('ANMF', new Uint8Array(6)), px),
      webp(webpChunk('VP8X', canvas(0, 33)), px),
      webp(webpChunk('VP8X', canvas(0, 32, 25)), px),
      webp(webpChunk('VP8X', canvas())),
      webp(webpChunk('VP8X', new Uint8Array(9)), px),
      webp(webpChunk('VP8X', canvas()), webpChunk('VP8X', canvas()), px),
      webp(px, px),
      webp(webpChunk('VP8L', lossless()), webpChunk('VP8L', lossless())),
      webp(webpChunk('VP8X', canvas()), webpChunk('VP8 ', new Uint8Array(9))),
      webp(webpChunk('VP8X', canvas()), webpChunk('VP8L', new Uint8Array(4))),
      webp(px, new Uint8Array(1)),
    ])
      expect(() => coverDimensions(b)).toThrow('封面尺寸无效');
    for (const off of [4, 5, 6, 7, 23, 24, 25]) {
      const b = webp(px);
      b[off] ^= 255;
      expect(() => coverDimensions(b)).toThrow();
    }
    const ov = webp(px);
    ov.writeUInt32LE(0xffffffff, 16);
    expect(() => coverDimensions(ov)).toThrow('封面尺寸无效');
    const badL = lossless();
    badL[0] = 0;
    expect(() => coverDimensions(webp(webpChunk('VP8L', badL)))).toThrow();
    badL[0] = 0x2f;
    badL[4] |= 0x80;
    expect(() => coverDimensions(webp(webpChunk('VP8L', badL)))).toThrow('封面尺寸无效');
  });
});
