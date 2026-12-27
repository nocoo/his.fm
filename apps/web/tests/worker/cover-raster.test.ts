import { readFileSync } from 'node:fs';
import { Renderer } from '@takumi-rs/wasm';
import type { Miniflare } from 'miniflare';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'bun:test';
import manifest from '../../public/brand/fonts/cover/manifest.json';
import { themeIds } from '../../src/shared/appearance';
import { composeCoverSvg, coverArtwork, coverText } from '../../src/shared/cover-composition';
import { episodeThumbnailWidths } from '../../src/shared/episode-art';
import worker from '../../worker';
import { loadCoverFonts } from '../../worker/cover-fonts';
import { renderCoverJpeg, renderCoverPng } from '../../worker/cover-raster';
import { routeEpisodeThumbnail } from '../../worker/episode-thumbnails';
import { coverDimensions } from '../../worker/media-validation';
import { putR2Fixture } from './r2-fixtures';
import { clearBucket, createTestMiniflare } from './worker-fixture';

vi.mock('@takumi-rs/wasm/takumi_wasm_bg.wasm', async () => ({
  default: new WebAssembly.Module(
    readFileSync(
      new URL('../../../../node_modules/@takumi-rs/wasm/pkg/takumi_wasm_bg.wasm', import.meta.url),
    ),
  ),
}));
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const origin = 'https://his.fm';
const fontRoot = new URL('../../public/brand/fonts/cover/', import.meta.url);
const source = readFileSync(new URL('../../public/images/episode-01.webp', import.meta.url));
const coverKey = 'productions/one/cover.webp';
const slots = (font: string, weight: number, value: string) => [
  { ...coverText('interval', { title: '测试' })[0], font, weight, value },
];
const fontAssets = () => {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return new Response(readFileSync(new URL(url.pathname.split('/').at(-1) ?? '', fontRoot)));
  });
  return { env: { ASSETS: { fetch } } as unknown as Pick<Env, 'ASSETS'>, fetch };
};
const svg = (family: string, text = '中文龘', weight = 500) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1600"><rect width="1600" height="1600" fill="white"/><text x="100" y="70" font-family="${family}" font-weight="${weight}" font-size="64">${text}</text></svg>`;

let mf: Miniflare;
let env: Env;

beforeAll(async () => {
  ({ miniflare: mf, env } = await createTestMiniflare('cover-raster-test', {
    r2Fixture: true,
    images: true,
    publicAssets: true,
    environment: 'production',
    mediaBaseUrl: 'https://f.no.mt',
  }));
});

beforeEach(async () => {
  await clearBucket(env.MEDIA, 'rendered/');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM episodes'),
    env.DB.prepare("UPDATE site_appearance SET theme = 'stillwood'"),
    env.DB.prepare("UPDATE categories SET name = '生活' WHERE id = 'life'"),
    env.DB.prepare(
      `INSERT INTO episodes (id, slug, episode_number, version, title, summary, transcript, cover_url, category, status, published_at, created_at, updated_at)
       VALUES ('one', 'one', 1, 3, '下班后，慢慢来', '', '', ?, 'life', 'published', '2020-01-01T00:00:00.000Z', 'now', 'now')`,
    ).bind(`https://f.no.mt/${coverKey}`),
  ]);
  await putR2Fixture(mf, coverKey, source);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => mf.dispose());

