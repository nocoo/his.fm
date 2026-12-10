import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { openSearchPanel } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { Button } from '@nocoo/basalt';
import { SegmentControl } from '@nocoo/basalt/components/segment-control';
import {
  Bold,
  Code,
  Heading2,
  Italic,
  Link,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Search,
  Undo2,
} from '@nocoo/basalt/icons';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { useDeferredValue, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ReadingText } from '../../shared/ReadingText';
import { CopyButton } from '../production/controls';
import { prefixLines, wrapSelection } from './commands';
import './markdown.css';

const query = '(min-width: 1024px)';
const subscribe = (change: () => void) => {
  const media = matchMedia(query);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
};
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.heading, color: 'hsl(var(--basalt-primary))', fontWeight: '600' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: [tags.url, tags.link], color: 'hsl(var(--basalt-primary))' },
    { tag: [tags.processingInstruction, tags.meta], color: 'hsl(var(--basalt-muted-foreground))' },
    { tag: tags.monospace, fontFamily: 'ui-monospace, monospace' },
  ]),
);
const phrases = EditorState.phrases.of({
  Find: '查找',
  Replace: '替换',
  next: '下一个',
  previous: '上一个',
  all: '全部',
  'match case': '区分大小写',
  regexp: '正则表达式',
  'by word': '全词匹配',
  replace: '替换',
  'replace all': '全部替换',
  close: '关闭',
  'No matches': '没有匹配项',
  'Go to line': '跳转到行',
  go: '跳转',
});
const wrapKey = (marker: string) => (view: EditorView) => {
  if (view.state.readOnly) return false;
  view.dispatch(wrapSelection(view.state, marker));
  return true;
};
const formatTools = [
  { label: '章节标题', icon: Heading2, run: (s: EditorState) => prefixLines(s, '## ') },
  { label: '加粗', icon: Bold, run: (s: EditorState) => wrapSelection(s, '**') },
  { label: '斜体', icon: Italic, run: (s: EditorState) => wrapSelection(s, '*') },
  { label: '项目列表', icon: List, run: (s: EditorState) => prefixLines(s, '- ') },
  { label: '编号列表', icon: ListOrdered, run: (s: EditorState) => prefixLines(s, '1. ') },
  { label: '引用', icon: Quote, run: (s: EditorState) => prefixLines(s, '> ') },
  { label: '链接', icon: Link, run: (s: EditorState) => wrapSelection(s, '[', '](https://)') },
  { label: '代码', icon: Code, run: (s: EditorState) => wrapSelection(s, '`') },
];
const scrollIntoIsland = EditorView.scrollHandler.of((view) => {
  view.requestMeasure({
    key: view,
    read: (ed) => {
      if (!ed.dom.getClientRects().length) return null;
      const island = ed.dom.closest('.admin-content-island');
      const cursor = ed.coordsAtPos(ed.state.selection.main.head);
      if (!island || !cursor) return null;
      const bounds = island.getBoundingClientRect();
      const delta =
        cursor.top < bounds.top + 100
          ? cursor.top - bounds.top - 100
          : cursor.bottom > bounds.bottom - 24
            ? cursor.bottom - bounds.bottom + 24
            : 0;
      return { island, top: island.scrollTop + delta };
    },
    write: (m) => {
      if (m) m.island.scrollTop = m.top;
    },
  });
  return true;
});
const baseExtensions = [
  markdown({ base: markdownLanguage }),
  highlight,
  EditorView.lineWrapping,
  phrases,
  keymap.of([
    { key: 'Mod-b', run: wrapKey('**') },
    { key: 'Mod-i', run: wrapKey('*') },
  ]),
  scrollIntoIsland,
];
const basicSetup = {
  lineNumbers: false,
  foldGutter: false,
  highlightActiveLineGutter: false,
  highlightActiveLine: false,
  autocompletion: false,
  bracketMatching: false,
  closeBrackets: false,
};

