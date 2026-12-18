import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Headphones,
  Menu,
  MoveUpRight,
  Podcast,
  Rss,
  Search,
  X,
} from '@nocoo/basalt/icons';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigationType,
  useParams,
  useSearchParams,
} from 'react-router';
import { BrandLockup, BrandSymbol } from '../brand/Brand';
import { themeMedia } from '../brand/themes';
import type { PublicCategory } from '../shared/category';
import { categoryIconComponents } from '../shared/category-icons';
import {
  categoryFeedPath,
  compareColumnEpisodes,
  episodePublicPath,
  formatEpisodeNumber,
  type PublicEpisodeSummary,
} from '../shared/episode';
import {
  APPLE_PODCASTS_URL,
  cataloguePageCount,
  cataloguePageHref,
  cataloguePageNumbers,
  cataloguePageRedirectTarget,
  paginateList,
  parseCataloguePage,
} from '../shared/public-runtime';
import { ReadingText } from '../shared/ReadingText';
import {
  applyClientSeo,
  episodeBreadcrumbs,
  podcastEpisodeJsonLd,
  podcastSeriesJsonLd,
  resolveAboutPageSeo,
  resolveCatalogueSeo,
  resolveSiteDefaults,
} from '../shared/seo';
import { PublicLink as Link, PublicNavLink as NavLink, SiteAppearance, useAppearance } from './Appearance';
import { EpisodeCover } from './EpisodeCover';
import { EpisodeMentions } from './EpisodeMentions';
import { Hero } from './Hero';
import {
  adjacentEpisodesInColumn,
  catalogueCategoryFromSearch,
  catalogueHref,
  catalogueSearchParamsForCategory,
  categoriesWithEpisodes,
  categoryLabel,
  dateLabel,
  durationLabel,
  episodeDisplayLabel,
  filterEpisodes,
  relatedEpisodes,
} from './model';
import { EpisodePlayer, Playback } from './Playback';
import { usePublicOrigin } from './PublicData';
import { revealArtwork } from './Reveal';
import { ThemeImage } from './ThemeImage';
import { useEpisodeDetail, useEpisodes } from './useEpisodes';
import { PublicSiteSeoProvider, usePublicSiteSeo } from './usePublicSiteSeo';

const CHINESE_DIGITS = ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九'];
const QUIET_HOME_THEMES = new Set(['stillwood', 'tidal-hours', 'window-seat', 'alpine-bloom']);
const EpisodeContext = createContext<ReturnType<typeof useEpisodes> | null>(null);

function useLibrary() {
  const value = useContext(EpisodeContext);
  if (!value) throw new Error('Episode library is missing');
  return value;
}

function useCopyLink(resetKey: string) {
  const [state, setState] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const timer = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reset transient copy state on episode navigation.
  useEffect(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setState('');
    setAnnouncement('');
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, [resetKey]);
  async function copy() {
    let message = '链接已复制';
    try {
      await navigator.clipboard.writeText(window.location.href);
    } catch {
      message = '请复制浏览器中的地址分享';
    }
    setState(message);
    setAnnouncement((prev) => (prev === message ? `${message}\u00A0` : message));
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setState('');
    }, 2500);
  }
  return { state, announcement, copy };
}

function SectionHeading({ eyebrow, title }: { eyebrow: string; title: string }) {
  const { id } = useAppearance();
  return (
    <div className="section-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
      </div>
      <Link to="/episodes" className="text-link">
        全部播客{id !== 'stillwood' && <ArrowUpRight size={18} aria-hidden="true" />}
      </Link>
    </div>
  );
}

function Header() {
  const [open, setOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const { id } = useAppearance();
  // biome-ignore lint/correctness/useExhaustiveDependencies: Navigation resets the mobile menu.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    const closeOutside = (e: Event) => {
      if (e.target instanceof Node && !menuButtonRef.current?.parentElement?.contains(e.target))
        setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('focusin', closeOutside);
    window.addEventListener('pointerdown', closeOutside);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('focusin', closeOutside);
      window.removeEventListener('pointerdown', closeOutside);
    };
  }, [open]);
  return (
    <header className="site-header">
      <Link to="/" className="wordmark">
        <span className="sr-only" lang="en">
          his.fm
        </span>
        <BrandLockup />
        <span className="brand-caption">
          {id === 'human-sample' && pathname === '/' ? (
            <>
              独立中文播客
              <br />
              工作 / 学习 / 生活
            </>
          ) : id === 'stillwood' ? (
            '给开发者的中文播客'
          ) : (
            '中文播客'
          )}
        </span>
      </Link>
      <button
        ref={menuButtonRef}
        type="button"
        className="menu-button"
        aria-label="主导航"
        aria-controls="public-main-nav"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
      </button>
      <nav id="public-main-nav" className={`main-nav ${open ? 'is-open' : ''}`} aria-label="主导航">
        <NavLink to="/" end onClick={() => setOpen(false)}>
          首页
        </NavLink>
        <NavLink to="/episodes" onClick={() => setOpen(false)}>
          全部播客
        </NavLink>
        <NavLink to="/about" onClick={() => setOpen(false)}>
          关于 his.fm
        </NavLink>
      </nav>
    </header>
  );
}

