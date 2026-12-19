import { mp3AudioStartOffset } from '@his-fm/contracts';
import type { Miniflare } from 'miniflare';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'bun:test';
import { tinyMp3Bytes } from '../../../../packages/contracts/src/mp3-fixtures.ts';
import {
  adoptProductionAudioUpload,
  PRODUCTION_AUDIO_MAX_BYTES,
  PRODUCTION_AUDIO_MAX_DURATION_SECONDS,
  PRODUCTION_AUDIO_MP3_MAX_BYTES,
  parseAllowedProductionAudioKey,
  productionAudioObjectKey,
  readStoredProductionAudio,
} from '../../worker/audio';
import { createTestMiniflare } from './worker-fixture';

const goldenHeader =
  '524946462c00000057415645666d74201000000001000100c05d000080bb0000020010006461746108000000';
function wavFixture(samples = [1, 2, 3, 4]) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  bytes.set(Buffer.from(goldenHeader, 'hex'));
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => {
    view.setInt16(44 + i * 2, v, true);
  });
  return bytes;
}

let mf: Miniflare;
let bucket: R2Bucket;

beforeAll(async () => {
  const res = await createTestMiniflare('audio-test', { migrate: false });
  mf = res.miniflare;
  const storage = res.env.MEDIA;
  bucket = new Proxy(storage, {
    get(target, property) {
      if (property === 'put')
        return async (key: string, value: ReadableStream | Uint8Array, options: R2PutOptions) =>
          storage.put(
            key,
            value instanceof ReadableStream ? await new Response(value).arrayBuffer() : value,
            options,
          );
      return Reflect.get(target, property);
    },
  });
}, 30_000);

afterEach(() => vi.restoreAllMocks());
afterAll(() => mf.dispose());

describe('production audio bind & validation', () => {
  it('validates allowed keys and duration/byte limits', () => {
    const id = 'prod-1';
    expect(parseAllowedProductionAudioKey(id, 'uploads/00000000-0000-4000-8000-000000000001.wav')).toEqual({
      kind: 'staging',
      extension: 'wav',
    });
    expect(parseAllowedProductionAudioKey(id, 'uploads/00000000-0000-4000-8000-000000000001.mp3')).toEqual({
      kind: 'staging',
      extension: 'mp3',
    });
    expect(
      parseAllowedProductionAudioKey(
        id,
        productionAudioObjectKey(id, 2, '00000000-0000-4000-8000-000000000002'),
      ),
    ).toEqual({ kind: 'attached', scriptVersion: 2, extension: 'wav' });
    expect(() => parseAllowedProductionAudioKey(id, 'images/test.wav')).toThrow('路径无效');
    expect(() =>
      parseAllowedProductionAudioKey(
        id,
        productionAudioObjectKey('other', 2, '00000000-0000-4000-8000-000000000002'),
      ),
    ).toThrow('路径无效');
    expect(PRODUCTION_AUDIO_MAX_DURATION_SECONDS).toBe(7200);
    expect(PRODUCTION_AUDIO_MAX_BYTES).toBe(345_665_536);
    expect(PRODUCTION_AUDIO_MP3_MAX_BYTES).toBe(288_065_536);
  });

  it('adopts staging WAV/MP3, rejects invalid/existing/oversized uploads and reads padded ID3v2 MP3', async () => {
    const wavKey = 'uploads/00000000-0000-4000-8000-000000000003.wav';
    await bucket.put(wavKey, wavFixture());
    const adoptedWav = await adoptProductionAudioUpload(bucket, 'prod-copy', 1, wavKey);
    expect(adoptedWav.key).toMatch(/^productions\/prod-copy\/audio-1-/);
    expect(adoptedWav.stored.size).toBe(52);

    const mp3Key = 'uploads/00000000-0000-4000-8000-000000000007.mp3';
    await bucket.put(mp3Key, tinyMp3Bytes);
    const adoptedMp3 = await adoptProductionAudioUpload(bucket, 'prod-mp3', 1, mp3Key);
    expect(adoptedMp3.key).toMatch(/^productions\/prod-mp3\/audio-1-.*\.mp3$/);
    expect(adoptedMp3.stored.durationSeconds).toBeGreaterThan(0);

    // 64 KiB ID3v2 prefix
    const padSize = 64 * 1024 - 10;
    const audio = tinyMp3Bytes.subarray(mp3AudioStartOffset(tinyMp3Bytes, tinyMp3Bytes.length));
    const padded = new Uint8Array(10 + padSize + audio.length);
    padded.set([
      0x49,
      0x44,
      0x33,
      4,
      0,
      0,
      (padSize >> 21) & 0x7f,
      (padSize >> 14) & 0x7f,
      (padSize >> 7) & 0x7f,
      padSize & 0x7f,
    ]);
    padded.set(audio, 10 + padSize);
    await bucket.put('id3-padded.mp3', padded);
    const id3 = await readStoredProductionAudio(bucket, 'id3-padded.mp3', 'audio/mpeg');
    expect(id3.durationSeconds).toBeGreaterThan(0.2);

    // Invalid, existing collision, oversized
    const badKey = 'uploads/00000000-0000-4000-8000-000000000004.wav';
    await bucket.put(badKey, new Uint8Array(44));
    await expect(adoptProductionAudioUpload(bucket, 'invalid', 1, badKey)).rejects.toThrow('RIFF WAV');
    const uuid = '00000000-0000-4000-8000-000000000005';
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(uuid);
    await bucket.put(productionAudioObjectKey('invalid', 1, uuid), wavFixture());
    await expect(adoptProductionAudioUpload(bucket, 'invalid', 1, badKey)).rejects.toThrow('已存在');
    const cancel = vi.fn();
    await expect(
      adoptProductionAudioUpload(
        {
          get: async () => ({ size: PRODUCTION_AUDIO_MAX_BYTES + 1, body: { cancel } }),
          put: vi.fn(),
        } as unknown as R2Bucket,
        'large',
        1,
        'uploads/00000000-0000-4000-8000-000000000006.wav',
      ),
    ).rejects.toThrow('大小');
    expect(cancel).toHaveBeenCalledOnce();
  });
});
