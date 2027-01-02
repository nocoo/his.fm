import { Button, LinkProvider, ThemeProvider, Toaster, TooltipProvider } from '@nocoo/basalt';
import { LoadingScreen } from '@nocoo/basalt/components/loading-screen';
import { AccentProvider } from '@nocoo/basalt/providers/accent';
import type { AnchorHTMLAttributes, ReactNode, Ref } from 'react';
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { Link, Navigate, Route, Routes } from 'react-router';
import { BrandSymbol } from '../brand/Brand';
import { clearClientJsonLd } from '../shared/seo';
import { AdminShell } from './AdminShell';
import { EpisodeEditor } from './EpisodeEditor';
import { LoginBadge } from './LoginBadge';
import { errorMessage } from './model';
import { BumpersPage } from './production/BumpersPage';
import { ConnectionsPage } from './production/ConnectionsPage';
import { NewProduction } from './production/NewProduction';
import { ProductionEditor } from './production/ProductionEditor';
import { ProductionList } from './production/ProductionList';
import { ApiError, adminService, type Session } from './service';
import './admin.css';

const CategoryPage = lazy(() => import('./categories/CategoryPage'));
const ChannelPage = lazy(() => import('./channel/ChannelPage'));
const StoragePage = lazy(() => import('./storage/StoragePage'));
const AppearancePage = lazy(() => import('./appearance/AppearancePage'));
const SeoPage = lazy(() => import('./seo/SeoPage'));
const VoicePreviewPage = lazy(() => import('./voice-preview/VoicePreview'));

const StudioLoading = ({ label, className }: { label: string; className?: string }) => (
  <LoadingScreen className={className} label={label} mark={<BrandSymbol className="admin-loading-mark" />} />
);

function RouterLink({
  href,
  ref,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; ref?: Ref<HTMLAnchorElement> }) {
  return /^(?:https?:|\/\/|mailto:|tel:)/.test(href) ? (
    <a ref={ref} {...props} href={href} target="_blank" rel="noopener noreferrer" />
  ) : (
    <Link ref={ref} {...props} to={href} />
  );
}

function AdminProviders({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const metas = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const sync = () => {
      let stored: string | null = null;
      try {
        stored = localStorage.getItem('hisfm-theme');
      } catch {
        // Ignore storage read failures in restricted environments.
      }
      const bg = getComputedStyle(root).backgroundColor;
      const list = metas();
      if (stored !== 'light' && stored !== 'dark' && list.some((m) => m.media)) {
        for (const meta of list) {
          if (meta.media.includes('dark')) meta.setAttribute('content', '#131313');
          else if (meta.media.includes('light')) meta.setAttribute('content', '#f2f2f2');
          else meta.setAttribute('content', bg);
        }
        return;
      }
      for (const meta of list) meta.setAttribute('content', bg);
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-mode'] });
    sync();
    return () => {
      observer.disconnect();
      const paper = getComputedStyle(root).getPropertyValue('--public-paper').trim();
      if (paper) for (const meta of metas()) meta.setAttribute('content', paper);
    };
  }, []);
  return (
    <ThemeProvider storageKey="hisfm-theme" defaultTheme="system">
      <AccentProvider defaultAccent="green" storageKey="hisfm-accent">
        <LinkProvider render={RouterLink}>
          <TooltipProvider>
            <div className="admin-app">{children}</div>
            <Toaster />
          </TooltipProvider>
        </LinkProvider>
      </AccentProvider>
    </ThemeProvider>
  );
}

export function LoginPage() {
  useEffect(() => {
    clearClientJsonLd();
  }, []);
  return (
    <AdminProviders>
      <LoginBadge />
    </AdminProviders>
  );
}

export function AdminRoutes() {
  return (
    <AdminProviders>
      <SessionGate />
    </AdminProviders>
  );
}

function SessionGate() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const [unauthorized, setUnauthorized] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry key intentionally restarts the request.
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    adminService
      .session(controller.signal)
      .then(setSession)
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) setUnauthorized(true);
        else setError(errorMessage(cause));
      });
    return () => controller.abort();
  }, [attempt]);
  if (unauthorized) return <Navigate to="/login" replace />;
  if (error)
    return (
      <main className="admin-gate">
        <h1>工作室暂时无法连接</h1>
        <p role="alert">{error}</p>
        <Button onClick={() => setAttempt(attempt + 1)}>重新连接</Button>
        <Link className="studio-link" to="/">
          返回 his.fm
        </Link>
      </main>
    );
  if (!session) return <StudioLoading label="正在打开工作室" />;
  return (
    <AdminShell session={session}>
      <Suspense fallback={<StudioLoading className="admin-route-loading" label="正在打开页面" />}>
        <Routes>
          <Route index element={<ProductionList />} />
          <Route path="productions/new" element={<NewProduction />} />
          <Route path="productions/:id" element={<ProductionEditor />} />
          <Route path="categories/:id?" element={<CategoryPage />} />
          <Route path="connections" element={<ConnectionsPage />} />
          <Route path="bumpers" element={<BumpersPage />} />
          <Route path="channel" element={<ChannelPage />} />
          <Route path="appearance" element={<AppearancePage />} />
          <Route path="seo" element={<SeoPage />} />
          <Route path="voice-preview" element={<VoicePreviewPage />} />
          <Route path="storage" element={<StoragePage />} />
          <Route path="episodes/new" element={<EpisodeEditor />} />
          <Route path="episodes/:id" element={<EpisodeEditor />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </Suspense>
    </AdminShell>
  );
}
