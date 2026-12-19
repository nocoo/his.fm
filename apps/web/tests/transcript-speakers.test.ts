import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_READING_LABEL_PREFIX,
  formatReading,
  formatWechat,
  sanitizeReadingIdPrefix,
} from '../src/shared/publication-format';

const wechatInput = (transcript: string) => ({
  title: '测试',
  summary: '',
  lead: '',
  topics: [],
  researchNote: '',
  credits: '',
  body: '',
  transcript,
  assets: { cover: null, audio: null },
  sources: [],
});

describe('transcript speaker rendering', () => {
  const transcript =
    '**主播：** 先说一句。\n\n接着同一段的第二句。\n\n**预言家：** 回应一句。\n\n**旁白：** 保持 Markdown。';

  it('renders admin reading and WeChat preview with speaker blocks and distinct label prefixes', () => {
    const html = formatReading(transcript);
    expect(html).toContain('class="studio-transcript-block"');
    expect(html).toContain('data-speaker="主播"');
    expect(html).toContain('接着同一段的第二句。');
    expect(html).not.toContain('<strong>主播：</strong>');
    expect(html).toContain('<strong>旁白：</strong>');
    expect(html).not.toContain('aria-hidden');
    expect(html).toContain('role="group"');
    const defaultPrefix = sanitizeReadingIdPrefix(DEFAULT_READING_LABEL_PREFIX);
    expect(html).toContain(`aria-labelledby="${defaultPrefix}-0"`);
    expect(formatReading('**主播：** 一', { idPrefix: 'reading-view-a' })).toContain(
      `id="${sanitizeReadingIdPrefix('reading-view-a')}-0"`,
    );
    expect(sanitizeReadingIdPrefix(':r1:')).toBe('_3a_r1_3a_');
    expect(sanitizeReadingIdPrefix('«r1»')).toBe('_ab_r1_bb_');
    expect(sanitizeReadingIdPrefix('')).toBe(DEFAULT_READING_LABEL_PREFIX);

    const { html: wechat } = formatWechat(wechatInput(transcript));
    expect(wechat).toContain('data-speaker="主播"');
    expect(wechat).toContain('data-speaker="预言家"');
    expect(wechat).toContain('接着同一段的第二句。');
    expect(wechat).not.toContain('<strong>主播：</strong>');
    expect(wechat).toContain('<strong>旁白：</strong>');
  });

  it('handles glued labels, code fences, reference links and plain markdown', () => {
    const glued = '**主播：**请看[来源][ref]。\n\n**预言家：** 收尾。\n\n[ref]: https://example.com/path';
    const reading = formatReading(glued);
    expect(reading).toContain('data-speaker="主播"');
    expect(reading).toContain('href="https://example.com/path"');
    expect(reading).not.toContain('<strong>主播：</strong>');
    expect(reading).not.toMatch(/<p>\[ref\]:/);

    const { html: wechat } = formatWechat(wechatInput(glued));
    expect(wechat).toContain('https://example.com/path');
    expect(wechat).toContain('[1]');
    expect(wechat).toContain('参考资料');

    expect(formatReading('**主播：** 见[来源][n]\n\n> [n]: https://blockquote.example/path')).toContain(
      'href="https://blockquote.example/path"',
    );
    expect(formatReading('```\n**主播：** 代码\n```\n\n**主播：** 正文')).toContain('data-speaker="主播"');
    const plain = formatReading('# 下班之后\n\n一段 **温和** 的话，[链接](https://example.com)。');
    expect(plain).toContain('<h1>下班之后</h1>');
    expect(plain).toContain('href="https://example.com/"');
    expect(plain).not.toContain('studio-transcript-block');
  });
});
