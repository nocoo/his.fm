import { describe, expect, it } from 'bun:test';
import {
  parseVoicePreviewStorageKey,
  type VoicePreviewFilters,
  voicePreviewCatalog,
  voicePreviewEntries,
  voicePreviewMediaUrl,
  voicePreviewResults,
  voicePreviewSampleScript,
  voicePreviewStorageKeyMinLength,
  voicePreviewStorageKeyOpenApiPattern,
  voicePreviewStoragePrefix,
  voicePreviewTraitClass,
  voiceProviderInfo,
  voiceProviderRegistry,
  voiceProviders,
  voiceProvidersWithSamples,
} from '../src/shared/voice-samples';

const catalog = voicePreviewCatalog();
const all: VoicePreviewFilters = { provider: 'all', gender: 'all', query: '' };

describe('voice preview manifest, keys and filtering', () => {
  it('validates manifest rows, registry order, storage key bounds and OpenAPI regex parity', () => {
    expect(voiceProviders).toEqual(['gemini', 'elevenlabs', 'mai', 'doubao', 'fish']);
    expect(voiceProvidersWithSamples({ gemini: 1, elevenlabs: 0, mai: 0, doubao: 0, fish: 0 })).toEqual([
      'gemini',
    ]);
    expect(voicePreviewEntries).toHaveLength(61);
    expect(voicePreviewSampleScript.length).toBeGreaterThan(20);
    const ids = new Set<string>();
    const keys = new Set<string>();
    const pattern = new RegExp(voicePreviewStorageKeyOpenApiPattern);
    expect(voicePreviewStorageKeyMinLength).toBe('reference/voices/a.mp3'.length);
    for (const entry of voicePreviewEntries) {
      expect(voiceProviderRegistry.some((p) => p.id === entry.provider)).toBe(true);
      expect(parseVoicePreviewStorageKey(entry.objectKey)).toBe(entry.objectKey);
      expect(pattern.test(entry.objectKey)).toBe(true);
      expect(entry.durationSeconds).toBeGreaterThan(0);
      expect(ids.has(entry.voiceId)).toBe(false);
      expect(keys.has(entry.objectKey)).toBe(false);
      ids.add(entry.voiceId);
      keys.add(entry.objectKey);
    }
    for (const bad of [
      null,
      '',
      'uploads/evil.mp3',
      `${voicePreviewStoragePrefix}../secret.mp3`,
      `${voicePreviewStoragePrefix}nested/file.mp3`,
      `${voicePreviewStoragePrefix}.mp3`,
      `${voicePreviewStoragePrefix}a..b.mp3`,
    ]) {
      expect(parseVoicePreviewStorageKey(bad)).toBeNull();
      if (bad) expect(pattern.test(bad)).toBe(false);
    }
    expect(voicePreviewMediaUrl('reference/voices/elevenlabs-Bill.mp3')).toBe(
      'https://f.no.mt/reference/voices/elevenlabs-Bill.mp3',
    );
    expect(voicePreviewMediaUrl('reference/voices/elevenlabs-Bill.mp3', '"abc"')).toBe(
      'https://f.no.mt/reference/voices/elevenlabs-Bill.mp3?v=abc',
    );
    expect(voicePreviewMediaUrl('reference/voices/elevenlabs-Bill.mp3', '""')).toBe(
      'https://f.no.mt/reference/voices/elevenlabs-Bill.mp3',
    );
  });

  it('interleaves provider catalogs, derives traits/classes and filters by provider, gender and query', () => {
    expect(catalog).toHaveLength(61);
    expect(voicePreviewCatalog([])).toEqual([]);
    expect(catalog.find((e) => e.voiceId === 'pqHfZKP75CvOlQylNhV4')?.objectKey).toBe(
      'reference/voices/elevenlabs-Bill.mp3',
    );
    const full = voicePreviewResults(catalog, all);
    expect(full.providerCounts).toEqual({ gemini: 30, elevenlabs: 20, mai: 5, doubao: 3, fish: 3 });
    expect(full.genderOptions.map((g) => g.gender)).toEqual(['male', 'female', 'non-binary']);
    const el = catalog.find((e) => e.provider === 'elevenlabs');
    const mai = catalog.find((e) => e.provider === 'mai');
    expect(el && voicePreviewTraitClass(el, 0)).toBe('voice-locale-tag');
    expect(el && voicePreviewTraitClass(el, 1)).toBe('voice-style-tag');
    expect(mai && voicePreviewTraitClass(mai, 0)).toBe('voice-style-tag');
    expect(mai?.traits).toEqual(['中文', '高保真']);
    expect(voiceProviderInfo.gemini.model).toBe('3.8 Flash TTS');
    expect(
      voicePreviewResults(catalog, { provider: 'elevenlabs', gender: 'female', query: 'Alice' }).filtered.map(
        (e) => e.voiceName,
      ),
    ).toEqual(['Alice']);
  });
});
