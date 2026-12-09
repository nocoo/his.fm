import { describe, expect, it } from 'vitest';
import {
  initialPromptSlotTitles,
  mergePromptSlots,
  orderedPromptSlots,
  type PromptSlotInput,
  promptSlotCreateSchema,
  promptSlotIdSchema,
  promptSlotInputSchema,
  promptSlotInputsSchema,
  promptSlotPatchSchema,
  promptSlotProjectionSchema,
  promptSlotReplaceSchema,
  promptSlotSchema,
  promptSlotTableSchema,
  synthesizePromptSlots,
} from './prompt-slots.ts';

const slot = (input: Partial<PromptSlotInput> = {}): PromptSlotInput => ({
  id: 'editor',
  title: 'Editor',
  body: 'Original Markdown.\n',
  order: 0,
  enabled: true,
  mode: 'append',
  ...input,
});

describe('prompt slot schemas', () => {
  it('validates IDs, limits, skills bodies, projections and optimistic mutation payloads', () => {
    expect(Object.keys(initialPromptSlotTitles)).toEqual([
      'positioning',
      'editor',
      'collector',
      'voice',
      'cover',
      'producer',
      'brand',
      'skills',
    ]);
    for (const id of ['a', 'editor', 'custom-role-2', '123', 'a'.repeat(80)]) {
      expect(promptSlotIdSchema.parse(id)).toBe(id);
    }
    for (const id of ['', 'Editor', '-a', 'a-', 'a--b', 'a_b', 'a/b', '编辑', 'a'.repeat(81)]) {
      expect(promptSlotIdSchema.safeParse(id).success).toBe(false);
    }

    const oversized = slot({ body: 'x'.repeat(240002) });
    expect(promptSlotProjectionSchema.parse(oversized)).toEqual(oversized);
    expect(promptSlotInputSchema.safeParse(oversized).success).toBe(false);

    const padded = slot({ title: '  Editor  ', body: '\r\n  Original.  \r\n' });
    expect(promptSlotInputSchema.parse(padded)).toEqual({ ...padded, title: 'Editor' });
    expect(
      promptSlotInputSchema.safeParse(slot({ title: 'a'.repeat(120), body: 'a'.repeat(120000) })).success,
    ).toBe(true);
    for (const bad of [
      { title: '' },
      { title: '  ' },
      { title: 'a'.repeat(121) },
      { body: 'a'.repeat(120001) },
      { body: null },
      { order: -1 },
      { order: 0.5 },
      { order: 10001 },
      { enabled: 1 },
      { mode: 'merge' },
      { extra: 1 },
    ]) {
      expect(promptSlotInputSchema.safeParse({ ...slot(), ...bad }).success).toBe(false);
    }

    const saved = { ...slot(), version: 1, updatedAt: '2026-10-18T00:00:00.000Z', updatedBy: 'owner' };
    expect(promptSlotSchema.parse(saved)).toEqual(saved);
    expect(promptSlotSchema.safeParse({ ...saved, version: 0 }).success).toBe(false);
    expect(promptSlotTableSchema.parse({ version: 0, initialized: false, slots: [] }).initialized).toBe(
      false,
    );
    expect(promptSlotTableSchema.safeParse({ version: -1, initialized: true, slots: [] }).success).toBe(
      false,
    );

    const max64 = Array.from({ length: 64 }, (_, i) => slot({ id: `slot-${i}` }));
    expect(promptSlotInputsSchema.safeParse(max64).success).toBe(true);
    expect(promptSlotInputsSchema.safeParse([...max64, slot({ id: 'extra' })]).success).toBe(false);
    expect(promptSlotInputsSchema.safeParse([slot(), slot()]).success).toBe(false);
    const large4 = Array.from({ length: 4 }, (_, i) => slot({ id: `s-${i}`, body: 'a'.repeat(100000) }));
    expect(promptSlotInputsSchema.safeParse(large4).success).toBe(true);
    expect(promptSlotInputsSchema.safeParse([...large4, slot({ id: 'extra', body: 'a' })]).success).toBe(
      false,
    );

    for (const ok of ['', '\n\r\n', 'web-perf', '\r\n web-perf \r\nowner/repo.name_2\n']) {
      expect(promptSlotInputsSchema.safeParse([slot({ id: 'skills', body: ok })]).success).toBe(true);
    }
    for (const bad of ['## skills', '- web-perf', 'Use it.', '技能', 'a b', '_name']) {
      expect(promptSlotInputsSchema.safeParse([slot({ id: 'skills', body: bad })]).success).toBe(false);
    }

    expect(promptSlotReplaceSchema.parse({ version: 0, slots: [slot()] }).version).toBe(0);
    expect(promptSlotReplaceSchema.safeParse({ slots: [] }).success).toBe(false);
    expect(promptSlotCreateSchema.parse({ ...slot(), version: 0 }).version).toBe(0);
    expect(promptSlotCreateSchema.safeParse(slot()).success).toBe(false);
    expect(promptSlotPatchSchema.parse({ version: 2, body: '' })).toEqual({ version: 2, body: '' });
    expect(promptSlotPatchSchema.safeParse({ version: 2 }).success).toBe(false);
    expect(promptSlotPatchSchema.safeParse({ version: 2, id: 'x' }).success).toBe(false);
  });
});

