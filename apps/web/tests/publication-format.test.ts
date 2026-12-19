import { describe, expect, it } from 'bun:test';
import { cleanText, formatReading, formatWechat, formatXiaoyuzhou } from '../src/shared/publication-format';

const content = {
  title: '下班之后',
  summary: '一段介绍',
  lead: '**把今天停在这里。**',
  topics: [
    { title: '00:00 从工作回到生活', detail: '', sourceUrls: [] },
    { title: '03:20 找回自己的节奏', detail: '', sourceUrls: [] },
  ],
  researchNote: '',
  credits: '',
  body: '',
  transcript:
    '# 下班之后\n\n一段 **温和** 的话，读一读 [原始资料](https://example.com/?a=1&b=2)。\n\n再看[原文](https://example.com/?a=1&b=2)。\n\n<script>alert(1)</script>\n\n![追踪](https://evil.example/pixel)\n\n[危险链接](javascript:alert(1))',
  assets: {
    cover: {
      url: 'https://f.no.mt/covers/test.webp',
      key: 'covers/test.webp',
      mimeType: 'image/webp',
      size: 100,
      scriptVersion: 1,
      createdAt: '',
    },
    audio: null,
  },
  sources: [{ id: 'source-1', type: 'url' as const, title: '材料', content: 'https://example.com/?a=1&b=2' }],
};

describe('publication and reading formatters', () => {
  it('formats Xiaoyuzhou, WeChat and plain text safely while deduplicating links', () => {
    const xyz = formatXiaoyuzhou(content);
    expect(xyz).toContain('00:00 从工作回到生活');
    expect(xyz).toContain('• 03:20');
    expect(xyz).toContain('把今天停在这里。');
    expect(xyz).not.toMatch(/<[^>]+>|\*\*|^# /m);

    const wc = formatWechat(content);
    expect(wc.html).toContain('https://f.no.mt/covers/test.webp');
    expect(wc.html).toContain('[1]');
    expect(wc.html).not.toMatch(/\[2\]|<script|evil\.example|javascript:/);
    expect(wc.text).toContain('参考资料\n[1] https://example.com/?a=1&b=2');

    const md =
      '## 小标题\n\n> 引用 *轻轻* ~~过去~~ `code`\n\n1. 第一步\n2. 第二步\n\n---\n\n| 时间 | 事情 |\n| --- | --- |\n| 今天 | 喝水 |\n\n```ts\nconst x = 1;\n```\n\n换行  \n继续\n\nhttps://example.com\n\n[普通](https://example.org)\n\n[相对](/test)\n\n[凭据](https://user:pass@example.org)\n\n[定义]: https://example.org';
    const txt = cleanText(md);
    expect(txt).toContain('时间 / 事情\n今天 / 喝水');
    expect(txt).toContain('普通（https://example.org/）');
    expect(txt).not.toContain('user:pass');
    const richWc = formatWechat({
      ...content,
      transcript: md,
      sources: [
        { id: 's2', type: 'text', title: '', content: '正文' },
        { id: 's3', type: 'url', title: '', content: 'https://new.example' },
      ],
      assets: { cover: null, audio: null },
    });
    expect(richWc.html).toContain('<pre style=');
    expect(richWc.html).toContain('https://new.example/');

    const empty = { ...content, transcript: '', assets: { cover: null, audio: null }, sources: [] };
    expect(formatWechat(empty)).toEqual({ html: expect.not.stringContaining('<img'), text: '\n\nhis.fm' });
    expect(
      formatWechat({
        ...content,
        assets: { ...content.assets, cover: { ...content.assets.cover, url: 'javascript:alert(1)' } },
        sources: [{ id: 's4', type: 'url', title: '', content: 'invalid' }],
      }).html,
    ).not.toContain('<img');
    expect(cleanText('')).toBe('');
  });

  it('renders safe long-form reading HTML with links, lists, tables and XSS stripping', () => {
    const html = formatReading(
      '# 标题\n\n> 引用\n\n- 细节\n\n1. 第一\n2. 第二\n\n**粗** *斜*\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n[来源](https://example.com/?a=1&b=2)\n\n<https://other.example/foo>\n\n详见 https://third.example/bar 结束',
    );
    for (const frag of [
      '<h1>标题</h1>',
      '<blockquote>',
      '<li>细节</li>',
      '<ol>',
      '<strong>粗</strong>',
      '<em>斜</em>',
      '<table>',
      'href="https://example.com/?a=1&amp;b=2"',
      'href="https://other.example/foo"',
      'href="https://third.example/bar"',
      'rel="noopener noreferrer"',
    ])
      expect(html).toContain(frag);
    const safe = formatReading(
      `${content.transcript}\n\n[账户](https://user:pass@example.org)\n\n[相对](/admin)\n\n<iframe src="https://evil.example"></iframe>\n\n\`<script>code</script>\``,
    );
    expect(safe).not.toMatch(/<script|<iframe|<img|javascript:|user:pass|href="\/admin|evil\.example/);
    expect(safe).toContain('&lt;script&gt;code&lt;/script&gt;');
    expect(formatReading('')).toBe('');
  });
});
