import { hasScope, type Principal, type Scope } from '@his-fm/contracts';
import type { z } from 'zod';

export function json(data: unknown, status = 200, headers?: HeadersInit) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
  responseHeaders.set('Cache-Control', 'no-store');
  responseHeaders.set('X-Content-Type-Options', 'nosniff');
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export function redirect(location: string, permanent = true) {
  return new Response(null, { status: permanent ? 301 : 302, headers: { Location: location } });
}

export function requireSameOrigin(request: Request) {
  if (request.headers.get('Origin') !== new URL(request.url).origin)
    throw new HttpError(403, '请从本站页面提交操作');
}

export function requireScope(actor: Principal, scope: Scope): void {
  if (!hasScope(actor, scope)) throw new HttpError(403, `Missing scope: ${scope}`);
}

export function versionQuery(request: Request, message = '请提供当前版本号'): number {
  const raw = new URL(request.url).searchParams.get('version');
  const version = Number(raw);
  if (!raw || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(version)) throw new HttpError(400, message);
  return version;
}

export function isUniqueConflict(error: unknown) {
  return error instanceof Error && /UNIQUE constraint failed/.test(error.message);
}

export async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function readBytes(request: Pick<Request, 'headers' | 'body'>, limit: number) {
  if (Number(request.headers.get('Content-Length')) > limit) throw new HttpError(413, '上传内容过大');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, '请求内容不能为空');
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) {
      await reader.cancel();
      throw new HttpError(413, '上传内容过大');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function readJson<T extends z.ZodType>(
  request: Request,
  schema: T,
  maxBytes = 750000,
): Promise<z.output<T>> {
  if (request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    throw new HttpError(415, '请使用 JSON 请求');
  const bytes = await readBytes(request, maxBytes);
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, '请求内容不是有效的 JSON');
  }
  const result = schema.safeParse(data);
  if (!result.success) throw new HttpError(400, result.error.issues[0]?.message ?? '请检查请求内容');
  return result.data;
}
