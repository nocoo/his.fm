import { Lexer, Marked, type RendererObject, type Token, type Tokens } from 'marked';
import { escapeHtml, isSafeHttpUrl } from './primitives';
import type { Production } from './production';
import { lexTranscriptDocument, type TranscriptSpeaker } from './transcript-document';

type PublicationContent = Pick<
  Production,
  | 'title'
  | 'transcript'
  | 'summary'
  | 'assets'
  | 'sources'
  | 'lead'
  | 'topics'
  | 'body'
  | 'researchNote'
  | 'credits'
>;
const ink = '#183d2e';
const muted = '#687469';
const speakerTint = { 主播: '#eef4f0', 预言家: '#f3f0ea' } satisfies Record<TranscriptSpeaker, string>;
export const DEFAULT_READING_LABEL_PREFIX = 'studio-transcript-label';

export function sanitizeReadingIdPrefix(value: string) {
  if (!value) return DEFAULT_READING_LABEL_PREFIX;
  return (
    Array.from(value, (ch) =>
      /[A-Za-z0-9]/.test(ch) ? ch : ch === '_' ? '_5f_' : `_${(ch.codePointAt(0) ?? 0).toString(16)}_`,
    ).join('') || DEFAULT_READING_LABEL_PREFIX
  );
}

const secureUrl = (value: string) => (isSafeHttpUrl(value) ? new URL(value).href : '');

function plain(tokens: Token[]): string {
  return tokens
    .map((token) => {
      if (token.type === 'html' || token.type === 'image' || token.type === 'def') return '';
      if (token.type === 'space' || token.type === 'hr' || token.type === 'br') return '\n';
      if (token.type === 'list')
        return `${token.items.map((item: Tokens.ListItem, i: number) => `${token.ordered ? `${i + 1}.` : '•'} ${plain(item.tokens).trim()}`).join('\n')}\n\n`;
      if (token.type === 'table')
        return `${[token.header, ...token.rows].map((row) => row.map((cell: Tokens.TableCell) => plain(cell.tokens)).join(' / ')).join('\n')}\n\n`;
      if (token.type === 'link') {
        const label = plain(token.tokens ?? []);
        const url = secureUrl(token.href);
        return url && url !== label ? `${label}（${url}）` : label;
      }
      const value =
        'tokens' in token && token.tokens ? plain(token.tokens) : 'text' in token ? String(token.text) : '';
      return ['heading', 'paragraph', 'blockquote', 'code'].includes(token.type) ? `${value}\n\n` : value;
    })
    .join('');
}

export function cleanText(markdown: string): string {
  return plain(Lexer.lex(markdown))
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The copy an editor pastes into another platform, composed from the structured episode. */
export function composePublicationNotes(p: PublicationContent): string {
  return [
    p.lead.trim(),
    p.topics.map((t) => `- **${t.title}**${t.detail ? `：${t.detail}` : ''}`).join('\n'),
    p.body.trim(),
    p.researchNote.trim() && `## 研究边界\n\n${p.researchNote.trim()}`,
    p.credits.trim() && `## 致谢\n\n${p.credits.trim()}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export const formatXiaoyuzhou = (p: PublicationContent): string => cleanText(composePublicationNotes(p));

function createMarked(renderer: RendererObject) {
  return new Marked({ gfm: true, breaks: true, renderer: { html: () => '', image: () => '', ...renderer } });
}

function renderTranscript(
  markdown: string,
  marked: Marked,
  wrapSpeaker: (speaker: TranscriptSpeaker, body: string, index: number) => string,
  sep: string,
) {
  const doc = lexTranscriptDocument(markdown);
  if (!doc.hasSpeakerTurns) return markdown ? marked.parse(markdown, { async: false }) : '';
  let speakerIndex = 0;
  return doc.groups
    .map((group) => {
      const body = group.tokens.length ? marked.parser(group.tokens) : '';
      return group.kind === 'markdown' ? body : wrapSpeaker(group.speaker, body, speakerIndex++);
    })
    .join(sep);
}

export function formatWechat(production: PublicationContent): { html: string; text: string } {
  const references: string[] = [];
  const marked = createMarked({
    paragraph({ tokens }) {
      return `<p style="margin:0 0 18px;line-height:1.9;">${this.parser.parseInline(tokens)}</p>`;
    },
    heading({ tokens }) {
      return `<h2 style="font-size:20px;line-height:1.5;color:${ink};margin:28px 0 14px;">${this.parser.parseInline(tokens)}</h2>`;
    },
    code: ({ text }) =>
      `<pre style="white-space:pre-wrap;font-size:14px;padding:16px;background:#f4f5ee;">${escapeHtml(text)}</pre>`,
    codespan: ({ text }) => `<code>${escapeHtml(text)}</code>`,
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      const url = secureUrl(href);
      if (!url) return label;
      let i = references.indexOf(url);
      if (i < 0) i = references.push(url) - 1;
      return `${label}<sup style="color:${muted};">[${i + 1}]</sup>`;
    },
  });
  const content = renderTranscript(
    production.transcript,
    marked,
    (speaker, body) =>
      `<section data-speaker="${escapeHtml(speaker)}" style="margin:0 0 22px;padding:16px 18px;border-radius:12px;background:${speakerTint[speaker]};"><p style="margin:0 0 12px;font-size:14px;font-weight:600;letter-spacing:0.04em;color:${ink};">${escapeHtml(speaker)}</p><div>${body}</div></section>`,
    '',
  );
  for (const source of production.sources) {
    const url = source.type === 'text' ? '' : secureUrl(source.content);
    if (url && !references.includes(url)) references.push(url);
  }
  const cover = secureUrl(production.assets.cover?.url ?? '');
  const image = cover
    ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(production.title)}" style="display:block;width:100%;height:auto;margin:0 0 24px;"/>`
    : '';
  const footnotes = references.length
    ? `<section style="font-size:13px;color:${muted};word-break:break-all;"><h3 style="font-size:15px;">参考资料</h3>${references.map((url, i) => `<p>[${i + 1}] ${escapeHtml(url)}</p>`).join('')}</section>`
    : '';
  const html = `<section style="font-family:system-ui,-apple-system,sans-serif;font-size:16px;color:${ink};line-height:1.9;">${image}${content}${footnotes}<p style="margin-top:28px;font-size:14px;color:${muted};">his.fm</p></section>`;
  const text = `${cleanText(production.transcript)}${references.length ? `\n\n参考资料\n${references.map((url, i) => `[${i + 1}] ${url}`).join('\n')}` : ''}\n\nhis.fm`;
  return { html, text };
}

export function formatReading(markdown: string, options: { idPrefix?: string } = {}): string {
  const marked = createMarked({
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      const url = secureUrl(href);
      return url
        ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
        : label;
    },
  });
  const prefix = sanitizeReadingIdPrefix(options.idPrefix ?? DEFAULT_READING_LABEL_PREFIX);
  return renderTranscript(
    markdown,
    marked,
    (speaker, body, i) => {
      const id = `${prefix}-${i}`;
      return `<div class="studio-transcript-block" data-speaker="${escapeHtml(speaker)}" role="group" aria-labelledby="${id}"><div class="studio-transcript-block-label" id="${id}">${escapeHtml(speaker)}</div><div class="studio-transcript-block-body">${body}</div></div>`;
    },
    '\n',
  );
}
