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
        categories: [
          { id: 'test-category', name: '测试栏目', description: '', icon: 'radio', color: 'forest' },
        ],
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
  const audio = page.locator('.his-audio-player audio');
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
