import { type ImgHTMLAttributes, useState } from 'react';
import { themeCoverFrameSrc } from '../brand/themes';
import type { ThemeId } from '../shared/appearance';
import { type CoverCopy, coverArtwork, coverDesignSize, coverText } from '../shared/cover-composition';
import { useResolvedThemeId } from '../shared/useResolvedThemeId';

function checkLoadedImage(image: HTMLImageElement | null) {
  // A server-rendered image can fail before React attaches its error handler.
  if (image?.complete && image.currentSrc && !image.naturalWidth) {
    image.dispatchEvent(new Event('error'));
  }
}

export type FramedCoverProps = {
  src: string;
  alt?: string;
  className?: string;
  imageClassName?: string;
  themeId?: ThemeId;
  onCoverError?: () => void;
} & CoverCopy &
  Pick<
    ImgHTMLAttributes<HTMLImageElement>,
    'loading' | 'width' | 'height' | 'draggable' | 'srcSet' | 'sizes' | 'fetchPriority' | 'decoding'
  >;

export function FramedCover({
  src,
  alt = '',
  className = '',
  imageClassName = '',
  themeId,
  title,
  episodeNumber,
  categoryName,
  onCoverError,
  ...imgProps
}: FramedCoverProps) {
  const { themeId: resolvedTheme, resolved: themeResolved } = useResolvedThemeId(themeId);
  const frameSrc = themeResolved ? themeCoverFrameSrc(resolvedTheme) : null;
  const [failedFrame, setFailedFrame] = useState<string | null>(null);
  const [failedSet, setFailedSet] = useState<string>();
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | null>(null);
  const srcSet = imgProps.srcSet === failedSet ? undefined : imgProps.srcSet;
  const frameFailed = !frameSrc || failedFrame === frameSrc;
  if (failedCoverSrc === src) return null;

  const art = coverArtwork(resolvedTheme);
  const pct = (v: number) => `${(v / coverDesignSize) * 100}%`;
  const text = coverText(resolvedTheme, { title, episodeNumber, categoryName });

  return (
    <div
      className={`framed-cover ${className}`.trim()}
      data-cover-theme={themeResolved ? resolvedTheme : undefined}
    >
      <img
        {...imgProps}
        key={srcSet ?? src}
        ref={checkLoadedImage}
        srcSet={srcSet}
        className={`framed-cover-image ${imageClassName}`.trim()}
        src={src}
        alt={alt}
        style={
          frameFailed
            ? undefined
            : { left: pct(art.x), top: pct(art.y), width: pct(art.width), height: pct(art.height) }
        }
        onError={({ currentTarget }) => {
          if (srcSet && currentTarget.currentSrc !== currentTarget.src) {
            setFailedSet(srcSet);
            return;
          }
          setFailedCoverSrc(src);
          onCoverError?.();
        }}
      />
      {frameSrc && !frameFailed && (
        <>
          <img
            key={frameSrc}
            ref={checkLoadedImage}
            className="framed-cover-overlay"
            src={frameSrc}
            alt=""
            aria-hidden="true"
            loading={imgProps.loading}
            width={coverDesignSize}
            height={coverDesignSize}
            onError={() => setFailedFrame(frameSrc)}
          />
          <svg
            className="framed-cover-copy"
            viewBox={`0 0 ${coverDesignSize} ${coverDesignSize}`}
            aria-hidden="true"
            focusable="false"
          >
            {text.map((slot) => (
              <text
                key={slot.template}
                x={slot.x}
                y={slot.y}
                fill={slot.fill}
                fontFamily={slot.fontFamily}
                fontWeight={slot.weight}
                fontSize={slot.fontSize}
                letterSpacing={slot.tracking}
              >
                {slot.value}
              </text>
            ))}
          </svg>
        </>
      )}
    </div>
  );
}
