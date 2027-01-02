import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import { Link, type LinkProps, NavLink, type NavLinkProps, useLocation } from 'react-router';
import { BrandSymbol } from '../brand/Brand';
import { ThemeFavicon } from '../brand/ThemeFavicon';
import { themeChromeColor, themeStyle, themes } from '../brand/themes';
import { type PublicAppearance, type ThemeId, themeIdSchema } from '../shared/appearance';
import { appearanceHref, getAppearance } from './model';
import { usePublicData } from './PublicData';

const AppearanceContext = createContext<{ id: ThemeId; preview: ThemeId | null } | null>(null);

export function useAppearance() {
  const value = useContext(AppearanceContext);
  if (!value) throw new Error('Website appearance is missing');
  return value;
}

export const useOptionalAppearance = () => useContext(AppearanceContext);

export function PublicLink({
  to,
  ...props
}: Omit<LinkProps, 'to'> & { to: string; ref?: Ref<HTMLAnchorElement> }) {
  return <Link {...props} to={appearanceHref(to, useAppearance().preview)} />;
}

export function PublicNavLink({ to, ...props }: Omit<NavLinkProps, 'to'> & { to: string }) {
  return <NavLink {...props} to={appearanceHref(to, useAppearance().preview)} />;
}

export function SiteAppearance({ children }: { children: ReactNode }) {
  const initial = usePublicData();
  const { pathname, search, hash } = useLocation();
  const parsed = themeIdSchema.safeParse(new URLSearchParams(search).get('theme'));
  const preview = parsed.success ? parsed.data : null;
  const [appearance, setAppearance] = useState<PublicAppearance | null>(initial?.appearance ?? null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const id = preview ?? appearance?.theme;

  useEffect(() => {
    if (preview) return;
    if (initial?.appearance && attempt === 0) {
      setAppearance(initial.appearance);
      setError('');
      return;
    }
    const controller = new AbortController();
    setError('');
    getAppearance(controller.signal)
      .then((value) => !controller.signal.aborted && setAppearance(value))
      .catch(() => !controller.signal.aborted && setError('网站外观暂时无法加载，请重试。'));
    return () => controller.abort();
  }, [attempt, preview, initial?.appearance]);

  useEffect(() => {
    const refresh = () => setAttempt((v) => v + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  useLayoutEffect(() => {
    if (!id) return;
    const root = document.documentElement;
    const metas = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
    const chrome = themeChromeColor(id, pathname, preview !== null);
    root.dataset.publicTheme = id;
    root.style.setProperty('--public-paper', themes[id].palette[0]);
    root.style.setProperty('--public-chrome', chrome);
    for (const meta of metas()) meta.setAttribute('content', chrome);
    return () => {
      delete root.dataset.publicTheme;
      root.style.removeProperty('--public-paper');
      root.style.removeProperty('--public-chrome');
      const bg = getComputedStyle(root).backgroundColor;
      for (const meta of metas()) meta.setAttribute('content', bg);
    };
  }, [id, pathname, preview]);

  if (!id) {
    return (
      <main className="appearance-gate">
        <BrandSymbol />
        <p role={error ? 'alert' : 'status'}>{error || '正在打开 his.fm…'}</p>
        {error && (
          <button type="button" onClick={() => setAttempt((v) => v + 1)}>
            重新加载
          </button>
        )}
      </main>
    );
  }
  const exit = new URLSearchParams(search);
  exit.delete('theme');
  const exitPath = `${pathname}${exit.size ? `?${exit}` : ''}${hash}`;
  return (
    <AppearanceContext.Provider value={{ id, preview }}>
      <ThemeFavicon theme={id} />
      <div
        className="public-site"
        id="top"
        data-theme={id}
        data-home={pathname === '/'}
        style={themeStyle(id)}
      >
        <a className="public-skip" href="#main">
          跳到正文
        </a>
        {preview && (
          <aside className="appearance-preview" aria-label="外观预览">
            <span>
              外观预览 · {themes[id].name}
              <span className="preview-explanation"> · 仅当前页面可见</span>
            </span>
            <Link to={exitPath}>退出预览 ↗</Link>
          </aside>
        )}
        {error && !preview && (
          <div className="appearance-preview" role="alert">
            <span>{error}</span>
            <button type="button" onClick={() => setAttempt((v) => v + 1)}>
              重试
            </button>
          </div>
        )}
        {children}
      </div>
    </AppearanceContext.Provider>
  );
}
