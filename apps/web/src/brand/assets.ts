import type { ThemeId } from '../shared/appearance';

export type ThemeMedia = {
  hero: string;
  srcSet: string;
  mobileSrcSet: string;
  thumbnail: string;
  artwork: string;
  width: number;
  height: number;
};

const base = 'https://f.no.mt/images/identity/';
const identity = (
  id: string,
  h1536: string,
  h768: string,
  m640: string,
  m1024: string,
  thumb: string,
  art: string,
): ThemeMedia => ({
  hero: `${base}${id}-hero-1536-${h1536}.webp`,
  srcSet: `${base}${id}-hero-768-${h768}.webp 768w, ${base}${id}-hero-1536-${h1536}.webp 1536w`,
  mobileSrcSet: `${base}${id}-mobile-640-${m640}.webp 640w, ${base}${id}-mobile-1024-${m1024}.webp 1024w`,
  thumbnail: `${base}${id}-thumbnail-${thumb}.webp`,
  artwork: `${base}${id}-artwork-${art}.webp`,
  width: 1536,
  height: 1024,
});

export const themeMedia: Record<ThemeId, ThemeMedia> = {
  interval: identity(
    'interval',
    '461236cb41960db3',
    '5d66957098de4ec6',
    'a0199dcaefd55c8c',
    '346c3357ee180c51',
    '0d8a21b50662c632',
    'c3a19df4101a5e9b',
  ),
  'soft-landing': identity(
    'soft-landing',
    '875a811b250879c7',
    'd0465cf1dcb055cd',
    '01840f8796dd0eaf',
    '2275c7fd234bd699',
    'acc77e560a3281d7',
    'f20962ecaec86c33',
  ),
  'human-sample': identity(
    'human-sample',
    '535965e06598b9f4',
    '3b6cea7dacb3a1ab',
    '3367b31e4be73a62',
    '18919a4b258cdc21',
    '7ab089a53dae8e8c',
    '0b5157021a12c40c',
  ),
  stillwood: identity(
    'stillwood',
    '0ac994064a850409',
    '3aafc4b391e5cc84',
    '04cb16bb2d5dfd6c',
    '871d34dd1fd5f610',
    '63b3cb771afbd429',
    'c1908adc2f55b869',
  ),
  'tidal-hours': identity(
    'tidal-hours',
    '4fdbd8488d66788b',
    '6fae01149e2daaed',
    '5b12f64e70e85d17',
    'dea8cd7d6a531c6d',
    '685a8026ee75ee51',
    'f78b2d651ed14b53',
  ),
  'window-seat': identity(
    'window-seat',
    'f929dc61e0c12a37',
    '4fa61b705ec3d73f',
    'e118550984be58ef',
    '77471d06277d05c7',
    '70f02f9fe75ee3f1',
    '3391b0be3d2e27bf',
  ),
  'alpine-bloom': identity(
    'alpine-bloom',
    '860c9a3358b8ee09',
    '9ac25b2c2f392464',
    'b53868b9198f3fc6',
    '1107b7111c91e69c',
    '91e3803f7e94eb17',
    '9f263efd4f23a5d8',
  ),
  grove: {
    hero: 'https://f.no.mt/images/hero-retina-20260926-1752.webp',
    srcSet:
      'https://f.no.mt/images/hero-retina-20260926-1752.webp 1752w, https://f.no.mt/images/hero-retina-20260926-3504.webp 3504w',
    mobileSrcSet:
      'https://f.no.mt/images/hero-retina-20260926-mobile-1168.webp 1168w, https://f.no.mt/images/hero-retina-20260926-mobile-2336.webp 2336w',
    thumbnail: 'https://f.no.mt/images/hero-retina-20260926-1752.webp',
    artwork: 'https://f.no.mt/images/episode-03.webp',
    width: 3504,
    height: 2336,
  },
};