function Footer() {
  const year = new Date().getFullYear();
  return (
    <footer className="site-footer">
      <div className="site-footer-inner wrap">
        <div className="site-footer-body">
          <div className="site-footer-identity">
            <Link to="/" className="zhengli-mark" aria-label="zheng li." lang="en">
              <span className="brand-grid" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              zheng li<span className="brand-dot">.</span>
            </Link>
            <p lang="en">
              <span className="footer-copyright-full">© {year} Zheng Li. All rights reserved.</span>
              <span className="footer-copyright-short">© {year} Zheng Li.</span>
            </p>
          </div>
          <nav className="site-footer-links" aria-label="页脚导航">
            <a href="/feed.xml" type="application/rss+xml">
              RSS
            </a>
            <a href={APPLE_PODCASTS_URL} rel="noopener noreferrer" target="_blank">
              Apple Podcasts
            </a>
            <a href="https://hexly.ai" rel="noopener noreferrer" target="_blank">
              hexly family
            </a>
          </nav>
        </div>
      </div>
      <div className="site-footer-bottom">
        <div className="site-footer-inner wrap">
          <span className="location-signature" lang="en">
            <span className="location-dot" aria-hidden="true" />
            MADE IN BEIJING
          </span>
          <span className="footer-motto">保持好奇。也记得，照顾好自己。</span>
          <a href="#main">
            回到顶部 <span aria-hidden="true">↑</span>
          </a>
        </div>
      </div>
    </footer>
  );
}

