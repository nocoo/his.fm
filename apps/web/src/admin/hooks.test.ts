// @vitest-environment happy-dom
import type { PromptSlotTable } from '@his-fm/contracts';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'bun:test';
import { usePromptSlots } from './channel/usePromptSlots';
import { useAppearancePreviews } from './hooks';
import { slotInputs } from './model';
import { ApiError, appearanceService, type CoverPreviewSource, promptSlotsService } from './service';

vi.mock('./environment', () => ({ getEnvironment: () => 'local' }));
vi.mock('react-router', async (orig) => ({
  ...(await orig<typeof import('react-router')>()),
  useBeforeUnload: vi.fn(),
}));

let root: Root;
let container: HTMLDivElement;
const initial: PromptSlotTable = {
  version: 3,
  initialized: true,
  slots: [
    {
      id: 'editor',
      title: '编辑',
      body: 'saved',
      order: 0,
      enabled: true,
      mode: 'override',
      version: 1,
      updatedAt: 'now',
      updatedBy: 'owner',
    },
  ],
};
const storageKey = 'hisfm-prompt-slots-draft:local:channel';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let promptVm: ReturnType<typeof usePromptSlots>;
let previewsVm: ReturnType<typeof useAppearancePreviews>;
function PromptHost({ categoryId = null, active = true }: { categoryId?: string | null; active?: boolean }) {
  promptVm = usePromptSlots(categoryId, active);
  return null;
}
function PreviewsHost() {
  previewsVm = useAppearancePreviews();
  return null;
}