export function MarkdownEditor({
  id,
  label,
  value,
  defaultValue = '',
  onChange,
  name,
  disabled = false,
  maxLength,
  placeholder = '用 Markdown 写下你的想法……',
  defaultMode = 'edit',
  previewClassName = '',
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
}: {
  id: string;
  label: string;
  value?: string;
  defaultValue?: string;
  onChange: (value: string) => void;
  name?: string;
  disabled?: boolean;
  maxLength: number;
  placeholder?: string;
  defaultMode?: 'edit' | 'preview';
  previewClassName?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}) {
  const [draft, setDraft] = useState(defaultValue);
  const content = value ?? draft;
  const preview = useDeferredValue(content);
  const [mode, setMode] = useState<string>(defaultMode);
  const wide = useSyncExternalStore(
    subscribe,
    () => matchMedia(query).matches,
    () => false,
  );
  const display = mode === 'split' && !wide ? 'edit' : mode;
  const editor = useRef<ReactCodeMirrorRef>(null);
  const [history, setHistory] = useState({ undo: false, redo: false });
  const overflow = content.length > maxLength;
  const extensions = useMemo(
    () => [
      ...baseExtensions,
      EditorView.contentAttributes.of({
        id,
        'aria-label': label,
        'aria-describedby': [describedBy, `${id}-status`].filter(Boolean).join(' '),
        'aria-invalid': String(invalid || overflow),
        spellcheck: 'false',
      }),
    ],
    [id, label, overflow, describedBy, invalid],
  );
  const viewCommands = [
    { label: '撤销', icon: Undo2, run: undo, disabled: !history.undo, refocus: true },
    { label: '重做', icon: Redo2, run: redo, disabled: !history.redo, refocus: true },
    { label: '查找与替换', icon: Search, run: openSearchPanel, disabled: false, refocus: false },
  ];
  return (
    <fieldset className="markdown-editor" data-mode={display} aria-label={`${label}编辑器`}>
      {name && <input type="hidden" name={name} value={content} disabled={disabled} />}
      <div className="markdown-toolbar">
        <SegmentControl
          legend={<span className="sr-only">{label}显示方式</span>}
          value={display}
          onValueChange={setMode}
          options={[
            { value: 'edit', label: '编辑' },
            { value: 'preview', label: '预览' },
            ...(wide ? [{ value: 'split', label: '分栏' }] : []),
          ]}
        />
        <CopyButton label="复制 Markdown" read={() => content} disabled={!content} />
        {display !== 'preview' && (
          <fieldset className="markdown-tools" aria-label="Markdown 格式工具">
            {formatTools.map(({ label: toolLabel, icon: Icon, run }) => (
              <Button
                key={toolLabel}
                type="button"
                size="icon"
                variant="ghost"
                aria-label={toolLabel}
                title={toolLabel}
                disabled={disabled}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const view = editor.current?.view;
                  if (view) {
                    view.dispatch({ ...run(view.state), scrollIntoView: true, userEvent: 'input' });
                    view.focus();
                  }
                }}
              >
                <Icon size={16} strokeWidth={1.5} />
              </Button>
            ))}
            <span className="markdown-tool-divider" />
            {viewCommands.map(({ label: cmdLabel, icon: Icon, run, disabled: unavailable, refocus }) => (
              <Button
                key={cmdLabel}
                type="button"
                size="icon"
                variant="ghost"
                aria-label={cmdLabel}
                title={cmdLabel}
                disabled={disabled || unavailable}
                onClick={() => {
                  const view = editor.current?.view;
                  if (view) {
                    run(view);
                    if (refocus) view.focus();
                  }
                }}
              >
                <Icon size={16} strokeWidth={1.5} />
              </Button>
            ))}
          </fieldset>
        )}
      </div>
      <div className="markdown-panes">
        <div className="markdown-source" hidden={display === 'preview'}>
          <CodeMirror
            ref={editor}
            value={content}
            theme="none"
            editable={!disabled}
            readOnly={disabled}
            placeholder={placeholder}
            extensions={extensions}
            indentWithTab={false}
            basicSetup={basicSetup}
            onChange={(next) => {
              setDraft(next);
              onChange(next);
            }}
            onUpdate={({ state }) => {
              const next = { undo: undoDepth(state) > 0, redo: redoDepth(state) > 0 };
              setHistory((cur) => (cur.undo === next.undo && cur.redo === next.redo ? cur : next));
            }}
          />
        </div>
        {display !== 'edit' && (
          <section className="markdown-preview" aria-label={`${label}预览`}>
            {preview.trim() ? (
              <ReadingText text={preview} className={previewClassName} />
            ) : (
              <p className="admin-muted">写下内容后，在这里预览排版。</p>
            )}
          </section>
        )}
      </div>
      <div id={`${id}-status`} className={`markdown-status ${overflow ? 'admin-error' : 'admin-muted'}`}>
        <span>
          {content.length.toLocaleString()} / {maxLength.toLocaleString()} 字
          {overflow ? ' · 超出保存上限，请精简内容' : ''}
        </span>
        <span>Markdown · ⌘ / Ctrl B 加粗 · F 查找</span>
      </div>
    </fieldset>
  );
}
