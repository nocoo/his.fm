import { randomUUID } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { e2eOrigin } from './origin';

async function devLogin(page: Page) {
  expect((await page.request.post('/admin/api/dev-login', { headers: { Origin: e2eOrigin() } })).ok()).toBe(
    true,
  );
}

test('real local production saves, approves, reopens and deletes cleanly', async ({ page }) => {
  await devLogin(page);
  const slug = `cms-e2e-${randomUUID()}`;
  let id = '';
  try {
    await page.goto('/admin/productions/new');
    await page.getByLabel('节目标题', { exact: true }).fill('真实接口节目管理验收');
    await page.getByLabel('链接名称', { exact: true }).fill(slug);
    await page.getByLabel('期数', { exact: true }).fill('99002');
    await page.getByLabel('创作意图', { exact: true }).fill('验证保存、审批和重开均为显式操作。');
    await page.getByRole('button', { name: '添加素材', exact: true }).click();
    await page.getByRole('combobox', { name: '素材 1 类型' }).click();
    await page.getByRole('option', { name: '文本素材', exact: true }).click();
    await page
      .getByRole('textbox', { name: '素材正文', exact: true })
      .fill('这是本地接口验收的临时测试素材。');
    await page.getByRole('button', { name: '完成编辑', exact: true }).click();
    const creation = page.waitForResponse(
      (res) => res.url().endsWith('/admin/api/productions') && res.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '保存选题', exact: true }).click();
    const created = await creation;
    expect(created.status()).toBe(201);
    id = (await created.json()).production.id;
    await expect(page).toHaveURL(new RegExp(`/admin/productions/${id}$`));

    await page.getByRole('tab', { name: '发布', exact: true }).click();
    await expect(page.getByRole('button', { name: '记录已发布', exact: true })).toBeDisabled();
    await page.getByRole('tab', { name: '资料与素材', exact: true }).click();
    await page.getByRole('button', { name: '标记选题完成', exact: true }).click();
    await page.getByRole('tab', { name: '逐字稿', exact: true }).click();
    await page
      .getByRole('textbox', { name: '完整逐字稿', exact: true })
      .fill('你好，这是本地工作室真实接口验收的完整文稿。');
    await page.getByRole('button', { name: '标记逐字稿完成', exact: true }).click();
    await expect(page.getByRole('button', { name: '逐字稿已确认', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '重新打开逐字稿', exact: true }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: '重新打开已批准内容', exact: true })
      .click();
    await page.reload();
    await expect(page.locator('.studio-transcript:visible')).toContainText('真实接口验收的完整文稿');
    await expect(page.getByRole('button', { name: '标记逐字稿完成', exact: true })).toBeEnabled();
  } finally {
    if (id) {
      const status = await page.evaluate(async (pid) => {
        const path = `/admin/api/productions/${pid}`;
        const { production } = (await (await fetch(path)).json()) as { production: { version: number } };
        return (await fetch(`${path}?version=${production.version}`, { method: 'DELETE' })).status;
      }, id);
      expect(status).toBe(204);
    }
  }
});

test('editor can create, edit, publish, delete standalone episode and log out', async ({ page, browser }) => {
  const slug = `e2e-${randomUUID()}`;
  const title = `验收专用节目 ${slug}`;
  const editedTitle = `验收后的节目 ${slug}`;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let id: string | undefined;
  await page.goto('/login');
  await page.getByRole('button', { name: '进入本地工作室' }).click();
  await expect(page).toHaveURL(/\/admin\/?$/);
  const publicContext = await browser.newContext({ baseURL: new URL(page.url()).origin });
  const publicPage = await publicContext.newPage();
  try {
    await page.goto('/admin/productions/new');
    await page.getByRole('link', { name: '直接录入成品', exact: true }).click();
    await expect(page.locator('#episode-form')).toBeVisible();
    await page.getByLabel('节目标题', { exact: true }).fill(title);
    await page.getByLabel('摘要', { exact: true }).fill('端到端验收临时节目。');
    await page.getByLabel('逐字稿', { exact: true }).fill('你好，欢迎收听 his.fm。');
    await page.getByLabel('研究边界', { exact: true }).fill('测试来源：本地浏览器验收。');
    await page.getByLabel('期数', { exact: true }).fill('99001');
    await page.getByLabel('链接名称', { exact: true }).fill(slug);
    const creation = page.waitForResponse(
      (res) => new URL(res.url()).pathname === '/admin/api/episodes' && res.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '保存节目', exact: true }).click();
    const created = await creation;
    expect(created.status()).toBe(201);
    id = (await created.json()).episode.id;
    await expect(page).toHaveURL(new RegExp(`/admin/episodes/${id}$`));

    await page.getByLabel('节目标题', { exact: true }).fill(editedTitle);
    await page.getByRole('combobox', { name: '发布状态' }).click();
    await page.getByRole('option', { name: '发布 · 所有人可见' }).click();
    await page.getByLabel('发布时间', { exact: true }).fill('2026-09-25T12:30');
    const pub = page.waitForResponse(
      (res) => res.url().endsWith(`/admin/api/episodes/${id}`) && res.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: '保存节目', exact: true }).click();
    expect((await pub).status()).toBe(200);
    await publicPage.goto(`/episodes/${slug}`);
    await expect(publicPage.getByRole('heading', { name: editedTitle, exact: true })).toBeVisible();

    await page.getByRole('link', { name: '返回节目库', exact: true }).click();
    await page.getByRole('textbox', { name: '搜索节目' }).fill(slug);
    await page.getByRole('button', { name: `删除 ${editedTitle}`, exact: true }).click();
    const del = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === `/admin/api/episodes/${id}` && res.request().method() === 'DELETE',
    );
    await page.getByRole('button', { name: '确认删除' }).click();
    expect((await del).status()).toBe(204);
    id = undefined;

    await page.getByRole('button', { name: '退出登录', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(errors).toEqual([]);
  } finally {
    try {
      if (id) {
        await page.evaluate(async (eid) => {
          const path = `/admin/api/episodes/${eid}`;
          const read = await fetch(path);
          if (read.ok) {
            const { episode } = (await read.json()) as { episode: { version: number } };
            await fetch(`${path}?version=${episode.version}`, { method: 'DELETE' });
          }
        }, id);
      }
    } finally {
      await publicContext.close();
    }
  }
});

test('studio management routes load cleanly against the real local backend', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await devLogin(page);
  for (const path of [
    '/admin',
    '/admin/appearance',
    '/admin/channel',
    '/admin/categories',
    '/admin/seo',
    '/admin/storage',
    '/admin/voice-preview',
    '/admin/connections',
    '/admin/bumpers',
  ]) {
    await page.goto(path);
    await expect(page.locator('.admin-shell')).toBeVisible();
  }
  expect(errors).toEqual([]);
});
