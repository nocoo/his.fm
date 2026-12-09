import { describe, expect, it } from 'vitest';
import { mentionSchema, mentionsSchema } from '../src/shared/mentions';
import { podcastEpisodeMentionsJsonLd } from '../src/shared/seo-jsonld';

describe('mentions schema and json-ld', () => {
  it('requires name and description, accepts optional https url, and builds Thing JSON-LD', () => {
    const full = {
      name: 'HowToLiveBetter',
      description: '一本关于生活节奏的开放读物。',
      url: 'https://github.com/eternity4719/HowToLiveBetter',
    };
    expect(mentionSchema.parse(full)).toEqual(full);
    expect(mentionSchema.parse({ name: '散步', description: '没有链接也可以只写说明。' })).toEqual({
      name: '散步',
      description: '没有链接也可以只写说明。',
    });
    expect(mentionsSchema.safeParse([{ name: 'A', description: 'B', note: 'old' }]).success).toBe(false);
    expect(mentionSchema.safeParse({ name: 'A', description: 'B', url: 'http://example.com' }).success).toBe(
      true,
    );
    expect(
      mentionSchema.safeParse({ name: 'A', description: 'B', url: 'https://user:pass@example.com' }).success,
    ).toBe(false);
    expect(mentionSchema.safeParse({ name: 'A', description: 'B', url: 'not-a-url' }).success).toBe(false);
    expect(podcastEpisodeMentionsJsonLd([full, { name: '散步', description: '说明' }])).toEqual([
      { '@type': 'Thing', ...full },
      { '@type': 'Thing', name: '散步', description: '说明' },
    ]);
  });
});
