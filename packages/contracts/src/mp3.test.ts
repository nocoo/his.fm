import { describe, expect, it } from 'bun:test';
import {
  isMp3Container,
  MP3_STREAM_SCAN_CHUNK_BYTES,
  measureMp3Duration,
  mp3AudioStartOffset,
  parseMp3,
} from './mp3.ts';
import { mpeg2Mp3Bytes, mpeg25Mp3Bytes, tinyMp3Bytes as tinyMp3 } from './mp3-fixtures.ts';
import { AudioError } from './wav.ts';

const readFrom = (bytes: Uint8Array) => async (offset: number, length: number) => {
  if (offset + length > bytes.length) throw new Error('read past buffer');
  return bytes.subarray(offset, offset + length);
};

function wrapId3(audio: Uint8Array, pad: number) {
  const file = new Uint8Array(10 + pad + audio.length);
  file.set([
    0x49,
    0x44,
    0x33,
    4,
    0,
    0,
    (pad >> 21) & 0x7f,
    (pad >> 14) & 0x7f,
    (pad >> 7) & 0x7f,
    pad & 0x7f,
  ]);
  file.set(audio, 10 + pad);
  return file;
}

function stripEncoderTags(source: Uint8Array) {
  const bytes = source.slice();
  const start = mp3AudioStartOffset(bytes, bytes.length);
  for (let j = start; j + 4 <= Math.min(bytes.length, start + 417); j++) {
    const label = String.fromCharCode(bytes[j], bytes[j + 1], bytes[j + 2], bytes[j + 3]);
    if (label === 'LAME' || label === 'Lavc' || label === 'Lavf') bytes.fill(0, j, j + 24);
  }
  return bytes;
}

function withGapless(source: Uint8Array, tag: number[], dHi: number, dLoPHi: number, pLo: number) {
  const bytes = stripEncoderTags(source);
  const xing = mp3AudioStartOffset(bytes, bytes.length) + 21;
  const flags = (bytes[xing + 4] << 24) | (bytes[xing + 5] << 16) | (bytes[xing + 6] << 8) | bytes[xing + 7];
  const insert = xing + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  bytes.set(tag, insert);
  bytes[insert + 21] = dHi;
  bytes[insert + 22] = dLoPHi;
  bytes[insert + 23] = pLo;
  return bytes;
}

function lastFrameOffset(bytes: Uint8Array) {
  let cursor = mp3AudioStartOffset(bytes, bytes.length);
  let last = cursor;
  while (cursor + 4 <= bytes.length && bytes[cursor] === 0xff && (bytes[cursor + 1] & 0xe0) === 0xe0) {
    last = cursor;
    const h = (bytes[cursor + 1] << 16) | (bytes[cursor + 2] << 8) | bytes[cursor + 3];
    const mpeg1 = ((h >> 19) & 3) === 3;
    const br = (
      mpeg1
        ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
        : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    )[(h >> 12) & 15];
    const sr = (
      mpeg1 ? [44100, 48000, 32000] : ((h >> 19) & 3) === 2 ? [22050, 24000, 16000] : [11025, 12000, 8000]
    )[(h >> 10) & 3];
    cursor += Math.floor(((mpeg1 ? 144 : 72) * br * 1000) / sr) + ((h >> 9) & 1);
  }
  return last;
}

async function expectBothValid(bytes: Uint8Array) {
  const parsed = parseMp3(bytes);
  const measured = await measureMp3Duration(bytes.length, readFrom(bytes));
  expect(measured.durationSeconds).toBeCloseTo(parsed.durationSeconds, 6);
  expect(measured.sampleRate).toBe(parsed.sampleRate);
  expect(measured.channels).toBe(parsed.channels);
  return parsed;
}

async function expectBothFail(bytes: Uint8Array, msg: string | RegExp) {
  expect(() => parseMp3(bytes)).toThrow(msg);
  await expect(measureMp3Duration(bytes.length, readFrom(bytes))).rejects.toThrow(msg);
}

