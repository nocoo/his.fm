import { expect, type Locator, type Page, type Route, test } from '@playwright/test';
import { type Episode, projectPublicEpisode } from '../../src/shared/episode';
import { siteSeoSchema } from '../../src/shared/seo';

function silentWav(seconds: number) {
  const sampleRate = 8000;
  const bytes = seconds * sampleRate * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

const recordings = new Map([
  ['/media/player-first.wav', silentWav(90)],
  ['/media/player-second.wav', silentWav(45)],
]);
const cover = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
const episodes: Episode[] = [
  ['first', '播放器交互测试'],
  ['second', '另一段测试音频'],
].map(([id, title], index) => ({
  id,
  version: 1,
  slug: `player-${id}`,
  episodeNumber: index + 1,
  title,
  summary: '静音测试音频。',
  transcript: '播放器测试文稿。',
  showNotes: '播放器测试摘要。',
  lead: '',
  researchNote: '',
  credits: '',
  body: '',
  topics: [],
  coverUrl: '/images/player-test.png',
  category: 'test-category',
  tags: ['测试'],
  mentions: [],
  seo: {},
  durationSeconds: index ? 45 : 90,
  audioUrl: `/media/player-${id}.wav`,
  status: 'published',
  featured: !index,
  publishedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}));

async function fulfillAudio(route: Route, body: Buffer) {
  const range = route.request().headers().range;
  const headers: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Content-Type': 'audio/wav',
    'Cache-Control': 'no-store',
  };
  if (!range) return route.fulfill({ status: 200, headers, body });
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, body.length - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
  const slice = body.subarray(start, end + 1);
  return route.fulfill({
    status: 206,
    headers: {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${body.length}`,
      'Content-Length': String(slice.length),
    },
    body: slice,
  });
}

async function mockPlayer(page: Page) {
  await page.route('https://track-collect.nocoo.cloud/**', (r) => r.abort());
  await page.route('**/api/appearance', (r) => r.fulfill({ json: { appearance: { theme: 'interval' } } }));
  await page.route('**/api/categories', (r) =>
    r.fulfill({
      json: {
        categories: [{ id: 'test-category', name: '测试栏目', icon: 'mic', color: 'teal', seo: {} }],
      },
    }),
  );
  await page.route('**/api/site-seo', (r) => r.fulfill({ json: { seo: siteSeoSchema.parse({}) } }));
  await page.route('**/api/episodes', (r) => {
    const origin = new URL(r.request().url()).origin;
    return r.fulfill({ json: { episodes: episodes.map((item) => projectPublicEpisode(item, origin)) } });
  });
  await page.route('**/api/episodes/**', (r) => {
    const url = new URL(r.request().url());
    const slug = url.pathname.split('/').pop();
    const episode = episodes.find((item) => item.slug === slug);
    return episode
      ? r.fulfill({ json: { episode: projectPublicEpisode(episode, url.origin) } })
      : r.fulfill({ status: 404 });
  });
  await page.route('**/images/player-test.png', (r) => r.fulfill({ contentType: 'image/png', body: cover }));
  await page.route('**/media/player-*.wav', (r) => {
    const body = recordings.get(new URL(r.request().url()).pathname);
    return body ? fulfillAudio(r, body) : r.fulfill({ status: 404 });
  });
}

async function ready(page: Page, seconds = 90) {
  const audio = page.locator('.public-site audio');
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.duration)).toBe(seconds);
  await expect(page.getByRole('slider', { name: '播放进度（秒）' })).toBeEnabled();
  return audio;
}

async function nearTime(audio: Locator, expected: number) {
  await expect
    .poll(
      () => audio.evaluate((el: HTMLAudioElement, exp: number) => Math.abs(el.currentTime - exp), expected),
      {
        timeout: 5000,
      },
    )
    .toBeLessThan(2);
}

test('custom player supports playback, seek, volume, speed and MediaSession metadata', async ({ page }) => {
  await mockPlayer(page);
  await page.goto('/episodes/player-first?theme=interval');
  const player = page.getByRole('region', { name: '音频播放器：播放器交互测试' });
  const audio = await ready(page);
  await expect(audio).toBeHidden();

  const slider = player.getByRole('slider', { name: '播放进度（秒）' });
  await slider.focus();
  await slider.press('End');
  await nearTime(audio, 90);
  await slider.press('ArrowLeft');
  await expect(slider).toHaveAttribute('aria-valuenow', '89');
  await slider.press('Home');
  await nearTime(audio, 0);

  await player.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(false);
  await expect
    .poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title ?? null))
    .toBe('播放器交互测试');
  await player.getByRole('button', { name: '暂停', exact: true }).click();
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
  await player.getByRole('button', { name: '静音', exact: true }).click();
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.muted)).toBe(true);
  await player.getByRole('button', { name: /播放速度/ }).click();
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.playbackRate)).toBe(1.25);
  await expect(player.locator('.his-audio-cover .framed-cover-image')).toHaveAttribute('draggable', 'false');
});

test.describe('Stillwood', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await mockPlayer(page);
    await page.route('https://f.no.mt/images/identity/**', (r) =>
      r.fulfill({ contentType: 'image/png', body: cover }),
    );
    await page.route('/?theme=stillwood', async (route) => {
      const response = await route.fetch();
      // Use the mocked catalogue instead of the local database's SSR snapshot.
      const body = (await response.text()).replace(
        /<div id="root">.*?<script id="public-data".*?<\/script>/s,
        '<div id="root"></div>',
      );
      await route.fulfill({ response, body });
    });
    await page.goto('/?theme=stillwood');
  });

  test('aligns framed covers, summaries and the search field to the same columns', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const cards = page.locator('#episodes .episode-card');
    await expect(cards.locator('.framed-cover-overlay')).toHaveCount(2);
    await expect(cards.locator('.framed-cover-copy')).toHaveCount(2);
    const bounds = (items: Element[]) => items.map((item) => item.getBoundingClientRect());
    const [first, second] = await cards.locator('.framed-cover').evaluateAll(bounds);
    const [intro, nextIntro] = await cards.locator('p').evaluateAll(bounds);
    expect(first.width).toBeGreaterThan(0);
    expect(first.width).toBeCloseTo(second.width, 0);
    expect(first.bottom).toBeCloseTo(second.bottom, 0);
    expect(intro.top).toBeGreaterThan(first.bottom);
    expect(intro.top).toBeCloseTo(nextIntro.top, 0);

    await page.getByRole('link', { name: '找一期，歇一会儿' }).click();
    await expect(page.locator('.catalogue .framed-cover-copy')).toHaveCount(2);
    const search = await page.getByRole('search').evaluate((el) => el.getBoundingClientRect());
    const grid = await page.locator('.episode-grid').evaluate((el) => el.getBoundingClientRect());
    expect(search.width).toBeCloseTo(first.width, 0);
    expect(search.right).toBeCloseTo(grid.right, 0);
  });

  test('lights the window only on playback and keeps the same track until another is played', async ({
    page,
  }) => {
    const hero = page.locator('.stillwood-hero');
    const broadcast = hero.locator('.stillwood-broadcast');
    const play = broadcast.getByRole('button', { name: /^播放/ });
    const audio = page.locator('.public-site audio');
    await expect(play).toBeInViewport({ ratio: 1 });
    await expect(audio).toHaveCount(1);
    await expect(audio).not.toHaveAttribute('src');

    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/media/player-first.wav', async (route) => {
      await pending;
      await route.fallback();
    });
    await play.click();
    await expect(audio).toHaveJSProperty('paused', false);
    await expect(broadcast.getByRole('status')).toHaveText('正在加载音频…');
    await expect(hero).not.toHaveAttribute('data-playing', 'true');
    release();
    await expect(hero).toHaveAttribute('data-playing', 'true');
    await broadcast.getByRole('button', { name: /^暂停/ }).click();
    await expect(hero).not.toHaveAttribute('data-playing', 'true');
    const seek = broadcast.getByRole('slider', { name: '播放进度（秒）' });
    await seek.press('Home');
    await seek.press('PageUp');
    await nearTime(audio, 10);
    await expect(seek).toHaveAttribute('aria-valuetext', '0:10 / 1:30');
    await play.click();
    await broadcast.getByRole('link', { name: '播放器交互测试', exact: true }).click();
    const player = page.getByRole('region', { name: '音频播放器：播放器交互测试' });
    await expect(player).toHaveAttribute('data-state', 'playing');
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(8);

    await page.getByRole('navigation', { name: '节目导航' }).getByRole('link', { name: '全部播客' }).click();
    const mini = page.locator('.mini-player');
    await expect(mini).toBeInViewport();
    await mini.getByRole('button', { name: /^暂停/ }).click();
    await expect(audio).toHaveJSProperty('paused', true);
    await mini.getByRole('button', { name: /^播放/ }).click();
    await page.getByRole('link', { name: '另一段测试音频', exact: true }).click();
    const next = page.getByRole('region', { name: '音频播放器：另一段测试音频' });
    await expect(next).toBeVisible();
    const nextSeek = next.getByRole('slider', { name: '播放进度（秒）' });
    await nextSeek.press('PageUp');
    await expect(nextSeek).toHaveAttribute('aria-valuenow', '10');
    await expect(audio).toHaveAttribute('src', /player-first\.wav$/);
    await expect(audio).toHaveJSProperty('paused', false);
    await next.getByRole('button', { name: '播放', exact: true }).click();
    await expect(audio).toHaveAttribute('src', /player-second\.wav$/);
    await expect(audio).toHaveJSProperty('duration', 45);
    await expect(audio).toHaveJSProperty('paused', false);
    await nearTime(audio, 10);
  });

  test('keeps menu and search result focus in keyboard order on navigation', async ({ page }) => {
    const menu = page.getByRole('button', { name: '主导航' });
    await menu.press('Enter');
    await menu.press('Tab');
    const home = page.getByRole('link', { name: '首页', exact: true });
    await expect(home).toBeFocused();
    await home.press('Escape');
    await expect(menu).toBeFocused();
    const pick = page.locator('#episodes').getByRole('link', { name: episodes[0].title, exact: true });
    await expect(pick).toContainText(episodes[0].summary);
    await page.getByRole('link', { name: '找一期，歇一会儿' }).click();
    const search = page.getByRole('searchbox', { name: '搜索播客' });
    await search.pressSequentially('另一段');
    await expect(page).toHaveURL((url) => url.searchParams.get('q') === '另一段');
    const result = page.getByRole('link', { name: '另一段测试音频', exact: true });
    await expect(result).toContainText('1 分钟');
    await result.getByText(episodes[1].summary, { exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('另一段测试音频');
    await expect(page.locator('.related-episodes .framed-cover-copy')).toBeVisible();
    await page.goBack();
    await expect(search).toHaveValue('另一段');
    await expect(result).toBeFocused();
  });
});
