import { Button } from '@nocoo/basalt';
import { PageHeader } from '@nocoo/basalt/components/page-header';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { Episode } from '../../shared/episode';
import type { Production } from '../../shared/production';
import { useCategories, useUnsavedChanges } from '../hooks';
import { emptyBrief, errorMessage, nextEpisodeNumberForCategory } from '../model';
import { adminService, productionService } from '../service';
import { BriefForm } from './BriefForm';
import { BackTitle, Failure } from './controls';

export function NewProduction() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const source = query.get('source');
  const view = useRef<HTMLDivElement>(null);
  const categories = useCategories();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  useUnsavedChanges(dirty);
  const defaultCategoryId = categories.categories[0]?.id;
  const [catalog, setCatalog] = useState<{ productions: Production[]; episodes: Episode[] } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([productionService.list(controller.signal), adminService.list(controller.signal)])
      .then(
        ([p, e]) =>
          !controller.signal.aborted && setCatalog({ productions: p.productions, episodes: e.episodes }),
      )
      .catch(() => {});
    return () => controller.abort();
  }, []);
  const suggestEpisodeNumber = useCallback(
    (category: string) =>
      catalog ? nextEpisodeNumberForCategory(category, catalog.productions, catalog.episodes) : 1,
    [catalog],
  );
  const initialBrief = useMemo(
    () => (defaultCategoryId ? emptyBrief(defaultCategoryId, suggestEpisodeNumber(defaultCategoryId)) : null),
    [defaultCategoryId, suggestEpisodeNumber],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only reset the content island when opening a source subpage.
  useLayoutEffect(() => {
    view.current?.closest('.admin-content-island')?.scrollTo({ top: 0, behavior: 'instant' });
  }, [source]);
  return (
    <div className="admin-page" ref={view}>
      {source === null && (
        <PageHeader
          title={<BackTitle to="/admin" backLabel="返回节目库" title="新建节目" />}
          actions={
            <Button asChild variant="outline">
              <Link to="/admin/episodes/new">直接录入成品</Link>
            </Button>
          }
        />
      )}
      {error && <Failure error={error} />}
      {categories.error && <Failure error={categories.error} retry={() => void categories.load()} />}
      {initialBrief && (
        <BriefForm
          value={initialBrief}
          pending={pending}
          suggestEpisodeNumber={suggestEpisodeNumber}
          onDirty={setDirty}
          onSave={async (brief) => {
            if (pending) return;
            setPending(true);
            setError('');
            try {
              const { production } = await productionService.create(brief);
              setDirty(false);
              navigate(`/admin/productions/${production.id}`, { replace: true });
            } catch (cause) {
              setError(errorMessage(cause));
            } finally {
              setPending(false);
            }
          }}
        />
      )}
    </div>
  );
}