describe('usePromptSlots', () => {
  const mount = (props: Parameters<typeof PromptHost>[0] = {}) =>
    act(async () => root.render(createElement(PromptHost, props)));
  const edit = (body = 'draft') =>
    act(async () => promptVm.setSlots(promptVm.slots.map((s) => ({ ...s, body }))));

  beforeEach(() => {
    vi.spyOn(promptSlotsService, 'get').mockResolvedValue(structuredClone(initial));
    vi.spyOn(promptSlotsService, 'save').mockResolvedValue({ ...initial, version: 4 });
  });

  it('loads, saves, detects version conflicts, preserves concurrent edits and handles errors/drafts', async () => {
    await mount();
    expect(promptVm.dirty).toBe(false);
    await edit();
    expect(JSON.parse(sessionStorage.getItem(storageKey) ?? '{}')).toMatchObject({
      version: 3,
      slots: [{ body: 'draft' }],
    });
    vi.mocked(promptSlotsService.save).mockResolvedValueOnce({
      ...initial,
      version: 4,
      slots: [{ ...initial.slots[0], body: 'draft', version: 2 }],
    });
    await act(async () => {
      expect(await promptVm.save()).toBe(true);
    });
    expect(promptVm.table?.version).toBe(4);
    expect(sessionStorage.getItem(storageKey)).toBeNull();

    // Conflict detection & explicit replacement
    await edit('local');
    const latest = { ...initial, version: 8, slots: [{ ...initial.slots[0], body: 'remote' }] };
    vi.mocked(promptSlotsService.get).mockResolvedValue(latest);
    await act(async () => {
      expect(await promptVm.save()).toBe(false);
    });
    expect(promptVm.conflict).toEqual(latest);
    await act(async () => {
      expect(await promptVm.save(8)).toBe(true);
    });
    expect(promptSlotsService.save).toHaveBeenLastCalledWith(null, 8, expect.any(Array));

    // In-flight edit retention
    let resolveSave: (t: PromptSlotTable) => void = () => {};
    vi.mocked(promptSlotsService.get).mockResolvedValue({ ...initial, version: 4 });
    vi.mocked(promptSlotsService.save).mockReturnValueOnce(
      new Promise((r) => {
        resolveSave = r;
      }),
    );
    await edit('first');
    let saving: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      saving = promptVm.save();
    });
    await edit('newer');
    await act(async () => {
      expect(await promptVm.save()).toBe(false);
      resolveSave({ ...initial, version: 5, slots: [{ ...initial.slots[0], body: 'first' }] });
      expect(await saving).toBe(true);
    });
    expect(promptVm.slots[0].body).toBe('newer');
    expect(promptVm.table?.version).toBe(5);

    // 409 race + storage/load error resilience + shortcuts
    vi.mocked(promptSlotsService.get).mockResolvedValue({ ...initial, version: 5 });
    vi.mocked(promptSlotsService.save).mockRejectedValueOnce(new ApiError('conflict', 409));
    await act(async () => {
      expect(await promptVm.save()).toBe(false);
    });
    expect(promptVm.conflict?.version).toBe(5);
    await act(async () => promptVm.replace(initial));
    expect(promptVm.conflict).toBeNull();

    await mount({ active: false });
    await edit('key');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    });
    const beforeCount = vi.mocked(promptSlotsService.save).mock.calls.length;
    await mount({ active: true });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, isComposing: true }));
    });
    expect(vi.mocked(promptSlotsService.save).mock.calls.length).toBe(beforeCount);
    vi.mocked(promptSlotsService.get).mockResolvedValue(initial);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    });
    expect(vi.mocked(promptSlotsService.save).mock.calls.length).toBe(beforeCount + 1);
  });

  it('restores stale/invalid drafts, isolates channel vs category namespaces and reports storage failures', async () => {
    const bad = [{ ...slotInputs(initial)[0], title: '', body: '中'.repeat(120001) }];
    sessionStorage.setItem(storageKey, JSON.stringify({ version: 2, slots: bad }));
    await mount();
    expect(promptVm.valid).toBe(false);
    expect(promptVm.conflict?.version).toBe(3);

    await act(async () => root.unmount());
    root = createRoot(container);
    await mount({ categoryId: 'channel' });
    expect(promptVm.slots[0].body).toBe('saved');
    await edit('cat draft');
    expect(sessionStorage.getItem('hisfm-prompt-slots-draft:local:category:channel')).toContain('cat draft');

    vi.mocked(promptSlotsService.get).mockRejectedValueOnce(new Error('read failed'));
    await act(async () => promptVm.load());
    expect(promptVm.error).toBe('read failed');
    sessionStorage.setItem('hisfm-prompt-slots-draft:local:category:channel', 'not json');
    await act(async () => promptVm.load());
    expect(promptVm.notice).toContain('浏览器草稿暂不可用');
    vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    await edit('x');
    expect(promptVm.notice).toContain('浏览器草稿暂不可用');
  });
});

describe('useAppearancePreviews', () => {
  const first: CoverPreviewSource = {
    id: '1',
    title: 'P',
    episodeNumber: 2,
    coverUrl: '/media/1.webp',
    categoryName: '生活',
  };

  it('loads, refreshes, handles failures and aborts on unmount', async () => {
    const spy = vi.spyOn(appearanceService, 'coverSources').mockResolvedValueOnce([first]);
    await act(async () => root.render(createElement(PreviewsHost)));
    expect(previewsVm.sources).toEqual([first]);
    expect(previewsVm.loading).toBe(false);

    spy.mockRejectedValueOnce(new Error('Offline'));
    await act(async () => previewsVm.load());
    expect(previewsVm.error).toBe('Offline');
    expect(previewsVm.sources).toEqual([]);

    await act(async () => root.unmount());
    root = createRoot(container);
    let release: (s: CoverPreviewSource[]) => void = () => {};
    spy.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = r;
        }),
    );
    await act(async () => root.render(createElement(PreviewsHost)));
    const signal = spy.mock.calls.at(-1)?.[0];
    await act(async () => root.unmount());
    expect(signal?.aborted).toBe(true);
    await act(async () => release([first]));
    expect(previewsVm.sources).toEqual([]);
  });
});