describe('ordering, synthesis and merging', () => {
  it('orders by order then ID, synthesizes enabled nonempty bodies and merges channel/category slots', () => {
    const a = { ...slot({ id: 'alpha', order: 2 }), version: 2 };
    const z = { ...slot({ id: 'zebra', order: 2 }), version: 1 };
    const first = { ...slot({ id: 'first', order: 0 }), version: 4 };
    expect(orderedPromptSlots([z, a, first])).toEqual([first, a, z]);

    expect(
      synthesizePromptSlots([
        slot({ id: 'second', title: 'Second', order: 1, body: 'Second.\n' }),
        slot({ id: 'disabled', enabled: false, body: 'Hidden' }),
        slot({ id: 'empty', body: '' }),
        slot({ id: 'first', title: 'First', body: '\n First.  \n' }),
      ]),
    ).toBe('## First\n\n\n First.  \n\n\n## Second\n\nSecond.\n');
    expect(synthesizePromptSlots([])).toBe('');

    const channel = [
      slot({ title: 'Global', order: 9, body: 'Global.\n' }),
      slot({ id: 'voice', enabled: false }),
    ];
    const category = [slot({ title: 'Local', order: 1, body: '\nLocal.' })];
    expect(mergePromptSlots(channel, category)).toEqual([
      slot({ title: 'Local', order: 1, body: 'Global.\n\n\n\nLocal.' }),
    ]);
    expect(mergePromptSlots([slot({ body: 'G' })], [slot({ mode: 'override', body: '' })])).toEqual([
      slot({ mode: 'override', body: '' }),
    ]);
    expect(mergePromptSlots(channel, [slot({ enabled: false, mode: 'override', body: 'X' })])).toEqual([
      channel[0],
    ]);
    expect(mergePromptSlots([slot({ body: '' })], [slot({ body: 'Local.' })])).toEqual([
      slot({ body: 'Local.' }),
    ]);
    expect(mergePromptSlots([slot({ body: 'Global.' })], [slot({ body: '' })])).toEqual([
      slot({ body: 'Global.' }),
    ]);
    expect(mergePromptSlots([], [slot({ body: 'Only.' })])).toEqual([slot({ body: 'Only.' })]);
    const stored = { ...slot(), version: 9, updatedAt: '2026-10-18', updatedBy: 'owner' };
    expect(
      promptSlotInputSchema.safeParse(mergePromptSlots([stored], [{ ...stored, body: 'Cat.' }])[0]).success,
    ).toBe(true);
  });
});