describe('cover font loading and Takumi WASM rasterization', () => {
  it('loads deduplicated static shards, enforces limits/errors and registers every manifest weight', async () => {
    const { env: fEnv, fetch } = fontAssets();
    const req = slots('noto-sans-sc', 500, '中文龘中文');
    const loaded = await loadCoverFonts(fEnv, origin, [...req, ...req]);
    expect(loaded.fonts.length).toBeGreaterThan(1);
    expect(fetch).toHaveBeenCalledTimes(loaded.fonts.length);
    expect(await loadCoverFonts(fEnv, origin, [])).toEqual({ fonts: [], families: {} });
    for (const [f, w, v, msg] of [
      ['unknown', 500, '中', '配置无效'],
      ['noto-sans-sc', 123, '中', '字重'],
      ['noto-sans-sc', 500, '\u{10ffff}', '不包含'],
    ] as const)
      await expect(loadCoverFonts(fEnv, origin, slots(f, w, v))).rejects.toThrow(msg);
    const allShards = manifest.fonts[0].shards.map((s) => String.fromCodePoint(s.ranges[0][0])).join('');
    await expect(loadCoverFonts(fEnv, origin, slots('noto-sans-sc', 500, allShards))).rejects.toThrow(
      '超出限制',
    );
    fetch.mockResolvedValueOnce(new Response('', { status: 404 }));
    await expect(loadCoverFonts(fEnv, origin, slots('noto-sans-sc', 500, '中'))).rejects.toThrow(
      '暂时无法加载',
    );
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([0])));
    await expect(loadCoverFonts(fEnv, origin, slots('noto-sans-sc', 500, '中'))).rejects.toThrow('不完整');
    fetch.mockResolvedValueOnce(
      new Response(new Uint8Array([0]), { headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) } }),
    );
    await expect(loadCoverFonts(fEnv, origin, slots('noto-sans-sc', 500, 'A'))).rejects.toMatchObject({
      status: 413,
    });
    // Realistic 23-shard Noto Serif SC title (>2 MiB, matching live #15/#19) loads within 4 MiB budget
    const longSerifTitle = '从被动回答到主动预判：下一代个人助理如何重塑工作节奏、协作边界与数字信任架构观察';
    const loadedSerif = await loadCoverFonts(
      fEnv,
      origin,
      coverText('stillwood', {
        title: longSerifTitle,
        episodeNumber: 15,
        categoryName: '看看外面',
      }),
    );
    const serifBytes = loadedSerif.fonts.reduce((sum, f) => sum + f.byteLength, 0);
    expect(serifBytes).toBeGreaterThan(2 * 1024 * 1024);
    expect(serifBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
    await renderCoverPng(svg('sans-serif', ''), []);
    const renderer = new Renderer();
    try {
      for (const f of manifest.fonts) {
        for (const face of f.shards[0].faces) {
          const l = await loadCoverFonts(fEnv, origin, slots(f.id, face.weight, 'A'));
          const fams = await renderer.registerFont(l.fonts[0]);
          expect(
            fams.flatMap((fm: { faces: { weight: number }[] }) => fm.faces.map((fc) => fc.weight)),
          ).toContain(face.weight);
        }
      }
    } finally {
      renderer.free();
    }
  });

  it('renders sRGB PNG/JPEG, frees renderers on error and guards concurrent renders', async () => {
    const { env: fEnv } = fontAssets();
    const loaded = await loadCoverFonts(fEnv, origin, slots('noto-sans-sc', 500, '中文龘'));
    const jpeg = await renderCoverJpeg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="white"/><text x="100" y="100" font-family="${loaded.families['noto-sans-sc']}" font-weight="500" font-size="64">中文龘</text></svg>`,
      loaded.fonts,
      1200,
      630,
    );
    expect(await sharp(jpeg).metadata()).toMatchObject({
      format: 'jpeg',
      width: 1200,
      height: 630,
      space: 'srgb',
      channels: 3,
      hasAlpha: false,
    });
    const free = vi.spyOn(Renderer.prototype, 'free');
    await expect(renderCoverJpeg(svg('sans-serif', ''), [], 0, 0)).rejects.toBeDefined();
    const first = renderCoverPng(svg(loaded.families['noto-sans-sc'], '中文'), loaded.fonts);
    const second = renderCoverJpeg(svg('sans-serif', ''), [], 1200, 630);
    const [r1, r2] = await Promise.allSettled([first, second]);
    expect(r1.status).toBe('fulfilled');
    expect(r2).toMatchObject({ status: 'rejected', reason: { status: 503 } });
    expect(free).toHaveBeenCalledTimes(2);
  });

  it('renders real art (1400/3000) and share (1200x630) JPEGs and composes all 8 themes', async () => {
    for (const [kind, query, w, h] of [
      ['art', '', 1400, 1400],
      ['art', '?size=3000', 3000, 3000],
      ['share', '', 1200, 630],
    ] as const) {
      const redir = await worker.fetch(new Request(`${origin}/episodes/one/${kind}.jpg${query}`), env);
      expect(redir.status).toBe(302);
      const res = await worker.fetch(new Request(new URL(redir.headers.get('Location') ?? '', origin)), env);
      expect(res.status).toBe(200);
      expect(await sharp(await res.arrayBuffer()).metadata()).toMatchObject({
        format: 'jpeg',
        width: w,
        height: h,
        hasAlpha: false,
      });
    }
    const copy = { title: '下班后，慢慢来', episodeNumber: 1, categoryName: '生活' };
    for (const theme of themeIds) {
      const frame = readFileSync(new URL(`../../public/brand/frames/${theme}.svg`, import.meta.url), 'utf8');
      const { families } = await loadCoverFonts(env, origin, coverText(theme, copy));
      expect(composeCoverSvg(theme, copy, 'data:image/webp;base64,AAAA', frame, families)).toContain(
        '下班后，慢慢来',
      );
    }

    // End-to-end Miniflare/workerd render of a >2 MiB Noto Serif SC title under stillwood
    await env.DB.prepare(
      "UPDATE episodes SET title = '从被动回答到主动预判：下一代个人助理如何重塑工作节奏、协作边界与数字信任架构观察' WHERE id = 'one'",
    ).run();
    const longRedir = await worker.fetch(new Request(`${origin}/episodes/one/art.jpg`), env);
    expect(longRedir.status).toBe(302);
    const longArt = await worker.fetch(
      new Request(new URL(longRedir.headers.get('Location') ?? '', origin)),
      env,
    );
    expect(longArt.status).toBe(200);
    expect(await sharp(await longArt.arrayBuffer()).metadata()).toMatchObject({
      format: 'jpeg',
      width: 1400,
      height: 1400,
      hasAlpha: false,
    });
  });
});

describe('published episode WebP thumbnails', () => {
  const thumbReq = (method = 'GET', query = '') =>
    new Request(`${origin}/media/episode-thumbnails/one/3/stillwood/480.webp${query}`, { method });
  const callThumb = (method = 'GET', ver = '3', width = '480', query = '', bindings = env) =>
    routeEpisodeThumbnail(thumbReq(method, query), bindings, 'one', ver, 'stillwood', width);

  it('resizes all widths and theme aspect ratios through Images binding and handles HEAD', async () => {
    expect(episodeThumbnailWidths).toEqual([240, 480, 960]);
    for (const w of episodeThumbnailWidths) {
      const r = await callThumb('GET', '3', String(w));
      expect(r.status).toBe(200);
      expect(r.headers.get('Content-Type')).toBe('image/webp');
      expect(coverDimensions(new Uint8Array(await r.arrayBuffer()))).toEqual({ width: w, height: w });
    }
    const input = vi.fn();
    expect(
      await (
        await callThumb('HEAD', '3', '480', '', { ...env, IMAGES: { input } as unknown as ImagesBinding })
      ).text(),
    ).toBe('');
    expect(input).not.toHaveBeenCalled();
    for (const theme of themeIds) {
      const r = await routeEpisodeThumbnail(thumbReq(), env, 'one', '3', theme, '240');
      const a = coverArtwork(theme);
      expect(coverDimensions(new Uint8Array(await r.arrayBuffer()))).toEqual({
        width: 240,
        height: Math.round((240 * a.height) / a.width),
      });
    }
  });

  it('enforces validation, auth/visibility and falls back to 302 original on oversize or Images failure', async () => {
    await expect(callThumb('POST')).rejects.toMatchObject({ status: 405 });
    for (const [v, w, q] of [
      ['0', '480', ''],
      ['3', '160', ''],
      ['3', '320', ''],
      ['3', '640', ''],
      ['3', '321', ''],
      ['3', '480', '?x=1'],
    ])
      await expect(callThumb('GET', v, w, q)).rejects.toMatchObject({ status: 400 });
    await expect(routeEpisodeThumbnail(thumbReq(), env, 'one', '3', 'unknown', '480')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      routeEpisodeThumbnail(thumbReq(), env, '%zz', '3', 'stillwood', '480'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(callThumb('GET', '2')).rejects.toMatchObject({ status: 404 });

    // Oversize & Images failure/non-WebP fallback 302
    await putR2Fixture(mf, coverKey, new Uint8Array(20_000_001));
    const over = await callThumb();
    expect(over.status).toBe(302);
    expect(over.headers.get('X-Thumbnail-Status')).toBe('original');
    await putR2Fixture(mf, coverKey, source);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const images of [
      { input: () => ({ transform: () => ({ output: () => Promise.reject(new Error('down')) }) }) },
      {
        input: () => ({
          transform: () => ({
            output: async () => ({
              response: () => new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }),
            }),
          }),
        }),
      },
    ]) {
      const fb = await callThumb('GET', '3', '480', '', {
        ...env,
        IMAGES: images as unknown as ImagesBinding,
      });
      expect(fb.status).toBe(302);
    }
    await env.DB.prepare("UPDATE episodes SET cover_url = '/images/local.webp'").run();
    await expect(callThumb()).rejects.toMatchObject({ status: 404 });
    await env.DB.prepare("UPDATE episodes SET cover_url = '/media/missing.webp'").run();
    await expect(callThumb()).rejects.toMatchObject({ status: 404 });
  });
});
