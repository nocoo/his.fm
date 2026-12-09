import { AudioError } from './wav.ts';

const BITRATES = [
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
];
const SAMPLE_RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};
const ID3V1_BYTES = 128;
const PROBE_BYTES = 256 * 1024;
export const MP3_STREAM_SCAN_CHUNK_BYTES = 128 * 1024;

export type Mp3Info = { durationSeconds: number; sampleRate: number; channels: number };
export type Mp3ReadChunk = (offset: number, length: number) => Promise<Uint8Array>;
export type Mp3MeasureStats = { readCount: number };

type Frame = { length: number; sampleRate: number; samples: number; channels: number; versionBits: number };
type Xing = { frames: number; delay: number; padding: number };

const ascii = (b: Uint8Array, o: number, n = 4) => String.fromCharCode(...b.subarray(o, o + n));
const u32 = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const syncAt = (b: Uint8Array, o: number) => o + 1 < b.length && b[o] === 0xff && (b[o + 1] & 0xe0) === 0xe0;

export function mp3AudioStartOffset(bytes: Uint8Array, fileSize: number) {
  if (bytes.length < 10 || ascii(bytes, 0, 3) !== 'ID3') return 0;
  const total =
    10 +
    (((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f));
  if (total > fileSize) throw new AudioError('MP3 ID3 标签不完整');
  return total;
}

export function isMp3Container(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  return ascii(bytes, 0, 3) === 'ID3' || syncAt(bytes, 0) || (bytes.length > 3 && syncAt(bytes, 1));
}

function parseHeader(bytes: Uint8Array, offset: number): Frame {
  const h = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
  const versionBits = (h >> 19) & 3;
  if (versionBits === 1) throw new AudioError('音频必须是有效的 MP3 文件');
  if (((h >> 17) & 3) !== 1) throw new AudioError('音频必须是 MP3（MPEG Layer III）');
  const brIdx = (h >> 12) & 15;
  const srIdx = (h >> 10) & 3;
  if (brIdx === 0 || brIdx === 15 || srIdx === 3) throw new AudioError('MP3 帧头无效');
  const mpeg1 = versionBits === 3;
  const sampleRate = SAMPLE_RATES[versionBits][srIdx];
  const bitrate = BITRATES[mpeg1 ? 1 : 0][brIdx];
  return {
    length: Math.floor(((mpeg1 ? 144 : 72) * bitrate * 1000) / sampleRate) + ((h >> 9) & 1),
    sampleRate,
    samples: mpeg1 ? 1152 : 576,
    channels: ((h >> 6) & 3) === 3 ? 1 : 2,
    versionBits,
  };
}

function parseXing(bytes: Uint8Array, offset: number, frame: Frame): Xing | null {
  const sideInfo = frame.versionBits === 3 ? (frame.channels === 1 ? 17 : 32) : frame.channels === 1 ? 9 : 17;
  const xing = offset + 4 + sideInfo;
  const end = Math.min(offset + frame.length, bytes.length);
  if (xing + 12 > end || (ascii(bytes, xing) !== 'Xing' && ascii(bytes, xing) !== 'Info')) return null;
  const flags = u32(bytes, xing + 4);
  if ((flags & 1) === 0) return null;
  const frames = u32(bytes, xing + 8);
  const pos = xing + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  let delay = 0;
  let padding = 0;
  for (let j = pos; j + 24 <= end; j++) {
    const tag = ascii(bytes, j);
    if (tag === 'LAME' || tag === 'Lavc' || tag === 'Lavf') {
      delay = (bytes[j + 21] << 4) | (bytes[j + 22] >> 4);
      padding = ((bytes[j + 22] & 0xf) << 8) | bytes[j + 23];
      break;
    }
  }
  return { frames, delay, padding };
}

function findFirstFrame(bytes: Uint8Array, start: number, limit: number, fileSize: number) {
  for (let o = start; o <= limit - 4; o++) {
    if (!syncAt(bytes, o)) continue;
    const frame = parseHeader(bytes, o);
    if (o + frame.length > fileSize) throw new AudioError('MP3 文件不完整');
    return { offset: o, frame };
  }
  throw new AudioError('音频必须是有效的 MP3 文件');
}

function resolveDuration(
  frame: Frame,
  xing: Xing | null,
  scanned: Mp3Info & { frameCount: number },
): Mp3Info {
  let info: Mp3Info = {
    durationSeconds: scanned.durationSeconds,
    sampleRate: scanned.sampleRate,
    channels: scanned.channels,
  };
  if (xing) {
    if (xing.frames === 0) throw new AudioError('无法从 MP3 文件读取时长');
    const declared = xing.frames + 1;
    if (scanned.frameCount < declared) throw new AudioError('MP3 文件不完整');
    if (scanned.frameCount - declared <= 2) {
      const total = xing.frames * frame.samples;
      const trim = xing.delay + xing.padding < total ? xing.delay + xing.padding : 0;
      info = {
        durationSeconds: (total - trim) / frame.sampleRate,
        sampleRate: frame.sampleRate,
        channels: frame.channels,
      };
    }
  }
  if (!Number.isFinite(info.durationSeconds) || info.durationSeconds <= 0) {
    throw new AudioError('无法从 MP3 文件读取时长');
  }
  return info;
}

export function parseMp3(bytes: Uint8Array, fileSize = bytes.byteLength): Mp3Info {
  if (fileSize < 4) throw new AudioError('音频必须是有效的 MP3 文件');
  if (bytes.byteLength < fileSize) throw new AudioError('MP3 文件不完整');
  const start = mp3AudioStartOffset(bytes, fileSize);
  const { offset, frame } = findFirstFrame(bytes, start, fileSize, fileSize);
  const xing = parseXing(bytes, offset, frame);
  const audioEnd =
    fileSize >= ID3V1_BYTES && ascii(bytes, fileSize - ID3V1_BYTES, 3) === 'TAG'
      ? fileSize - ID3V1_BYTES
      : fileSize;
  let cursor = offset;
  let frames = 0;
  let totalSamples = 0;
  while (cursor + 4 <= audioEnd) {
    if (!syncAt(bytes, cursor)) throw new AudioError('MP3 文件不完整或包含无效数据');
    const cur = parseHeader(bytes, cursor);
    if (cursor + cur.length > audioEnd) throw new AudioError('MP3 文件不完整');
    if (frames > 0 && (cur.sampleRate !== frame.sampleRate || cur.versionBits !== frame.versionBits)) {
      throw new AudioError('MP3 文件不完整或包含无效数据');
    }
    totalSamples += cur.samples;
    cursor += cur.length;
    frames++;
  }
  if (!frames) throw new AudioError('无法从 MP3 文件读取时长');
  if (cursor < audioEnd) throw new AudioError('MP3 文件不完整或包含无效数据');
  return resolveDuration(frame, xing, {
    durationSeconds: totalSamples / frame.sampleRate,
    sampleRate: frame.sampleRate,
    channels: frame.channels,
    frameCount: frames,
  });
}

export async function measureMp3Duration(
  fileSize: number,
  read: Mp3ReadChunk,
  options?: { stats?: Mp3MeasureStats; chunkBytes?: number },
): Promise<Mp3Info> {
  if (fileSize < 4) throw new AudioError('音频必须是有效的 MP3 文件');
  const chunkBytes = options?.chunkBytes ?? MP3_STREAM_SCAN_CHUNK_BYTES;
  let buf = new Uint8Array(0);
  let bufStart = 0;
  let reads = 0;
  const ensure = async (offset: number, length: number) => {
    if (offset + length > fileSize) throw new AudioError('MP3 文件不完整');
    if (buf.length && offset >= bufStart && offset + length <= bufStart + buf.length) {
      return buf.subarray(offset - bufStart, offset - bufStart + length);
    }
    reads++;
    if (options?.stats) options.stats.readCount = reads;
    buf = new Uint8Array(await read(offset, Math.min(fileSize - offset, Math.max(length, chunkBytes))));
    bufStart = offset;
    if (length > buf.length) throw new AudioError('MP3 文件不完整');
    return buf.subarray(0, length);
  };

  const audioStart = mp3AudioStartOffset(await ensure(0, Math.min(10, fileSize)), fileSize);
  const probeLen = Math.min(PROBE_BYTES, fileSize - audioStart);
  if (probeLen < 4) throw new AudioError('音频必须是有效的 MP3 文件');
  const probe = await ensure(audioStart, probeLen);
  const { offset: rel, frame } = findFirstFrame(probe, 0, probe.length, fileSize);
  const frameOffset = audioStart + rel;
  const xingBuf = rel + frame.length <= probe.length ? probe : await ensure(frameOffset, frame.length);
  const xing = parseXing(xingBuf, xingBuf === probe ? rel : 0, frame);

  const hasId3v1 =
    fileSize >= ID3V1_BYTES && ascii(await ensure(fileSize - ID3V1_BYTES, ID3V1_BYTES), 0, 3) === 'TAG';
  const audioEnd = hasId3v1 ? fileSize - ID3V1_BYTES : fileSize;
  let cursor = frameOffset;
  let frames = 0;
  let totalSamples = 0;
  while (cursor + 4 <= audioEnd) {
    const hdr = await ensure(cursor, 4);
    if (!syncAt(hdr, 0)) throw new AudioError('MP3 文件不完整或包含无效数据');
    const cur = parseHeader(hdr, 0);
    if (cursor + cur.length > audioEnd) throw new AudioError('MP3 文件不完整');
    if (frames > 0 && (cur.sampleRate !== frame.sampleRate || cur.versionBits !== frame.versionBits)) {
      throw new AudioError('MP3 文件不完整或包含无效数据');
    }
    totalSamples += cur.samples;
    cursor += cur.length;
    frames++;
  }
  if (!frames) throw new AudioError('无法从 MP3 文件读取时长');
  if (cursor < audioEnd) throw new AudioError('MP3 文件不完整或包含无效数据');
  return resolveDuration(frame, xing, {
    durationSeconds: totalSamples / frame.sampleRate,
    sampleRate: frame.sampleRate,
    channels: frame.channels,
    frameCount: frames,
  });
}
