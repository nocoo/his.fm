import rawLayouts from '../brand/cover-frame-layouts.tsv?raw';
import type { ThemeId } from './appearance';
import { escapeXml } from './primitives';

export const coverSize = 1600;
export const coverDesignSize = 1024;
export const shareArtworkFocusY = 0.4;
export const escapeCoverXml = escapeXml;
export const coverFontFamilies: Record<string, string> = {
  'noto-sans-sc': 'Noto Sans SC',
  'noto-serif-sc': 'Noto Serif SC',
  'space-grotesk': 'Space Grotesk',
};

type CoverTextSlot = {
  template: string;
  x: number;
  y: number;
  size: number;
  fill: string;
  font: string;
  weight: number;
  maxWidth: number;
  tracking: number;
};
type CoverLayout = {
  frameDigest: string;
  paper: string;
  ink: string;
  accent: string;
  artwork: { x: number; y: number; width: number; height: number };
  text: CoverTextSlot[];
};

const fontWidths: Record<string, number[]> = {};
const parsedLayouts = {} as Record<ThemeId, CoverLayout>;

for (const line of rawLayouts.trim().split('\n')) {
  const cols = line.split('\t');
  if (cols[0] === 'theme') {
    const [, id, frameDigest, paper, ink, accent, art] = cols;
    const [x, y, width, height] = art ? art.split(',').map(Number) : [0, 0, coverDesignSize, coverDesignSize];
    parsedLayouts[id as ThemeId] = {
      frameDigest,
      paper,
      ink,
      accent,
      artwork: { x, y, width, height },
      text: [],
    };
  } else if (cols[0] === 'slot') {
    const [, id, template, x, y, size, fill, font, weight, maxWidth, tracking] = cols;
    parsedLayouts[id as ThemeId].text.push({
      template,
      x: Number(x),
      y: Number(y),
      size: Number(size),
      fill,
      font,
      weight: Number(weight),
      maxWidth: Number(maxWidth),
      tracking: tracking ? Number(tracking) : 0,
    });
  } else if (cols[0] === 'widths') {
    fontWidths[cols[1]] = cols[2].split(',').map(Number);
  }
}

for (const [key, a, b, t] of [
  ['noto-sans-sc:550', 'noto-sans-sc:500', 'noto-sans-sc:850', 50 / 350],
  ['noto-sans-sc:600', 'noto-sans-sc:500', 'noto-sans-sc:850', 100 / 350],
  ['noto-sans-sc:650', 'noto-sans-sc:500', 'noto-sans-sc:850', 150 / 350],
  ['space-grotesk:600', 'space-grotesk:500', 'space-grotesk:700', 0.5],
] as const) {
  fontWidths[key] = fontWidths[a].map((v, i) => v + (fontWidths[b][i] - v) * t);
}

export const coverLayouts: Record<ThemeId, CoverLayout> = parsedLayouts;
export type CoverCopy = { title: string; episodeNumber?: number; categoryName?: string };

export function coverArtwork(theme: ThemeId) {
  const art = coverLayouts[theme].artwork;
  const bleed = art.width === coverDesignSize && art.height === coverDesignSize ? 0 : 2;
  return { x: art.x - bleed, y: art.y - bleed, width: art.width + bleed * 2, height: art.height + bleed * 2 };
}

const textWidth = (value: string, font = 'noto-sans-sc:500') =>
  Array.from(value).reduce((sum, ch) => sum + (fontWidths[font][ch.charCodeAt(0) - 32] ?? 1), 0);

export function splitCoverTitle(title: string): [string, string] {
  const value = title.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(value);
  const width = textWidth(value);
  if (width <= 8) return [value, ''];
  let split = 1;
  let best = Number.POSITIVE_INFINITY;
  for (let i = 1; i < chars.length; i++) {
    const left = chars.slice(0, i).join('');
    const p = textWidth(left) / width;
    if (p < 0.3 || p > 0.7) continue;
    const score =
      Math.abs(p - 0.5) +
      (/[，。？！；：、,!?;:\s—–-]$/u.test(left) ? -0.14 : 0) +
      (/[a-z0-9]$/i.test(left) && /^[a-z0-9]/i.test(chars[i]) ? 0.5 : 0);
    if (score < best) {
      best = score;
      split = i;
    }
  }
  return [chars.slice(0, split).join('').trim(), chars.slice(split).join('').trim()];
}

