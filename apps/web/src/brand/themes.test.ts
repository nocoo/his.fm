import { expect, it } from 'bun:test';
import { themeIds } from '../shared/appearance';
import { themeChromeColor, themeCoverFrameSrc, themeFaviconPngSrc, themeFaviconSrc, themes } from './themes';

it('maps browser chrome, cover frames, and favicon paths for all 8 themes', () => {
  for (const id of themeIds) {
    const [paper, ink] = themes[id].palette;
    expect(themeChromeColor(id, '/')).toBe(id === 'stillwood' || id === 'window-seat' ? ink : paper);
    expect(themeChromeColor(id, '/episodes')).toBe(paper);
    expect(themeChromeColor(id, '/', true)).toBe(ink);
    expect(themeCoverFrameSrc(id)).toBe(`/brand/frames/${id}.svg`);
    expect(themeFaviconSrc(id)).toBe(`/brand/favicons/${id}.svg`);
    expect(themeFaviconPngSrc(id)).toBe(`/brand/favicons/${id}-32.png`);
  }
});
