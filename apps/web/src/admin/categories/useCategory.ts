import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { type Category, type CategoryInput, categoryInputSchema } from '../../shared/category';
import { getEnvironment } from '../environment';
import { useUnsavedChanges } from '../hooks';
import { errorMessage } from '../model';
import { ApiError, categoryService } from '../service';

type CategoryMetadata = Omit<CategoryInput, 'prompt'>;
const metadataSchema = categoryInputSchema.omit({ prompt: true });
const empty: CategoryMetadata = { name: '', icon: 'mic', color: 'blue', seo: {} };
const metaOf = (c: Category): CategoryMetadata => ({
  name: c.name,
  icon: c.icon,
  color: c.color,
  seo: c.seo,
});
const draftSchema = z.object({
  value: metadataSchema.extend({ name: z.string() }),
  nextId: z.string().optional(),
  version: z.number().int().positive().optional(),
});

export function useCategory(id: string) {
  const [saved, setSaved] = useState<Category | null>(null);
  const [value, setValue] = useState<CategoryMetadata>(empty);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(id !== 'new');
  const [pending, setPending] = useState(false);
  const [conflict, setConflict] = useState<Category | null>(null);
  const [version, setVersion] = useState<number | undefined>();
  const [nextId, setNextId] = useState('');
  const [ready, setReady] = useState(false);
  const storageKey = `hisfm-category-draft:${getEnvironment()}:${id}`;
  const dirty =
    JSON.stringify(value) !== JSON.stringify(saved ? metaOf(saved) : empty) ||
    (id !== 'new' && saved !== null && nextId.trim() !== saved.id);
  useUnsavedChanges(dirty);

  const replace = (category: Category) => {
    setSaved(category);
    setVersion(category.version);
    setValue(metaOf(category));
    setNextId(category.id);
    setConflict(null);
    setError('');
  };

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      try {
        const result = id === 'new' ? null : await categoryService.get(id, signal);
        if (signal?.aborted) return;
        const cat = result?.category ?? null;
        setSaved(cat);
        setVersion(cat?.version);
        setNextId(cat?.id ?? '');
        setValue(cat ? metaOf(cat) : empty);
        try {
          const text = sessionStorage.getItem(storageKey);
          const draft = text ? draftSchema.safeParse(JSON.parse(text)) : null;
          if (draft?.success) {
            setValue(draft.data.value);
            setNextId(draft.data.nextId ?? cat?.id ?? '');
            setVersion(draft.data.version);
            if (cat && draft.data.version !== cat.version) setConflict(cat);
          }
        } catch {
          setError('浏览器草稿暂不可用，请及时保存。');
        }
        setReady(true);
      } catch (cause) {
        if (!signal?.aborted) setError(errorMessage(cause));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [id, storageKey],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!ready) return;
    try {
      if (dirty) sessionStorage.setItem(storageKey, JSON.stringify({ value, nextId, version }));
      else sessionStorage.removeItem(storageKey);
    } catch {
      setError('浏览器草稿暂不可用，请及时保存。');
    }
  }, [value, nextId, version, ready, dirty, storageKey]);

  async function save(expectedVersion = version) {
    const parsed = metadataSchema.safeParse(value);
    if (pending || !parsed.success) return null;
    setPending(true);
    setError('');
    try {
      const { category } = await categoryService.save(
        parsed.data,
        id === 'new' ? undefined : id,
        expectedVersion,
        id === 'new' ? undefined : nextId.trim(),
      );
      replace(category);
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        setError('栏目已保存，但浏览器草稿清理失败。');
      }
      return category;
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.status === 409) {
        try {
          setConflict((await categoryService.get(id)).category);
        } catch {
          // Keep the conflict error visible even if the refresh request fails.
        }
      }
      return null;
    } finally {
      setPending(false);
    }
  }

  return {
    saved,
    value,
    setValue,
    nextId,
    setNextId,
    error,
    loading,
    pending,
    conflict,
    dirty,
    save,
    replace,
    load,
  };
}
