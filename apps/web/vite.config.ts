import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { productionProxy } from './scripts/production-proxy.ts';

process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV = 'false';

const shardSpecs = {
  sans: ['Noto Sans SC', '100 900', 'optional', '../../../../artwork/identity/fonts/'],
  serif: ['Noto Serif SC', '200 900', 'optional', '../../../../artwork/identity/fonts/themes/'],
  jinkai: ['TsangerJinKai02', '400', 'swap', '/admin/fonts/jinkai/'],
} as const;

const staticFaces = [
  ['Space Grotesk', 'normal', '300 700', '../../../../artwork/identity/fonts/space-grotesk.woff2'],
  ['Instrument Serif', 'normal', '400', '../../../../artwork/identity/fonts/themes/instrument-serif.woff2'],
  [
    'Instrument Serif',
    'italic',
    '400',
    '../../../../artwork/identity/fonts/themes/instrument-serif-italic.woff2',
  ],
  ['Syne', 'normal', '400 800', '../../../../artwork/identity/fonts/themes/syne.woff2'],
]
  .map(
    ([fam, style, weight, src]) =>
      `@font-face{font-family:"${fam}";font-style:${style};font-weight:${weight};font-display:optional;src:url("${src}") format("woff2");}`,
  )
  .join('\n');

function buildFontCss(groups: readonly (keyof typeof shardSpecs)[], includeStatic = false) {
  const lines = readFileSync(resolve(import.meta.dirname, 'src/brand/font-shards.tsv'), 'utf8')
    .trim()
    .split('\n');
  const rules = includeStatic ? [staticFaces] : [];
  for (const line of lines) {
    const [group, file, range] = line.split('\t') as [keyof typeof shardSpecs, string, string];
    if (!groups.includes(group)) continue;
    const [fam, weight, display, prefix] = shardSpecs[group];
    rules.push(
      `@font-face{font-family:"${fam}";font-style:normal;font-weight:${weight};font-display:${display};src:url("${prefix}${file}") format("woff2");unicode-range:${range};}`,
    );
  }
  return `${rules.join('\n')}\n`;
}

function fontFacesPlugin(): Plugin {
  const publicCss = resolve(import.meta.dirname, 'src/public/public.css');
  const productionCss = resolve(import.meta.dirname, 'src/admin/production/production.css');
  return {
    name: 'hisfm-font-faces',
    enforce: 'pre',
    transform(code, id) {
      const cleanId = id.split('?', 1)[0];
      if (cleanId === publicCss) return `${buildFontCss(['sans', 'serif'], true)}${code}`;
      if (cleanId === productionCss) return `${buildFontCss(['jinkai'])}${code}`;
      return null;
    },
  };
}

export default defineConfig(({ mode }) => ({
  html: {
    cspNonce: '__HISFM_CSP_NONCE__',
  },
  define: {
    __BUILD_REVISION__: JSON.stringify(
      execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    ),
  },
  plugins: [
    fontFacesPlugin(),
    react(),
    productionProxy(),
    cloudflare({
      // `--mode development` runs against local Miniflare state; any other mode keeps the
      // production bindings of cloudflare.config.ts and talks to the real D1 and R2.
      remoteBindings: mode !== 'development',
      inspectorPort: false,
      ...(process.env.CLOUDFLARE_PERSIST_STATE
        ? { persistState: { path: process.env.CLOUDFLARE_PERSIST_STATE } }
        : {}),
    }),
  ],
  server: {
    host: '127.0.0.1',
    port: 7056,
    strictPort: true,
    allowedHosts: ['hisfm.dev.hexly.ai'],
  },
}));
