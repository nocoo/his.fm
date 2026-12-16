import { themeMedia, themes } from '../brand/themes';
import type { ThemeId } from '../shared/appearance';
import { useAppearance } from './Appearance';

export const SPLIT_THEMES = new Set<ThemeId>(['interval', 'human-sample', 'window-seat']);

export function heroImageSizes(id: ThemeId) {
  const split = SPLIT_THEMES.has(id);
  return {
    sizes: split ? 'max(52vw, 825px)' : 'max(100vw, 1290px)',
    mobileSizes: split ? 'max(calc(100vw - 48px), 370px)' : 'max(100vw, 740px)',
  };
}

export function ThemeImage({
  className = '',
  priority = false,
  sizes = '100vw',
  mobileSizes = 'max(100vw, 720px)',
}: {
  className?: string;
  priority?: boolean;
  sizes?: string;
  mobileSizes?: string;
}) {
  const { id } = useAppearance();
  const media = themeMedia[id];
  return (
    <picture className={className}>
      <source
        media="(max-width: 760px)"
        srcSet={media.mobileSrcSet}
        sizes={mobileSizes}
        width={1024}
        height={1024}
      />
      <img
        src={media.hero}
        srcSet={media.srcSet}
        sizes={sizes}
        width={media.width}
        height={media.height}
        alt={themes[id].imageAlt}
        loading={priority ? undefined : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding={priority ? 'sync' : 'async'}
      />
    </picture>
  );
}
