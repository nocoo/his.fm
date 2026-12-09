import rawManifest from './data/voice-preview-manifest.tsv?raw';
import sampleScript from './data/voice-preview-sample.md?raw';

export const voicePreviewStoragePrefix = 'reference/voices/';
const voicePreviewFilePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*\.mp3$/;
export const voicePreviewStorageKeyMinLength = voicePreviewStoragePrefix.length + 'a.mp3'.length;
export const voicePreviewStorageKeyMaxLength = 1024;
export const voicePreviewStorageKeyOpenApiPattern =
  '^reference/voices/(?!.*\\.\\.)[A-Za-z0-9][A-Za-z0-9._-]*\\.mp3$';

export function parseVoicePreviewStorageKey(raw: string | null | undefined) {
  if (!raw || raw.length > voicePreviewStorageKeyMaxLength) return null;
  if (raw.includes('\\') || raw.includes('//') || raw.includes('..')) return null;
  if (!raw.startsWith(voicePreviewStoragePrefix)) return null;
  const suffix = raw.slice(voicePreviewStoragePrefix.length);
  return suffix && !suffix.includes('/') && voicePreviewFilePattern.test(suffix) ? raw : null;
}

export type VoiceProviderMark =
  | { kind: 'logo'; asset: 'gemini' | 'elevenlabs' }
  | { kind: 'microsoft' }
  | { kind: 'initials'; text: string; background?: string };

export type VoiceProviderRegistryEntry = {
  id: string;
  name: string;
  model: string;
  mark: VoiceProviderMark;
  defaultTraits?: readonly string[];
  firstTraitIsLocale?: boolean;
};

export const voiceProviderRegistry = [
  {
    id: 'gemini',
    name: 'Gemini',
    model: '3.8 Flash TTS',
    mark: { kind: 'logo', asset: 'gemini' },
    firstTraitIsLocale: false,
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    model: 'Eleven v3',
    mark: { kind: 'logo', asset: 'elevenlabs' },
    firstTraitIsLocale: true,
  },
  {
    id: 'mai',
    name: 'MAI Voice',
    model: 'MAI-Voice-2.1',
    mark: { kind: 'microsoft' },
    defaultTraits: ['中文', '高保真'],
    firstTraitIsLocale: false,
  },
  {
    id: 'doubao',
    name: '豆包',
    model: 'Seed-TTS 2.0',
    mark: { kind: 'initials', text: '豆', background: 'hsl(24 85% 48%)' },
    firstTraitIsLocale: false,
  },
  {
    id: 'fish',
    name: 'Fish Audio',
    model: 'Drama 3',
    mark: { kind: 'initials', text: 'F', background: 'hsl(210 70% 42%)' },
    firstTraitIsLocale: false,
  },
] as const satisfies readonly VoiceProviderRegistryEntry[];

export type VoiceProvider = (typeof voiceProviderRegistry)[number]['id'];
export const voiceProviders = voiceProviderRegistry.map((entry) => entry.id);

const registryById = Object.fromEntries(voiceProviderRegistry.map((entry) => [entry.id, entry])) as Record<
  VoiceProvider,
  (typeof voiceProviderRegistry)[number]
>;

export const voiceProviderDefinition = (provider: VoiceProvider) => registryById[provider];
export const voiceProviderInfo = Object.fromEntries(
  voiceProviderRegistry.map((entry) => [entry.id, { name: entry.name, model: entry.model }]),
) as Record<VoiceProvider, { name: string; model: string }>;

export function voiceProvidersWithSamples(counts: Record<VoiceProvider, number>) {
  return voiceProviderRegistry.filter((entry) => counts[entry.id] > 0).map((entry) => entry.id);
}

export const voiceMediaBase = 'https://f.no.mt';
export const voiceGenders = ['male', 'female', 'non-binary', 'unknown'] as const;
export type VoiceGender = (typeof voiceGenders)[number];
export const voiceGenderLabels: Record<VoiceGender, string> = {
  male: '男声',
  female: '女声',
  'non-binary': '非二元',
  unknown: '未标注',
};