describe('parseMp3 & measureMp3Duration', () => {
  it('detects containers and rejects empty/ID3-only/corrupt headers', async () => {
    expect(isMp3Container(tinyMp3)).toBe(true);
    expect(isMp3Container(Uint8Array.from([0x49]))).toBe(false);
    expect(isMp3Container(Uint8Array.from([0x49, 0x44, 0x33, 4]))).toBe(true);
    expect(isMp3Container(Uint8Array.from([0, 0xff, 0xfb, 0x90, 0]))).toBe(true);
    expect(isMp3Container(Uint8Array.from([0x52, 0x49, 0x46, 0x46]))).toBe(false);

    const id3Only = Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const shortBody = new Uint8Array(19);
    shortBody.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 9]);
    const badId3 = new Uint8Array(12);
    badId3.set([0x49, 0x44, 0x33, 4, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f]);
    const reserved = new Uint8Array(500);
    reserved.set([0xff, 0xea, 0x90, 0xc0]);
    const badFrame = new Uint8Array(100);
    badFrame.set([0xff, 0xfb, 0x90, 0xc0]);

    for (const [buf, err] of [
      [new Uint8Array(2), '有效的 MP3'],
      [new Uint8Array(8), '有效的 MP3'],
      [Uint8Array.from([0x49, 0x44, 0x33]), '有效的 MP3'],
      [id3Only, '有效的 MP3'],
      [shortBody, '有效的 MP3'],
      [badId3, 'ID3'],
      [reserved, '有效的 MP3'],
      [badFrame, '不完整'],
      [tinyMp3.subarray(0, 48), /不完整|有效的 MP3/],
      [tinyMp3.subarray(0, 120), '不完整'],
      [tinyMp3.subarray(0, tinyMp3.length - 200), '不完整'],
      [tinyMp3.subarray(45, 45 + 417), '不完整'],
      [tinyMp3.subarray(0, lastFrameOffset(tinyMp3)), '不完整'],
    ] as const) {
      await expectBothFail(buf, err);
    }

    expect(() => parseMp3(tinyMp3.subarray(0, 512), tinyMp3.length)).toThrow('不完整');
    expect(() => parseMp3(tinyMp3, tinyMp3.length + 1)).toThrow('不完整');
    expect(() => parseMp3(tinyMp3, tinyMp3.length - 200)).toThrow('不完整');
    expect(() => parseMp3(Uint8Array.from([0xff, 0xfb, 0x90, 0xc0]), 4)).toThrow('不完整');
    expect(() => parseMp3(Uint8Array.from([0xff, 0xfb, 0x00, 0xc0]), 4)).toThrow('帧头');
    expect(() => parseMp3(Uint8Array.from([0xff, 0xfb, 0xff, 0xc0, 0, 0, 0, 0]), 8)).toThrow(AudioError);
    expect(() => mp3AudioStartOffset(Uint8Array.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]), 5)).toThrow(
      'ID3',
    );
  });

  it('parses MPEG-1/2/2.5, ID3v2 padding, ID3v1 trailers and multi-chunk probe windows', async () => {
    const m1 = await expectBothValid(tinyMp3);
    expect(m1.sampleRate).toBe(44100);
    expect(m1.channels).toBe(1);
    expect(m1.durationSeconds).toBeGreaterThan(0.2);

    expect((await expectBothValid(mpeg2Mp3Bytes)).sampleRate).toBe(24000);
    expect((await expectBothValid(mpeg25Mp3Bytes)).sampleRate).toBe(8000);

    const audio = tinyMp3.subarray(mp3AudioStartOffset(tinyMp3, tinyMp3.length));
    expect((await expectBothValid(wrapId3(audio, 64 * 1024 - 10))).durationSeconds).toBeCloseTo(
      m1.durationSeconds,
      3,
    );

    const withId3v1 = new Uint8Array(tinyMp3.length + 128);
    withId3v1.set(tinyMp3);
    withId3v1.set([0x54, 0x41, 0x47], tinyMp3.length);
    expect((await expectBothValid(withId3v1)).durationSeconds).toBeCloseTo(m1.durationSeconds, 3);

    const lead = new Uint8Array(256 * 1024 - 100);
    const span = new Uint8Array(lead.length + audio.length);
    span.set(audio, lead.length);
    await expectBothValid(wrapId3(span, 64));
  });

  it('handles Xing frame counts, trailing frames, corrupt trailers and version changes', async () => {
    const xingOff = mp3AudioStartOffset(tinyMp3, tinyMp3.length) + 21;

    // 2 trailing frames allowed; >2 falls back to frame scan; omitted count falls back; 0 rejects
    const pad2 = tinyMp3.slice();
    pad2[xingOff + 11] = 9;
    expect(parseMp3(pad2).durationSeconds).toBeCloseTo(0.19775510204081634, 6);

    const under = tinyMp3.slice();
    under.set([0, 0, 0, 5], xingOff + 8);
    expect(parseMp3(under).durationSeconds).toBeCloseTo(0.313469387755102, 6);

    const noFrames = tinyMp3.slice();
    noFrames[xingOff + 7] = 14;
    expect(parseMp3(noFrames).durationSeconds).toBeGreaterThan(0.2);

    const framesOnly = tinyMp3.slice();
    framesOnly.set([0, 0, 0, 1], xingOff + 4);
    expect(parseMp3(framesOnly).durationSeconds).toBeGreaterThan(0.2);

    const zero = tinyMp3.slice();
    zero.set([0, 0, 0, 0], xingOff + 8);
    expect(() => parseMp3(zero)).toThrow('无法从 MP3 文件读取时长');

    // Contiguous 2-frame excerpt without Xing count
    const twin = tinyMp3.slice(45, 45 + 417 * 2);
    twin[21 + 7] = 14;
    expect(parseMp3(twin).durationSeconds).toBeCloseTo((1152 * 2) / 44100, 2);

    // Truncated next frame, version mismatch, and non-ID3v1 trailers
    for (const extra of [4, 64]) {
      const buf = new Uint8Array(417 + extra);
      buf.set(tinyMp3.subarray(45, 45 + 417));
      buf.set([0xff, 0xfb, 0x90, 0xc0], 417);
      expect(() => parseMp3(buf)).toThrow('不完整');
    }
    const verFlip = tinyMp3.slice(45, 45 + 417 * 2);
    verFlip[418] = 0xf3;
    await expectBothFail(verFlip, '无效数据');

    for (const pad of [1, 64]) {
      const trailing = new Uint8Array(tinyMp3.length + pad);
      trailing.set(tinyMp3);
      await expectBothFail(trailing, '无效数据');
    }
  });

  it.each([
    ['LAME', [0x4c, 0x41, 0x4d, 0x45]],
    ['Lavc', [0x4c, 0x61, 0x76, 0x63]],
    ['Lavf', [0x4c, 0x61, 0x76, 0x66]],
  ])('applies %s gapless delay/padding and ignores budgets exceeding Xing samples', (_name, tag) => {
    const cleared = stripEncoderTags(tinyMp3);
    expect(parseMp3(withGapless(cleared, tag, 36, 0x10, 8)).durationSeconds).toBeLessThan(
      parseMp3(cleared).durationSeconds,
    );
    const twin = stripEncoderTags(tinyMp3.slice(45, 45 + 417 * 2));
    twin.set([0, 0, 0, 1], 21 + 8);
    expect(parseMp3(withGapless(twin, tag, 72, 0, 0)).durationSeconds).toBeCloseTo(1152 / 44100, 6);
    expect(parseMp3(withGapless(twin, tag, 255, 0xff, 255)).durationSeconds).toBe(
      parseMp3(twin).durationSeconds,
    );
  });

  it('enforces bounded ranged reads and rejects short chunk responses', async () => {
    await expect(
      measureMp3Duration(tinyMp3.length, async (o, l) => tinyMp3.subarray(o, o + l - 1)),
    ).rejects.toThrow('不完整');

    const smallStats = { readCount: 0 };
    await measureMp3Duration(tinyMp3.length, readFrom(tinyMp3), { stats: smallStats, chunkBytes: 64 * 1024 });
    expect(smallStats.readCount).toBeLessThan(8);

    const frame = tinyMp3.subarray(45, 45 + 417);
    const reps = Math.ceil((5 * MP3_STREAM_SCAN_CHUNK_BYTES) / frame.length);
    const body = new Uint8Array(reps * frame.length);
    for (let i = 0; i < reps; i++) body.set(frame, i * frame.length);
    const stats = { readCount: 0 };
    const measured = await measureMp3Duration(body.length, readFrom(body), { stats });
    expect(measured.durationSeconds).toBeCloseTo(parseMp3(body).durationSeconds, 4);
    expect(stats.readCount).toBeLessThanOrEqual(Math.ceil(body.length / MP3_STREAM_SCAN_CHUNK_BYTES) + 6);
  });
});
