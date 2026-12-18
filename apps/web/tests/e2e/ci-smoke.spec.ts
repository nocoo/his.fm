import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('https://track-collect.nocoo.cloud/**', (route) => route.abort());
});

test('public SSR pages, navigation, search and health endpoints work against the built bundle', async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const live = await request.get('/api/live');
  expect(live.status()).toBe(200);
  expect(await live.json()).toMatchObject({ status: 'ok', service: 'his.fm' });

  for (const [path, contentType] of [
    ['/robots.txt', 'text/plain'],
    ['/sitemap.xml', 'application/xml'],
    ['/site.webmanifest', 'application/manifest+json'],
    ['/apple-touch-icon.png', 'image/png'],
  ]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['content-type'], path).toContain(contentType);
  }
  expect((await request.get('/episodes/missing-episode')).status()).toBe(404);

  const homeResponse = await page.goto('/');
  expect(homeResponse?.status()).toBe(200);
  expect(homeResponse?.headers()['content-security-policy']).toContain('script-src');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('今天就');
  await expect(page.locator('.episode-card').first()).toBeVisible();
  await expect(page.locator('footer a[href="/login"]')).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .locator('.episode-card img')
        .first()
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);

  await page.getByRole('link', { name: '找一期，歇一会儿' }).click();
  await expect(page).toHaveURL(/\/episodes$/);
  await expect(page.locator('.episode-card')).toHaveCount(2);

  await page
    .getByRole('navigation', { name: '播客栏目' })
    .getByRole('link', { name: '生活留白', exact: true })
    .click();
  await expect(page).toHaveURL(/\/episodes\?category=life$/);
  await expect(page.locator('.episode-card')).toHaveCount(1);

  await page.getByRole('navigation', { name: '播客栏目' }).getByRole('link', { name: /^全部/ }).click();
  await expect(page).toHaveURL(/\/episodes$/);
  await expect(page.locator('.episode-card')).toHaveCount(2);
  await page.getByRole('searchbox', { name: '搜索播客' }).fill('AI 学习');
  await expect(page.locator('.episode-card')).toHaveCount(1);

  await page.getByRole('link', { name: '下班后，还要追多少个 AI？', exact: true }).click();
  await expect(page).toHaveURL(/\/episodes\/manager-notes\/how-many-ai-tools-after-work$/);
  await expect(page.locator('.detail-intro').getByRole('heading', { level: 1 })).toHaveText(
    '下班后，还要追多少个 AI？',
  );
  await expect(page.locator('#reading-panel .episode-topics > li')).toHaveCount(2);
  const bar = await page.locator('.episode-bar').boundingBox();
  if (!bar) throw new Error('Missing episode bar');
  expect(bar.height).toBeLessThanOrEqual(48);

  const apiEpisode = await request.get('/api/episodes/how-many-ai-tools-after-work');
  expect(apiEpisode.ok()).toBe(true);
  const episodeBody = (await apiEpisode.json()) as { episode: Record<string, unknown> };
  expect(episodeBody.episode).not.toHaveProperty('transcript');
  expect(JSON.stringify(episodeBody.episode)).not.toMatch(/逐字稿|transcript/i);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileArt = await page.locator('.detail-art').boundingBox();
  if (!mobileArt) throw new Error('Missing mobile detail art');
  expect(Math.abs(mobileArt.x)).toBeLessThan(1);
  expect(Math.abs(mobileArt.width - 390)).toBeLessThan(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto('/about');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('his.fm');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.goto('/?theme=stillwood');
  const summary = page.locator('.stillwood-broadcast');
  await expect(summary).toContainText('先读摘要');
  await expect(summary.getByRole('button')).toHaveCount(0);
  await page.setViewportSize({ width: 1994, height: 1290 });
  await page.getByRole('link', { name: '回到顶部' }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(summary).toBeInViewport({ ratio: 1 });
  const gap = await page
    .locator('.stillwood-forest')
    .evaluate((el) => window.innerHeight - el.getBoundingClientRect().bottom);
  expect(gap).toBe(0);
  await summary.click();
  await expect(page).toHaveURL(/\/episodes\/manager-notes\/how-many-ai-tools-after-work\?theme=stillwood$/);
  await expect(page.locator('.recording-note')).toContainText('声音正在准备中');
  expect(errors).toEqual([]);
});

test('Stillwood shows readable titles when server-rendered cover assets fail', async ({ page }) => {
  await page.route('**/images/episode-01.webp', (route) => route.fulfill({ status: 404 }));
  await page.goto('/episodes?theme=stillwood');
  const cards = page.locator('.stillwood-episode');
  await expect(cards.first().locator('.episode-art')).toBeHidden();
  await expect(cards.first().locator('h2')).toHaveCSS('position', 'static');
  await expect(cards.last().locator('.framed-cover-copy')).toBeVisible();

  await page.route('**/brand/frames/stillwood.svg', (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await expect(cards.last().locator('.episode-art')).toBeHidden();
  await expect(cards.last().locator('h2')).toHaveCSS('position', 'static');
});

test('login shell renders and preserves theme preference without page errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.addInitScript(() => localStorage.setItem('hisfm-theme', 'dark'));
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect(page.getByRole('heading', { name: '欢迎回到工作室' })).toBeVisible();
  expect(errors).toEqual([]);
});
