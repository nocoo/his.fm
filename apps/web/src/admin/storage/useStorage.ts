import { useCallback, useEffect, useRef, useState } from 'react';
import type { StorageCleanupResult, StorageObject } from '../../shared/storage';
import { getEnvironment } from '../environment';
import { useUnsavedChanges } from '../hooks';
import { errorMessage } from '../model';
import { storageService } from '../service';

export function useStorage() {
  const [environment] = useState(getEnvironment);
  const [objects, setObjects] = useState<StorageObject[]>([]);
  const [loading, setLoading] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cleaning, setCleaning] = useState(false);
  const [results, setResults] = useState<StorageCleanupResult['results']>([]);
  const controller = useRef<AbortController | null>(null);
  useUnsavedChanges(cleaning);

  const scan = useCallback(async () => {
    controller.current?.abort();
    const active = new AbortController();
    controller.current = active;
    setLoading(true);
    setComplete(false);
    setError('');
    setSelected(new Set());
    setObjects([]);
    const scanned = new Map<string, StorageObject>();
    let cursor: string | null = null;
    try {
      do {
        const page = await storageService.scan(cursor, active.signal, environment);
        if (active.signal.aborted) return;
        for (const obj of page.objects) scanned.set(obj.key, obj);
        setObjects([...scanned.values()]);
        if (page.cursor && page.cursor === cursor) throw new Error('扫描游标未推进，请重新扫描');
        cursor = page.cursor;
      } while (cursor);
      setComplete(true);
    } catch (cause) {
      if (!active.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (!active.signal.aborted) setLoading(false);
    }
  }, [environment]);

  useEffect(() => {
    void scan();
    return () => controller.current?.abort();
  }, [scan]);

  async function cleanup() {
    setCleaning(true);
    setError('');
    setResults([]);
    const items = objects.filter((o) => selected.has(o.key) && o.state === 'unused');
    const collected: StorageCleanupResult['results'] = [];
    try {
      for (let i = 0; i < items.length; i += 25) {
        const batch = await storageService.cleanup(
          items.slice(i, i + 25).map(({ key, version }) => ({ key, version })),
          environment,
        );
        collected.push(...batch.results);
        setResults([...collected]);
        const deleted = new Set(collected.filter((r) => r.status === 'deleted').map((r) => r.key));
        setObjects((cur) => cur.filter((o) => !deleted.has(o.key)));
        setSelected((cur) => new Set([...cur].filter((k) => !deleted.has(k))));
      }
      await scan();
      return true;
    } catch (cause) {
      setComplete(false);
      setError(`${errorMessage(cause)}。已完成的批次保留；请重新扫描核对结果。`);
      return false;
    } finally {
      setCleaning(false);
    }
  }

  const toggle = (key: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return {
    objects,
    loading,
    complete,
    error,
    selected,
    cleaning,
    results,
    scan,
    cleanup,
    toggle,
    setSelected,
  };
}
