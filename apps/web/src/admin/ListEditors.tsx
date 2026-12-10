import { Button, Field, Input, LayerCard } from '@nocoo/basalt';
import { Textarea } from '@nocoo/basalt/components/textarea';
import { ArrowDown, ArrowUp, Plus, Trash2 } from '@nocoo/basalt/icons';
import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import { type EpisodeTopic, episodeTopicsSchema, type Mention, mentionsSchema } from '../shared/episode';
import { MarkdownEditor } from './markdown/MarkdownEditor';

function wrapRows<T>(items: T[]): { key: string; item: T }[] {
  return items.map((item) => ({ key: crypto.randomUUID(), item }));
}

function useKeyedRows<T>(value: T[], onChange: (items: T[]) => void) {
  const [rows, setRows] = useState(() => wrapRows(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (value !== lastEmitted.current) setRows(wrapRows(value));
  }, [value]);
  const update = (next: { key: string; item: T }[]) => {
    setRows(next);
    const items = next.map((row) => row.item);
    lastEmitted.current = items;
    onChange(items);
  };
  const patch = (index: number, item: T) =>
    update(rows.map((row, i) => (i === index ? { ...row, item } : row)));
  const remove = (key: string) => update(rows.filter((row) => row.key !== key));
  const add = (item: T) => update([...rows, { key: crypto.randomUUID(), item }]);
  const move = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    [next[index], next[target]] = [next[target], next[index]];
    update(next);
  };
  return { rows, patch, remove, add, move };
}

export function parseMentionsInput(mentions: Mention[]) {
  return mentionsSchema.safeParse(
    mentions
      .filter((m) => m.name.trim() || m.description.trim() || m.url)
      .map((m) => ({
        name: m.name.trim(),
        description: m.description.trim(),
        ...(m.url?.trim() ? { url: m.url.trim() } : {}),
      })),
  );
}

export function parseTopicsInput(topics: EpisodeTopic[]) {
  return episodeTopicsSchema.safeParse(
    topics
      .filter((t) => t.title.trim() || t.detail.trim() || t.sourceUrls.length)
      .map((t) => ({ title: t.title.trim(), detail: t.detail.trim(), sourceUrls: t.sourceUrls })),
  );
}