export function coverText(theme: ThemeId, copy: CoverCopy) {
  const [title1, title2] = splitCoverTitle(copy.title);
  const number =
    Number.isInteger(copy.episodeNumber) && (copy.episodeNumber ?? 0) > 0
      ? String(copy.episodeNumber).padStart(3, '0')
      : '';
  const category = copy.categoryName?.trim() ?? '';
  const titleSlots = coverLayouts[theme].text.filter((s) => s.template.startsWith('{title'));
  const rendered = coverLayouts[theme].text.flatMap((slot) => {
    if (slot.template.includes('{number}') && !number && !slot.template.includes('{category}')) return [];
    let value = slot.template
      .replace('{number}', number)
      .replace('{category}', category)
      .replace('{title1}', title1)
      .replace('{title2}', title2);
    if (slot.template.includes('{category}')) {
      if (!number && slot.template.includes('{number}')) value = category;
      else if (!category) value = value.replace(/\s*\/\s*$/, '');
    }
    if (!value) return [];
    const font = `${slot.font}:${slot.weight}`;
    const avail = () => slot.maxWidth - Math.max(0, Array.from(value).length - 1) * slot.tracking;
    while (value.length > 1 && textWidth(value, font) * slot.size * 0.65 > avail()) {
      value = `${Array.from(value.replace(/…$/u, '')).slice(0, -1).join('')}…`;
    }
    const fontSize = Math.min(slot.size, avail() / textWidth(value, font));
    const y = slot.template === '{title1}' && !title2 ? (titleSlots[0].y + titleSlots[1].y) / 2 : slot.y;
    return [{ ...slot, y, value, fontSize, fontFamily: coverFontFamilies[slot.font] }];
  });
  const first = rendered.find((s) => s.template === '{title1}');
  const second = rendered.find((s) => s.template === '{title2}');
  if (first && second) {
    const unified = Math.min(first.fontSize, second.fontSize);
    const baseSize = Math.min(first.size, second.size);
    first.fontSize = unified;
    second.fontSize = unified;
    if (unified < baseSize) {
      const gap = (second.y - first.y) * (unified / baseSize);
      const midBaseline = (first.y + second.y) / 2 - 0.35 * (baseSize - unified);
      first.y = Math.round((midBaseline - gap / 2) * 100) / 100;
      second.y = Math.round((midBaseline + gap / 2) * 100) / 100;
    }
  }
  return rendered;
}

const unwrapSvg = (svg: string) => svg.replace(/<svg\b[^>]*>/, '').replace(/<\/svg>\s*$/, '');

export function composeCoverSvg(
  theme: ThemeId,
  copy: CoverCopy,
  artworkDataUrl: string,
  frameSvg: string,
  fontFamilies: Record<string, string> = coverFontFamilies,
): string {
  const layout = coverLayouts[theme];
  const art = coverArtwork(theme);
  const text = coverText(theme, copy)
    .map(
      (s) =>
        `<text x="${s.x}" y="${s.y}" fill="${s.fill}" font-family="${escapeXml(fontFamilies[s.font])}" font-size="${s.fontSize}" font-weight="${s.weight}" letter-spacing="${s.tracking}">${escapeXml(s.value)}</text>`,
    )
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${coverSize}" height="${coverSize}" viewBox="0 0 ${coverDesignSize} ${coverDesignSize}"><rect width="1024" height="1024" fill="${layout.paper}"/><svg x="${art.x}" y="${art.y}" width="${art.width}" height="${art.height}" overflow="hidden"><image width="${art.width}" height="${art.height}" preserveAspectRatio="xMidYMid slice" href="${escapeXml(artworkDataUrl)}"/></svg>${unwrapSvg(frameSvg)}${text}</svg>`;
}

export function composeShareSvg(
  wordmarkSvg: string,
  artwork?: { dataUrl: string; width: number; height: number },
  width = 1200,
  height = 630,
): string {
  const dims = [width, height, ...(artwork ? [artwork.width, artwork.height] : [])];
  if (!dims.every((v) => Number.isSafeInteger(v) && v > 0)) {
    throw new RangeError('Share artwork dimensions must be positive safe integers');
  }
  const shortSide = Math.min(width, height);
  const inset = shortSide * 0.05;
  const pos = shortSide * 0.1;
  const wordmarkWidth = shortSide * 0.42;
  const ink = artwork ? '#ECEBE1' : '#263C35';
  const wordmark = unwrapSvg(wordmarkSvg).replace(/fill="#263C35"/gi, `fill="${ink}"`);
  const scale = artwork ? Math.max(width / artwork.width, height / artwork.height) : 1;
  const imgW = artwork ? artwork.width * scale : width;
  const imgH = artwork ? artwork.height * scale : height;
  const top = Math.max(0, Math.min(imgH - height, imgH * shareArtworkFocusY - height / 2));
  const bg = artwork
    ? `<image x="${(width - imgW) / 2}" y="${-top}" width="${imgW}" height="${imgH}" href="${escapeXml(artwork.dataUrl)}"/>`
    : `<defs><filter id="flax-paper"><feTurbulence type="fractalNoise" baseFrequency=".7 .35" numOctaves="3" seed="5"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".07"/></feComponentTransfer><feBlend in="SourceGraphic" mode="multiply"/></filter></defs><rect width="${width}" height="${height}" fill="#ECEBE1" filter="url(#flax-paper)"/>`;
  const outline = artwork
    ? ' stroke="#263C35" stroke-width="6" stroke-linejoin="round" paint-order="stroke fill"'
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bg}<rect x="${inset}" y="${inset}" width="${width - inset * 2}" height="${height - inset * 2}" fill="none" stroke="${ink}" stroke-opacity=".6" stroke-width="${shortSide * 0.0012}"/><svg x="${pos}" y="${pos}" width="${wordmarkWidth}" height="${(wordmarkWidth * 146) / 384}" viewBox="108 12 384 146"><g${outline}>${wordmark}</g></svg></svg>`;
}