function Layout() {
  const library = useEpisodes();
  const { pathname, key, hash } = useLocation();
  const navigation = useNavigationType();
  const lastResult = useRef<{ key: string; href: string; top: number } | null>(null);
  useLayoutEffect(() => {
    if (hash) return;
    const saved = lastResult.current;
    if (navigation === 'POP' && saved?.key === key) {
      const results = document.querySelectorAll<HTMLAnchorElement>(
        '.catalogue .episode-card a:not([aria-hidden])',
      );
      const link = Array.from(results).find((item) => item.href === saved.href);
      link?.focus({ preventScroll: true });
      window.scrollTo({ top: saved.top, behavior: 'instant' });
    } else if (navigation === 'PUSH') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [key, navigation, hash]);
  return (
    <EpisodeContext.Provider value={library}>
      <SiteAppearance>
        <Playback>
          <Header />
          <main
            id="main"
            onClickCapture={(event) => {
              if (pathname !== '/episodes' || !(event.target instanceof Element)) return;
              const result = event.target.closest<HTMLAnchorElement>('.episode-card a');
              if (result) lastResult.current = { key, href: result.href, top: window.scrollY };
            }}
          >
            <Outlet />
          </main>
          <Footer />
        </Playback>
      </SiteAppearance>
    </EpisodeContext.Provider>
  );
}

function LibraryState({ children }: { children: ReactNode }) {
  const { error, loading, retry, episodes } = useLibrary();
  if (loading)
    return (
      <div className="episode-skeletons" role="status" aria-label="正在加载节目">
        {[0, 1, 2].map((n) => (
          <div key={n} className="episode-skeleton" />
        ))}
      </div>
    );
  if (error)
    return (
      <div className="library-message" role="alert">
        <p>{error}</p>
        <button className="pill-button dark" type="button" onClick={retry}>
          重新加载 <ArrowRight size={18} />
        </button>
      </div>
    );
  if (!episodes.length)
    return (
      <div className="library-message">
        <BrandSymbol />
        <h3>第一段声音，正在路上。</h3>
        <p>节目发布后，会出现在这里。先去认识一下 his.fm。</p>
        <Link className="text-link" to="/about">
          关于我们 <ArrowUpRight size={18} />
        </Link>
      </div>
    );
  return children;
}

function EpisodeCard({
  episode,
  priority = false,
  layout,
}: {
  episode: PublicEpisodeSummary;
  priority?: boolean;
  layout?: 'catalogue' | 'related';
}) {
  const { categories } = useLibrary();
  const { id } = useAppearance();
  const category = categoryLabel(episode.category, categories);
  const path = episodePublicPath(episode.category, episode.slug);
  const Title = layout === 'catalogue' ? 'h2' : layout === 'related' ? 'h3' : 'h4';
  const cover = episode.coverUrl && (
    <EpisodeCover episode={episode} categoryName={category ?? ''} priority={priority} layout={layout} />
  );
  if (id === 'stillwood') {
    return (
      <article className="episode-card stillwood-episode">
        <Link to={path} aria-label={episode.title} title={episode.title}>
          <div className="episode-art" ref={revealArtwork} aria-hidden="true">
            {cover}
          </div>
          <Title>{episode.title}</Title>
          <StillwoodMeta episode={episode} />
          <p>{episode.summary}</p>
        </Link>
      </article>
    );
  }
  return (
    <article className="episode-card">
      <Link to={path} className="episode-art" ref={revealArtwork} tabIndex={-1} aria-hidden="true">
        {cover}
        <span className="art-arrow">
          <ArrowUpRight size={25} />
        </span>
      </Link>
      <div className="episode-meta">
        <span>{episodeDisplayLabel(episode, categories)}</span>
        <span>
          {durationLabel(episode.durationSeconds)}
          {!episode.audioUrl && ' · 摘要'}
        </span>
      </div>
      <Title className="episode-title">
        <Link to={path}>{episode.title}</Link>
      </Title>
      <p>{episode.summary}</p>
      <div className="episode-bottom">
        <span>{dateLabel(episode.publishedAt)}</span>
        <span>{episode.tags[0]}</span>
      </div>
    </article>
  );
}

function StillwoodMeta({ episode }: { episode: PublicEpisodeSummary }) {
  const { episodeNumber, publishedAt, audioUrl, durationSeconds } = episode;
  const datedTitle = /\d{4}[-./]\d{2}[-./]\d{2}$/.test(episode.title);
  return (
    <div className="stillwood-meta">
      <span className="stillwood-number">{formatEpisodeNumber(episodeNumber)}</span>
      {publishedAt && !datedTitle && <time dateTime={publishedAt}>{dateLabel(publishedAt)}</time>}
      <span className="stillwood-duration">
        {audioUrl && <Headphones size={15} aria-hidden="true" />}
        {(audioUrl || durationSeconds > 0) && (
          <span>
            {!audioUrl && '预计 '}
            {durationLabel(durationSeconds)}
          </span>
        )}
        {!audioUrl && <span>先读摘要</span>}
      </span>
    </div>
  );
}

function ProgrammeSections() {
  const { episodes, categories } = useLibrary();
  const stillwood = useAppearance().id === 'stillwood';
  return (
    <>
      {categoriesWithEpisodes(categories, episodes).map((category) => {
        const list = episodes.filter((e) => e.category === category.id).sort(compareColumnEpisodes);
        const Icon = categoryIconComponents[category.icon];
        return (
          <section className="programme-group" key={category.id} data-single={list.length === 1 || undefined}>
            <div className="programme-heading">
              <h3>
                <span className="programme-icon" aria-hidden="true">
                  <Icon size={18} strokeWidth={1.5} />
                </span>
                {category.name}
              </h3>
              <Link to={catalogueHref(new URLSearchParams(), category.id)} className="text-link">
                全部 {list.length} 期{!stillwood && <ArrowUpRight size={18} aria-hidden="true" />}
              </Link>
            </div>
            <div className="episode-grid">
              {list.slice(0, stillwood ? 4 : 3).map((episode) => (
                <EpisodeCard key={episode.id} episode={episode} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

const SUBSCRIBE_ITEMS = [
  {
    kind: 'link' as const,
    to: '/episodes',
    icon: Headphones,
    title: '在站内收听',
    note: '打开全部播客',
    primary: true,
  },
  {
    kind: 'rss' as const,
    href: '/feed.xml',
    icon: Rss,
    title: 'RSS 订阅',
    note: '任何播客应用 · his.fm/feed.xml',
  },
  {
    kind: 'ext' as const,
    href: APPLE_PODCASTS_URL,
    icon: Podcast,
    title: 'Apple Podcasts',
    note: 'iPhone、iPad 与 Mac 自带',
  },
];

function Subscribe() {
  return (
    <section className="subscribe wrap" aria-labelledby="subscribe-heading">
      <div className="subscribe-inner">
        <div className="subscribe-copy">
          <p className="eyebrow">SUBSCRIBE / 订阅</p>
          <h2 id="subscribe-heading">
            路上的时候，
            <br />
            也能接着听。
          </h2>
          <p>站内就可以直接听。想在通勤和散步时接着听，可以把它放进自己的播客应用。</p>
        </div>
        <div className="subscribe-options">
          {SUBSCRIBE_ITEMS.map((item) => {
            const Icon = item.icon;
            const cls = `subscribe-option${item.primary ? ' is-primary' : ''}`;
            const inner = (
              <>
                <span className="subscribe-mark" aria-hidden="true">
                  <Icon size={19} strokeWidth={1.4} />
                </span>
                <span className="subscribe-text">
                  <strong>{item.title}</strong>
                  <em>{item.note}</em>
                </span>
                <ArrowUpRight size={18} aria-hidden="true" />
              </>
            );
            return item.kind === 'link' ? (
              <Link key={item.title} to={item.to} className={cls}>
                {inner}
              </Link>
            ) : (
              <a
                key={item.title}
                href={item.href}
                className={cls}
                {...(item.kind === 'rss'
                  ? { type: 'application/rss+xml' }
                  : { rel: 'noopener noreferrer', target: '_blank' })}
              >
                {inner}
              </a>
            );
          })}
        </div>
        <BrandSymbol className="subscribe-symbol" />
      </div>
    </section>
  );
}

function Home() {
  const { episodes, categories } = useLibrary();
  const { id } = useAppearance();
  const quiet = QUIET_HOME_THEMES.has(id);
  const site = usePublicSiteSeo();
  const origin = usePublicOrigin();
  const featured = episodes.find((e) => e.featured) ?? episodes[0];
  useEffect(() => {
    applyClientSeo(resolveSiteDefaults(site, origin), [podcastSeriesJsonLd(origin, site, categories)]);
  }, [site, origin, categories]);
  return (
    <>
      <Hero
        featured={featured}
        categoryName={featured ? (categoryLabel(featured.category, categories) ?? '栏目') : ''}
      />
      <section className="episode-section wrap" id="episodes">
        {id === 'stillwood' ? (
          <h2 className="sr-only">播客栏目</h2>
        ) : (
          <SectionHeading eyebrow="ON THE OTHER SIDE OF THE SCREEN" title="把耳朵，借给生活。" />
        )}
        <LibraryState>
          <ProgrammeSections />
        </LibraryState>
      </section>
      {!quiet && (
        <section className="interlude wrap">
          <div className="interlude-inner">
            <span className="eyebrow">A LITTLE ROOM FOR YOURSELF</span>
            <h2>
              很多事还没做完。
              <br />
              晚饭倒是可以先吃。
            </h2>
            <Link to="/about" className="text-link">
              认识 his.fm <ArrowUpRight size={19} />
            </Link>
            <BrandSymbol />
          </div>
        </section>
      )}
      <section className={`about-teaser ${quiet ? 'quiet-reflection' : 'wrap'}`}>
        <div className="about-teaser-copy">
          <p className="eyebrow">HELLO, WE ARE HIS.FM</p>
          <h2>
            新的工具一直来。
            <br />
            生活也还在继续。
          </h2>
          <p>有时是一个开源项目，有时是一项研究，也可能只是下班以后没想明白的一件小事。</p>
          <p>his.fm 从这些地方开始，聊聊工作怎样进入生活，人又怎样给自己留一点位置。</p>
          <Link to="/about" className="text-link">
            关于这个频道 <ArrowUpRight size={19} />
          </Link>
        </div>
        <div className="about-teaser-image" ref={revealArtwork}>
          <img
            src={themeMedia[id].artwork}
            alt="屏幕之外，一点安静的日常"
            loading="lazy"
            width={768}
            height={768}
          />
        </div>
      </section>
      <Subscribe />
    </>
  );
}

function Catalogue() {
  const { episodes, categories, hasData } = useLibrary();
  const stillwood = useAppearance().id === 'stillwood';
  const site = usePublicSiteSeo();
  const origin = usePublicOrigin();
  const [searchParams, setSearchParams] = useSearchParams();
  const category = catalogueCategoryFromSearch(searchParams.get('category'));
  const page = parseCataloguePage(searchParams.get('page'));
  const navigation = useNavigationType();
  const urlQuery = searchParams.get('q') ?? '';
  const [query, setQuery] = useState(urlQuery);
  // Input updates must be synchronous, including intermediate IME text. Router transitions can lag behind.
  useLayoutEffect(() => {
    if (navigation !== 'REPLACE') setQuery(urlQuery);
  }, [navigation, urlQuery]);
  const categoryEpisodes = filterEpisodes(episodes, category, '');
  const filtered = filterEpisodes(categoryEpisodes, 'all', query);
  const hasQuery = query.trim().length > 0;
  const totalPages = cataloguePageCount(filtered.length);
  const currentPage = Math.min(page, totalPages);
  const paged = hasQuery ? filtered : paginateList(filtered, currentPage);
  const activeCategory = category === 'all' ? undefined : categories.find((c) => c.id === category);
  useEffect(() => {
    if (!hasData || hasQuery) return;
    const rawPage = searchParams.get('page');
    if (cataloguePageRedirectTarget(category === 'all' ? null : category, rawPage, categoryEpisodes.length)) {
      const next = new URLSearchParams(searchParams);
      next.delete('page');
      setSearchParams(next, { replace: true });
    }
  }, [hasData, hasQuery, category, categoryEpisodes.length, searchParams, setSearchParams]);
  useEffect(() => {
    if (!hasData) return;
    applyClientSeo(
      resolveCatalogueSeo(
        site,
        origin,
        categoryEpisodes.length,
        activeCategory,
        activeCategory?.seo,
        currentPage,
      ),
      [podcastSeriesJsonLd(origin, site, categories)],
    );
  }, [site, origin, activeCategory, categoryEpisodes.length, hasData, currentPage, categories]);
  const count = hasData && (
    <p className="result-count" aria-live="polite">
      {filtered.length} 期节目
    </p>
  );
  const search = (
    <search className="episode-search">
      <Search size={18} aria-hidden="true" />
      <input
        type="search"
        enterKeyHint="search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          const next = new URLSearchParams(searchParams);
          next.delete('page');
          if (event.target.value) next.set('q', event.target.value);
          else next.delete('q');
          setSearchParams(next, { replace: true });
        }}
        placeholder={stillwood ? '搜索节目或话题' : '找个话题…'}
        aria-label="搜索播客"
      />
    </search>
  );
  return (
    <section className="catalogue wrap">
      <div className="page-heading">
        {!stillwood && (
          <p className="eyebrow">{activeCategory ? 'PROGRAMME / 栏目' : 'THE LISTENING ROOM / 全部播客'}</p>
        )}
        {activeCategory || stillwood ? (
          <div className="catalogue-title-row">
            <h1>{activeCategory?.name ?? '全部播客'}</h1>
            {stillwood && count}
            {activeCategory && (
              <a
                className="text-link"
                aria-label="订阅栏目 RSS"
                href={categoryFeedPath(activeCategory.id)}
                type="application/rss+xml"
              >
                <Rss size={17} aria-hidden="true" /> <span>订阅栏目 RSS</span>
              </a>
            )}
          </div>
        ) : (
          <h1>
            今天，
            <br />
            想听<span>点什么？</span>
            <BrandSymbol />
          </h1>
        )}
        {!stillwood && (
          <p>
            {activeCategory
              ? resolveCatalogueSeo(site, origin, categoryEpisodes.length, activeCategory).description
              : '不必按顺序。挑一个此刻想聊的话题。'}
          </p>
        )}
      </div>
      <div className="catalogue-tools">
        <nav className="category-filters" aria-label="播客栏目">
          <Link
            to={catalogueHref(searchParams, 'all')}
            className={category === 'all' ? 'selected' : ''}
            aria-current={category === 'all' ? 'page' : undefined}
          >
            全部{!stillwood && <span>{episodes.length.toString().padStart(2, '0')}</span>}
          </Link>
          {categoriesWithEpisodes(categories, episodes).map((item) => (
            <Link
              key={item.id}
              to={catalogueHref(searchParams, item.id)}
              aria-current={category === item.id ? 'page' : undefined}
              className={category === item.id ? 'selected' : ''}
            >
              {item.name}
            </Link>
          ))}
        </nav>
        {search}
      </div>
      <LibraryState>
        {!stillwood && count}
        {filtered.length ? (
          <div className="episode-grid">
            {paged.map((ep, i) => (
              <EpisodeCard key={ep.id} episode={ep} layout="catalogue" priority={i === 0} />
            ))}
          </div>
        ) : (
          <div className="library-message">
            <h2>还没聊到这个话题。</h2>
            <p>换个关键词试试，或者看看全部节目。</p>
            <button
              type="button"
              className="pill-button dark"
              onClick={() => {
                setQuery('');
                const next = catalogueSearchParamsForCategory(searchParams, 'all');
                next.delete('q');
                setSearchParams(next, { replace: true });
              }}
            >
              查看全部 <ArrowRight size={18} />
            </button>
          </div>
        )}
        {!hasQuery && totalPages > 1 && (
          <nav className="catalogue-pagination" aria-label="栏目分页">
            {currentPage > 1 ? (
              <Link
                to={cataloguePageHref(category === 'all' ? null : category, currentPage - 1)}
                rel="prev"
                className="text-link"
              >
                上一页
              </Link>
            ) : (
              <span />
            )}
            <ol className="catalogue-page-list">
              {(() => {
                let prevPage = 0;
                return cataloguePageNumbers(currentPage, totalPages).map((entry) => {
                  if (entry === 'ellipsis') {
                    return (
                      <li key={`ellipsis-${prevPage}`} aria-hidden="true">
                        <span className="catalogue-page-ellipsis">…</span>
                      </li>
                    );
                  }
                  prevPage = entry;
                  return (
                    <li key={entry}>
                      <Link
                        to={cataloguePageHref(category === 'all' ? null : category, entry)}
                        className={entry === currentPage ? 'is-current' : undefined}
                        aria-current={entry === currentPage ? 'page' : undefined}
                      >
                        {entry}
                      </Link>
                    </li>
                  );
                });
              })()}
            </ol>
            {currentPage < totalPages ? (
              <Link
                to={cataloguePageHref(category === 'all' ? null : category, currentPage + 1)}
                rel="next"
                className="text-link"
              >
                下一页
              </Link>
            ) : (
              <span />
            )}
          </nav>
        )}
      </LibraryState>
    </section>
  );
}

function EpisodeBar({ category, actions }: { category?: PublicCategory; actions?: ReactNode }) {
  return (
    <nav className="episode-bar" aria-label="节目导航">
      <ol className="episode-crumbs">
        <li>
          <Link to="/episodes">
            <ArrowLeft size={16} aria-hidden="true" /> 全部播客
          </Link>
        </li>
        {category && (
          <li>
            <Link to={cataloguePageHref(category.id, 1)}>{category.name}</Link>
          </li>
        )}
      </ol>
      {actions}
    </nav>
  );
}

function PagerButton({ target, dir }: { target: PublicEpisodeSummary | null; dir: 'prev' | 'next' }) {
  const isPrev = dir === 'prev';
  const label = isPrev ? '上一期' : '下一期';
  const inner = (
    <>
      {isPrev && <ChevronLeft size={18} aria-hidden="true" />}
      <span className="episode-bar-label">{label}</span>
      {!isPrev && <ChevronRight size={18} aria-hidden="true" />}
    </>
  );
  return target ? (
    <Link
      to={episodePublicPath(target.category, target.slug)}
      rel={dir}
      className="episode-bar-button"
      aria-label={`${label}：${target.title}`}
      title={`${label}：${target.title}`}
    >
      {inner}
    </Link>
  ) : (
    <span className="episode-bar-button" aria-disabled="true">
      {inner}
    </span>
  );
}

function EpisodeDetail() {
  const { categoryId, slug } = useParams();
  const { episodes, categories } = useLibrary();
  const { episode, error, loading, retry } = useEpisodeDetail(categoryId, slug);
  const site = usePublicSiteSeo();
  const origin = usePublicOrigin();
  const { state: copyState, announcement, copy } = useCopyLink(`${categoryId ?? ''}/${slug ?? ''}`);
  useEffect(() => {
    if (!episode) return;
    const category = categories.find((c) => c.id === episode.category) ?? {
      id: episode.category,
      name: episode.category,
      icon: 'mic',
      color: 'blue',
      seo: {},
    };
    applyClientSeo(episode.pageSeo, [
      podcastEpisodeJsonLd(origin, episode, site, episode.audioUrl),
      episodeBreadcrumbs(origin, category, episode),
      podcastSeriesJsonLd(origin, site, categories),
    ]);
  }, [episode, categories, origin, site]);

  if (loading || error)
    return (
      <div className="detail-page wrap">
        <EpisodeBar />
        {loading ? (
          <div className="episode-skeletons" role="status" aria-label="正在加载这一期">
            <div className="episode-skeleton" />
          </div>
        ) : (
          <div className="library-message" role="alert">
            <p>{error}</p>
            <button className="pill-button dark" type="button" onClick={retry}>
              重新加载 <ArrowRight size={18} />
            </button>
          </div>
        )}
      </div>
    );
  if (!episode) return <NotFound />;

  const activeCategory = categories.find((c) => c.id === episode.category);
  const { previous, next } = adjacentEpisodesInColumn(episodes, episode);
  const suggestions = relatedEpisodes(episodes, episode);
  const hasWriting = Boolean(
    episode.topics.length || episode.body.trim() || episode.researchNote.trim() || episode.credits.trim(),
  );
  const shareLabel = copyState ? (copyState === '链接已复制' ? '已复制' : '复制地址') : '分享';

  return (
    <div className="detail-page wrap">
      <EpisodeBar
        category={activeCategory}
        actions={
          <div className="episode-bar-actions">
            <button
              type="button"
              className="episode-bar-button"
              aria-label={copyState || '分享这一期'}
              title={copyState || '分享这一期'}
              onClick={copy}
            >
              {copyState === '链接已复制' ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
              <span className="episode-bar-label">{shareLabel}</span>
            </button>
            <span className="sr-only" aria-live="polite">
              {announcement}
            </span>
            {(previous || next) && (
              <div className="episode-bar-pager">
                <PagerButton target={previous} dir="prev" />
                <PagerButton target={next} dir="next" />
              </div>
            )}
          </div>
        }
      />
      <div className="episode-layout">
        <div className="detail-art">
          {episode.audioUrl ? (
            <EpisodePlayer episode={episode} categoryName={activeCategory?.name} />
          ) : (
            <EpisodeCover
              episode={episode}
              categoryName={activeCategory?.name ?? ''}
              priority
              layout="detail"
            />
          )}
        </div>
        <div className="episode-main">
          <div className="detail-intro">
            <div className="detail-lead">
              <p className="eyebrow detail-meta">
                <span>{formatEpisodeNumber(episode.episodeNumber)}</span>
                <span>{dateLabel(episode.publishedAt)}</span>
                {episode.durationSeconds > 0 && <span>{durationLabel(episode.durationSeconds)}</span>}
                {episode.mentions.length > 0 && <span>{episode.mentions.length} 个来源</span>}
              </p>
              <h1>{episode.title}</h1>
              <ReadingText
                className="readable-text episode-lead"
                text={episode.lead.trim() || episode.summary}
              />
              {episode.tags.length > 0 && (
                <div className="detail-tags">
                  {episode.tags.map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              )}
              {!episode.audioUrl && (
                <div className="recording-note">
                  <BrandSymbol />
                  <div>
                    <strong>声音正在准备中</strong>
                    <span>预计 {durationLabel(episode.durationSeconds)} · 先看本期摘要</span>
                  </div>
                  {hasWriting && (
                    <a href="#episode-content" className="round-link" aria-label="阅读本期摘要">
                      <ArrowDown size={21} />
                    </a>
                  )}
                </div>
              )}
            </div>
          </div>
          {hasWriting && (
            <div className="episode-writing" id="episode-content">
              <h2 className="sr-only">本期内容</h2>
              <div id="reading-panel">
                {episode.topics.length > 0 && (
                  <ol className="episode-topics">
                    {episode.topics.map((topic, index) => (
                      <li key={topic.title} id={`topic-${index + 1}`}>
                        <h3>{topic.title}</h3>
                        {topic.detail.trim() && <p>{topic.detail}</p>}
                        {topic.sourceUrls.length > 0 && (
                          <ul className="topic-sources" aria-label="来源">
                            {topic.sourceUrls.map((url) => (
                              <li key={url}>
                                <a href={url} target="_blank" rel="noopener noreferrer">
                                  {new URL(url).hostname.replace(/^www\./, '')}
                                </a>
                              </li>
                            ))}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
                {episode.body.trim() && <ReadingText className="readable-text" text={episode.body} />}
                {episode.researchNote.trim() && (
                  <ReadingText className="readable-text episode-research-note" text={episode.researchNote} />
                )}
                {episode.credits.trim() && (
                  <ReadingText className="readable-text episode-credits" text={episode.credits} />
                )}
              </div>
            </div>
          )}
          <EpisodeMentions mentions={episode.mentions} />
          <p className="episode-license">
            文字内容采用{' '}
            <a
              href="https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh"
              rel="license noopener noreferrer"
              target="_blank"
            >
              知识共享 署名-非商业性使用-相同方式共享 4.0
            </a>{' '}
            许可。
          </p>
        </div>
      </div>
      {(previous || next) && (
        <nav className="episode-pager-cards" aria-label="同栏目节目">
          {previous && (
            <Link to={episodePublicPath(previous.category, previous.slug)} rel="prev">
              <span>← 上一期 · {formatEpisodeNumber(previous.episodeNumber)}</span>
              <strong>{previous.title}</strong>
            </Link>
          )}
          {next && (
            <Link to={episodePublicPath(next.category, next.slug)} rel="next">
              <span>下一期 · {formatEpisodeNumber(next.episodeNumber)} →</span>
              <strong>{next.title}</strong>
            </Link>
          )}
        </nav>
      )}
      <section className="related-episodes">
        <SectionHeading eyebrow="STAY A LITTLE LONGER" title="再坐一会儿。" />
        <div className="episode-grid">
          {suggestions.map((item) => (
            <EpisodeCard key={item.id} episode={item} layout="related" />
          ))}
        </div>
      </section>
    </div>
  );
}

function About() {
  const { episodes, categories } = useLibrary();
  const stillwood = useAppearance().id === 'stillwood';
  const site = usePublicSiteSeo();
  const origin = usePublicOrigin();
  const active = categoriesWithEpisodes(categories, episodes).map((category) => ({
    category,
    episodes: episodes.filter((e) => e.category === category.id),
  }));
  const minutes = episodes
    .filter((e) => e.durationSeconds > 0)
    .map((e) => Math.round(e.durationSeconds / 60));
  const latest = episodes[0];
  useEffect(() => {
    applyClientSeo(resolveAboutPageSeo(site, origin), [podcastSeriesJsonLd(origin, site, categories)]);
  }, [site, origin, categories]);
  const facts = [
    ['已发布', `${episodes.length} 期`],
    ['在更栏目', active.map((g) => g.category.name).join('、')],
    ['单期时长', minutes.length ? `${Math.min(...minutes)}–${Math.max(...minutes)} 分钟` : '待定'],
    ...(latest?.publishedAt ? [['最近更新', dateLabel(latest.publishedAt)]] : []),
  ];
  const statistics = episodes.length > 0 && (
    <dl className="about-facts">
      {facts.map(([term, val]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{val}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div className="about-page">
      <section className="about-opening wrap">
        <div>
          {!stillwood && <p className="eyebrow">A PODCAST. A PAUSE. A LITTLE COMPANY.</p>}
          <h1>
            你好。
            <br />
            这里是{' '}
            <span>
              his.fm
              {!stillwood && (
                <span className="about-star" aria-hidden="true">
                  <BrandSymbol />
                </span>
              )}
            </span>
          </h1>
          <div className="about-opening-bottom">
            <p>
              一档给开发者的中文播客。
              <br />
              一些声音，一点陪伴。
            </p>
            {!stillwood && <ArrowDown size={40} strokeWidth={1} />}
          </div>
        </div>
        {stillwood && (
          <img
            className="about-interior"
            src="/images/stillwood-interior-20261215-1536.webp"
            srcSet="/images/stillwood-interior-20261215-768.webp 768w, /images/stillwood-interior-20261215-1536.webp 1536w"
            sizes="(max-width: 760px) calc(100vw - 48px), min(53vw, 844px)"
            width={1536}
            height={1024}
            fetchPriority="high"
            alt="耳机放在木窗前，雨滴挂在玻璃上，窗外是起雾的杉林"
          />
        )}
      </section>
      {!stillwood && (
        <section className="about-plate wrap">
          <div className="about-plate-art" ref={revealArtwork}>
            <ThemeImage
              sizes="(max-width: 760px) max(calc(100vw - 48px), 360px), max(44vw, 640px)"
              mobileSizes="max(calc(100vw - 48px), 360px)"
            />
          </div>
          <div className="about-plate-copy">
            <p className="eyebrow">BEYOND THE SCREEN / 镜头之外</p>
            <h2>
              生活还在继续。
              <br />
              <em>BEYOND THE SCREEN.</em>
            </h2>
            <p>
              每一期的封面都从同一套画里长出来：一段路、一扇窗、一处需要坐下来的地方。声音可以边走边听，也可以听到一半就停下来。
            </p>
            {statistics}
          </div>
        </section>
      )}
      <section className="about-story wrap">
        <div className="about-story-lead">
          {!stillwood && <p className="eyebrow">WHY WE PRESS RECORD / 为什么开始</p>}
          <h2>
            新的一天，
            <br />
            不只有新的版本。
          </h2>
        </div>
        <div className="about-story-body">
          <p>
            有时是早高峰里没回完的消息，有时是一个让人兴奋的新工具，也有时，只是下班路上突然想起：今天好像还没好好吃饭。
          </p>
          <p>
            AI
            改变了很多工作。写代码变快了，要理解的东西却未必变少。我们在项目里学着跟上，也在生活里重新安排自己的时间。
          </p>
          <p>
            his.fm 想聊这些具体的时刻。一个开源项目能帮上什么忙，一次 Code Review
            怎样开口，一天结束时怎么把思路留给明天。也聊一顿饭、一段路，和没有被待办清单记录的日常。
          </p>
          <p>你可以边走边听，听到一半停下来。希望这些声音，会刚好陪你经过某一段路。</p>
          <p>
            <a className="text-link" href="https://lizheng.me" rel="me noopener noreferrer" target="_blank">
              关于李征 <ArrowUpRight size={16} />
            </a>
            {site.podcastAuthorUrl &&
              !['https://lizheng.me', 'https://lizheng.blog'].includes(
                site.podcastAuthorUrl.replace(/\/+$/, ''),
              ) && (
                <>
                  {' · '}
                  <a
                    className="text-link"
                    href={site.podcastAuthorUrl}
                    rel="me noopener noreferrer"
                    target="_blank"
                  >
                    {site.podcastAuthor}的主页 <ArrowUpRight size={16} />
                  </a>
                </>
              )}
            {' · '}
            <a className="text-link" href="https://lizheng.blog" rel="me noopener noreferrer" target="_blank">
              博客 <ArrowUpRight size={16} />
            </a>
          </p>
          <Link to="/episodes" className="pill-button dark">
            从一期节目开始 <MoveUpRight size={19} />
          </Link>
          {stillwood && statistics}
        </div>
      </section>
      {active.length > 0 && (
        <section className="about-programmes wrap">
          <SectionHeading
            eyebrow="ON AIR / 在更栏目"
            title={`现在能听到的${CHINESE_DIGITS[active.length] ?? String(active.length)}档。`}
          />
          <div className="about-programme-grid">
            {active.map((group) => {
              const Icon = categoryIconComponents[group.category.icon];
              return (
                <article className="about-programme" key={group.category.id}>
                  <h3>
                    <span className="programme-icon" aria-hidden="true">
                      <Icon size={18} strokeWidth={1.5} />
                    </span>
                    {group.category.name}
                    <span className="about-programme-count">{group.episodes.length} 期</span>
                  </h3>
                  <ol className="about-programme-recent">
                    {group.episodes.slice(0, 3).map((ep) => (
                      <li key={ep.id}>
                        <Link to={episodePublicPath(ep.category, ep.slug)}>{ep.title}</Link>
                        <span>{formatEpisodeNumber(ep.episodeNumber)}</span>
                      </li>
                    ))}
                  </ol>
                  <Link to={catalogueHref(new URLSearchParams(), group.category.id)} className="text-link">
                    全部 {group.episodes.length} 期 <ArrowUpRight size={16} />
                  </Link>
                </article>
              );
            })}
          </div>
        </section>
      )}
      <section className="about-listen wrap">
        <p className="eyebrow">HOW TO LISTEN / 收听方式</p>
        <p>站内可以直接听；想在通勤和散步时接着听，就把它放进自己的播客应用。</p>
        <div className="about-listen-links">
          <a href="/feed.xml" type="application/rss+xml" className="text-link">
            RSS 订阅 <ArrowUpRight size={16} />
          </a>
          <a href={APPLE_PODCASTS_URL} rel="noopener noreferrer" target="_blank" className="text-link">
            Apple Podcasts <ArrowUpRight size={16} />
          </a>
          <Link to="/episodes" className="text-link">
            全部播客 <ArrowUpRight size={16} />
          </Link>
        </div>
      </section>
      <section className="about-end wrap">
        <span>STAY CURIOUS.</span>
        <em>Stay human.</em>
        <BrandSymbol />
      </section>
    </div>
  );
}

export function NotFound() {
  const site = usePublicSiteSeo();
  useEffect(() => {
    applyClientSeo({
      ...resolveSiteDefaults(site, window.location.origin),
      title: '页面不存在 · his.fm',
      canonical: `${window.location.origin}${window.location.pathname}`,
      noindex: true,
    });
  }, [site]);
  return (
    <section className="not-found wrap">
      <p className="eyebrow">404 / A SMALL DETOUR</p>
      <h1>
        好像，
        <br />
        走到了别的频道。
      </h1>
      <p>这段声音还不在这里。我们回去挑一期。</p>
      <Link to="/episodes" className="pill-button dark">
        回到全部播客 <ArrowUpRight size={19} />
      </Link>
    </section>
  );
}

export function PublicRoutes() {
  return (
    <PublicSiteSeoProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="episodes" element={<Catalogue />} />
          <Route path="episodes/:categoryId/:slug" element={<EpisodeDetail />} />
          <Route path="episodes/:slug" element={<EpisodeDetail />} />
          <Route path="about" element={<About />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Routes>
    </PublicSiteSeoProvider>
  );
}
