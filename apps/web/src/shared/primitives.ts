import { z } from 'zod';

const HTML_ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ENTITIES[ch]);
}

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => (ch === "'" ? '&apos;' : HTML_ENTITIES[ch]));
}

export function isSafeHttpUrl(value: string, allowHttp = false): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')) && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

export function httpsUrlSchema(message: string, allowHttp = false) {
  return z
    .string()
    .trim()
    .max(2048)
    .refine((value) => isSafeHttpUrl(value, allowHttp), message);
}

export function mediaUrlSchema(includeBrand = false) {
  const pathPattern = includeBrand
    ? /^\/(?:brand|images|media)\/[a-zA-Z0-9/_.-]+$/
    : /^\/(?:images|media)\/[a-zA-Z0-9/_.-]+$/;
  return z
    .string()
    .max(2048)
    .refine(
      (value) => (pathPattern.test(value) && !value.includes('..')) || isSafeHttpUrl(value),
      '请使用 HTTPS 地址或站内图片、媒体路径',
    );
}

export const seoOverrideSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().min(1).max(320).optional(),
  ogImageUrl: mediaUrlSchema(true).optional(),
  noindex: z.boolean().optional(),
});
export type SeoOverride = z.infer<typeof seoOverrideSchema>;

export function stripDefaults<T extends z.ZodRawShape>(shape: T) {
  return Object.fromEntries(
    Object.entries(shape).map(([k, v]) => [
      k,
      'removeDefault' in v && typeof v.removeDefault === 'function' ? v.removeDefault() : v,
    ]),
  ) as { [K in keyof T]: T[K] extends z.ZodDefault<infer U> ? U : T[K] };
}