export function MentionsEditor({
  value,
  onChange,
  disabled = false,
}: {
  value: Mention[];
  onChange: (mentions: Mention[]) => void;
  disabled?: boolean;
}) {
  const { rows, patch, remove, add } = useKeyedRows(value, onChange);
  return (
    <LayerCard padding="none">
      <LayerCard.Header>
        <strong>本期提到</strong>
      </LayerCard.Header>
      <LayerCard.Body className="studio-stack studio-padding">
        <p className="admin-muted studio-prose">
          按播出顺序列出本期提到的人、作品或资料。每项需填写名称和一句话说明；链接可选。
        </p>
        {rows.map(({ key, item }, index) => (
          <div key={key} className="studio-stack studio-mention-row">
            <div className="studio-grid">
              <Field label="名称" htmlFor={`mention-name-${key}`} required>
                <Input
                  id={`mention-name-${key}`}
                  value={item.name}
                  disabled={disabled}
                  maxLength={200}
                  onChange={(e) => patch(index, { ...item, name: e.target.value })}
                />
              </Field>
              <Field label="链接（可选）" htmlFor={`mention-url-${key}`}>
                <Input
                  id={`mention-url-${key}`}
                  value={item.url ?? ''}
                  disabled={disabled}
                  maxLength={2048}
                  placeholder="https://"
                  onChange={(e) => patch(index, { ...item, url: e.target.value.trim() || undefined })}
                />
              </Field>
            </div>
            <Field label="说明" htmlFor={`mention-description-${key}`} required>
              <Input
                id={`mention-description-${key}`}
                value={item.description}
                disabled={disabled}
                maxLength={500}
                placeholder="一句话说明它是什么、与本期有何关系"
                onChange={(e) => patch(index, { ...item, description: e.target.value })}
              />
            </Field>
            <Button type="button" variant="ghost" disabled={disabled} onClick={() => remove(key)}>
              <Trash2 size={16} /> 移除
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={disabled || rows.length >= 50}
          onClick={() => add({ name: '', description: '' })}
        >
          <Plus size={16} /> 添加一条
        </Button>
      </LayerCard.Body>
    </LayerCard>
  );
}

export function TopicsEditor({
  value,
  onChange,
  disabled = false,
}: {
  value: EpisodeTopic[];
  onChange: (topics: EpisodeTopic[]) => void;
  disabled?: boolean;
}) {
  const { rows, patch, remove, add, move } = useKeyedRows(value, onChange);
  return (
    <LayerCard padding="none">
      <LayerCard.Header>
        <strong>本期听点</strong>
      </LayerCard.Header>
      <LayerCard.Body className="studio-stack studio-padding">
        <p className="admin-muted studio-prose">
          按节目顺序列出本期讲到的主题。标题用于目录与卡片预告，说明写展开后的内容；来源链接可留空。
        </p>
        {rows.map(({ key, item }, index) => (
          <div key={key} className="studio-stack studio-mention-row">
            <Field label={`第 ${index + 1} 个主题`} htmlFor={`topic-title-${key}`} required>
              <Input
                id={`topic-title-${key}`}
                value={item.title}
                disabled={disabled}
                maxLength={120}
                placeholder="例如：实验室怎样关住训练中的模型"
                onChange={(e) => patch(index, { ...item, title: e.target.value })}
              />
            </Field>
            <Field label="展开说明" htmlFor={`topic-detail-${key}`}>
              <Textarea
                id={`topic-detail-${key}`}
                value={item.detail}
                disabled={disabled}
                maxLength={2000}
                rows={3}
                placeholder="这一段讲到的具体内容，两到三句即可"
                onChange={(e) => patch(index, { ...item, detail: e.target.value })}
              />
            </Field>
            <Field label="来源链接（可选）" htmlFor={`topic-sources-${key}`} hint="每行一个 HTTPS 地址">
              <Textarea
                id={`topic-sources-${key}`}
                value={item.sourceUrls.join('\n')}
                disabled={disabled}
                rows={2}
                placeholder="https://"
                onChange={(e) =>
                  patch(index, {
                    ...item,
                    sourceUrls: e.target.value
                      .split(/\s+/)
                      .map((u) => u.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
            <div className="studio-row">
              <Button
                type="button"
                variant="ghost"
                disabled={disabled || index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={16} /> 上移
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={disabled || index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={16} /> 下移
              </Button>
              <Button type="button" variant="ghost" disabled={disabled} onClick={() => remove(key)}>
                <Trash2 size={16} /> 移除
              </Button>
            </div>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={disabled || rows.length >= 30}
          onClick={() => add({ title: '', detail: '', sourceUrls: [] })}
        >
          <Plus size={16} /> 添加一个主题
        </Button>
      </LayerCard.Body>
    </LayerCard>
  );
}

export type ProseFieldKey = 'lead' | 'body' | 'researchNote' | 'credits';

const PROSE_FIELDS: readonly {
  key: ProseFieldKey;
  idSuffix: string;
  label: string;
  maxLength: number;
  hint?: string;
  placeholder?: string;
}[] = [
  {
    key: 'lead',
    idSuffix: 'lead',
    label: '开篇导语',
    maxLength: 4000,
    hint: '节目开头的一段话，说明这一期从哪里讲起。支持 Markdown。',
    placeholder: '这一期从哪个具体的场景讲起……',
  },
  {
    key: 'body',
    idSuffix: 'body',
    label: '其余正文',
    maxLength: 20000,
    hint: '不属于听点、说明或致谢的补充内容，可留空。',
    placeholder: '补充段落、延伸阅读等',
  },
  {
    key: 'researchNote',
    idSuffix: 'research-note',
    label: '研究边界',
    maxLength: 4000,
    hint: '方法说明与免责声明，例如「公司自报数据按据称处理」。',
    placeholder: '这一期怎样处理未经独立核实的数据……',
  },
  {
    key: 'credits',
    idSuffix: 'credits',
    label: '致谢与许可',
    maxLength: 4000,
    hint: '旁白、音乐与许可说明。',
    placeholder: '本期旁白、片头片尾音乐与授权说明',
  },
];

export function ProseFields({
  idPrefix,
  values,
  defaultValues,
  errors,
  disabled,
  onChange,
  onDirty,
  afterLead,
}: {
  idPrefix?: string;
  values?: Record<ProseFieldKey, string>;
  defaultValues?: Record<ProseFieldKey, string>;
  errors?: Record<string, string>;
  disabled: boolean;
  onChange?: (key: ProseFieldKey, value: string) => void;
  onDirty?: () => void;
  afterLead?: ReactNode;
}) {
  return (
    <>
      {PROSE_FIELDS.map(({ key, idSuffix, label, maxLength, hint, placeholder }) => {
        const id = idPrefix ? `${idPrefix}-${idSuffix}` : key;
        return (
          <Fragment key={key}>
            <Field label={label} htmlFor={id} error={errors?.[key]} hint={hint}>
              <MarkdownEditor
                id={id}
                name={values ? undefined : key}
                label={label}
                value={values?.[key]}
                defaultValue={defaultValues?.[key]}
                maxLength={maxLength}
                disabled={disabled}
                placeholder={placeholder}
                onChange={(next) => {
                  onChange?.(key, next);
                  onDirty?.();
                }}
              />
            </Field>
            {key === 'lead' && afterLead}
          </Fragment>
        );
      })}
    </>
  );
}
