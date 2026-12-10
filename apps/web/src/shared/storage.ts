import { z } from 'zod';

export const storageKinds = ['image', 'audio', 'video', 'other'] as const;
export type StorageKind = (typeof storageKinds)[number];
export const storageKindLabels: Record<StorageKind, string> = {
  image: '图片',
  audio: '音频',
  video: '视频',
  other: '其他',
};
export const storageKeySchema = z.string().min(1).max(1024);
export const storageCleanupSchema = z.strictObject({
  items: z
    .array(z.strictObject({ key: storageKeySchema, version: z.string().min(1).max(256) }))
    .min(1)
    .max(50),
});
export type StorageCleanupInput = z.infer<typeof storageCleanupSchema>;
export type StorageObject = {
  key: string;
  version: string;
  size: number;
  uploaded: string;
  contentType: string;
  kind: StorageKind;
  state: 'referenced' | 'protected' | 'recent' | 'unused';
  reasons: string[];
  purgeAfter?: string | null;
};
export type StoragePage = { objects: StorageObject[]; cursor: string | null };
export type StorageCleanupResult = {
  results: { key: string; status: 'deleted' | 'skipped' | 'failed'; reason: string; bytes: number }[];
};

const EXT_KIND: Record<string, StorageKind> = {
  jpg: 'image',
  jpeg: 'image',
  png: 'image',
  webp: 'image',
  avif: 'image',
  gif: 'image',
  svg: 'image',
  wav: 'audio',
  mp3: 'audio',
  m4a: 'audio',
  ogg: 'audio',
  flac: 'audio',
  aac: 'audio',
  mp4: 'video',
  webm: 'video',
  mov: 'video',
  m4v: 'video',
};

export function storageKind(key: string, contentType: string): StorageKind {
  const prefix = contentType.split('/')[0];
  if (prefix === 'image' || prefix === 'audio' || prefix === 'video') return prefix;
  return EXT_KIND[key.toLowerCase().split('.').pop() ?? ''] ?? 'other';
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 4);
  return `${(bytes / 1024 ** unit).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
}

const REF_PATTERNS = [
  /https?:\/\/[^\s<>"'()`[\]]+|\/media\/[^\s<>"'()`[\]]+/g,
  /\/images\/[^\s<>"'()`[\]]+/g,
];
const SITE_HOSTS = new Set(['his.fm', 'hisfm.dev.hexly.ai', 'localhost', '127.0.0.1']);
const PREFIXES: Array<[string, string]> = [
  ['/media/', ''],
  ['/images/', 'images/'],
  ['https://f.no.mt/', ''],
];

const safeDecode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

export function collectReferenceKeys(text: string): string[] {
  const keys = new Set<string>();
  const add = (value: string | null) => {
    if (value) keys.add(value);
  };
  for (const pattern of REF_PATTERNS) {
    for (const [token] of text.matchAll(pattern)) {
      const trimmed = token.replace(/[.,;!，。；！]+$/, '');
      for (const [prefix, outPrefix] of PREFIXES) {
        if (!trimmed.startsWith(prefix)) continue;
        const rest = trimmed.slice(prefix.length);
        add(safeDecode(`${outPrefix}${rest}`));
        const seg = rest.match(/^[a-zA-Z0-9/_.%-]+/)?.[0];
        if (seg) add(safeDecode(`${outPrefix}${seg}`));
      }
      try {
        const url = new URL(trimmed, 'https://his.fm');
        if (url.origin === 'https://f.no.mt')
          add(url.pathname.length > 1 ? safeDecode(url.pathname.slice(1)) : null);
        else if (SITE_HOSTS.has(url.hostname)) {
          if (url.pathname.startsWith('/media/')) add(safeDecode(url.pathname.slice(7)));
          else if (url.pathname.startsWith('/images/')) add(safeDecode(url.pathname.slice(1)));
        }
      } catch {
        // Ignore unparseable URL fragments; raw prefix checks above already extracted safe candidates.
      }
    }
  }
  return [...keys];
}