export type VoicePreviewEntry = {
  provider: VoiceProvider;
  voiceName: string;
  voiceId: string;
  gender: VoiceGender;
  style: string;
  durationSeconds: number;
  objectKey: string;
  model?: string;
};

export const voicePreviewEntries: VoicePreviewEntry[] = rawManifest
  .trim()
  .split('\n')
  .map((line) => {
    const [provider, voiceName, voiceId, gender, style, dur, key, model] = line.split('\t');
    return {
      provider: provider as VoiceProvider,
      voiceName,
      voiceId,
      gender: gender as VoiceGender,
      style,
      durationSeconds: Number(dur),
      objectKey: key || `${voicePreviewStoragePrefix}${provider}-${voiceName}.mp3`,
      ...(model ? { model } : {}),
    };
  });

export type VoicePreviewVoice = VoicePreviewEntry & { traits: string[] };
export type VoicePreviewFilters = {
  provider: VoiceProvider | 'all';
  gender: VoiceGender | 'all';
  query: string;
};
export const voicePreviewSampleScript = sampleScript.trimEnd();

export function voicePreviewMediaUrl(objectKey: string, cacheVersion?: string | null) {
  const base = `${voiceMediaBase}/${objectKey}`;
  const token = cacheVersion?.replace(/^"|"$/g, '');
  return token ? `${base}?v=${encodeURIComponent(token)}` : base;
}

function voicePreviewTraits(entry: VoicePreviewEntry): string[] {
  const provider = voiceProviderDefinition(entry.provider) as VoiceProviderRegistryEntry;
  if (provider.defaultTraits?.length) return [...provider.defaultTraits];
  const traits = entry.style.split(',').map((trait) => trait.trim());
  if (voiceGenders.some((gender) => gender === traits[0])) traits.shift();
  return traits.filter(Boolean);
}

export function voicePreviewCatalog(entries: VoicePreviewEntry[] = voicePreviewEntries) {
  const catalogs = voiceProviders.map((provider) =>
    entries
      .filter((entry) => entry.provider === provider)
      .sort((a, b) => a.voiceName.localeCompare(b.voiceName, 'en')),
  );
  return Array.from({ length: Math.max(...catalogs.map((c) => c.length), 0) }, (_, index) =>
    catalogs.flatMap((c) => (c[index] ? [{ ...c[index], traits: voicePreviewTraits(c[index]) }] : [])),
  ).flat();
}

export function voicePreviewResults(entries: VoicePreviewVoice[], filters: VoicePreviewFilters) {
  const query = filters.query.trim().toLowerCase();
  const matching = entries.filter((entry) => {
    const provider = voiceProviderInfo[entry.provider];
    const model = entry.model ?? provider.model;
    return (
      (filters.provider === 'all' || entry.provider === filters.provider) &&
      `${entry.voiceName} ${entry.voiceId} ${entry.style} ${entry.traits.join(' ')} ${voiceGenderLabels[entry.gender]} ${provider.name} ${model}`
        .toLowerCase()
        .includes(query)
    );
  });
  return {
    filtered: matching.filter((entry) => filters.gender === 'all' || entry.gender === filters.gender),
    matchingCount: matching.length,
    providerCounts: Object.fromEntries(
      voiceProviders.map((provider) => [provider, entries.filter((e) => e.provider === provider).length]),
    ) as Record<VoiceProvider, number>,
    genderOptions: voiceGenders
      .filter((gender) => entries.some((entry) => entry.gender === gender))
      .map((gender) => ({ gender, count: matching.filter((e) => e.gender === gender).length })),
  };
}

export function voicePreviewTraitClass(entry: VoicePreviewVoice, traitIndex: number) {
  const provider = voiceProviderDefinition(entry.provider) as VoiceProviderRegistryEntry;
  return provider.firstTraitIsLocale && traitIndex === 0 ? 'voice-locale-tag' : 'voice-style-tag';
}
