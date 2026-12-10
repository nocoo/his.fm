import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { type SiteSeo, siteSeoSchema } from '../shared/seo';
import { usePublicData } from './PublicData';

const SiteSeoContext = createContext<SiteSeo>(siteSeoSchema.parse({}));

export function PublicSiteSeoProvider({ children }: { children: ReactNode }) {
  const initial = usePublicData()?.site;
  const [site, setSite] = useState<SiteSeo>(() => initial ?? siteSeoSchema.parse({}));
  useEffect(() => {
    if (initial) {
      setSite(initial);
      return;
    }
    const controller = new AbortController();
    fetch('/api/site-seo', { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<{ seo?: unknown }>) : null))
      .then((d) => d?.seo && setSite(siteSeoSchema.parse(d.seo)))
      .catch(() => {});
    return () => controller.abort();
  }, [initial]);
  return <SiteSeoContext.Provider value={site}>{children}</SiteSeoContext.Provider>;
}

export const usePublicSiteSeo = () => useContext(SiteSeoContext);
