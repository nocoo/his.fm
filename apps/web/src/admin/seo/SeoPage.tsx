import { Button, Field, Input, LayerCard, Switch } from '@nocoo/basalt';
import { Banner } from '@nocoo/basalt/components/banner';
import { PageHeader } from '@nocoo/basalt/components/page-header';
import { Textarea } from '@nocoo/basalt/components/textarea';
import { Check } from '@nocoo/basalt/icons';
import type { SiteSeo } from '../../shared/seo';
import { getEnvironment } from '../environment';
import { useSiteSeoSettings } from '../hooks';
import { homepageSocialPreview } from '../model';
import { Choice, Failure } from '../production/controls';
import { SeoOverrideFields, SocialPreview } from './SocialPreview';

type StringKey =
  | 'siteName'
  | 'titleSuffix'
  | 'defaultTitle'
  | 'defaultDescription'
  | 'defaultOgImageUrl'
  | 'podcastDescription'
  | 'podcastAuthor'
  | 'podcastAuthorUrl'
  | 'podcastCoverUrl'
  | 'podcastOwnerEmail'
  | 'language'
  | 'itunesCategory'
  | 'twitterSite';
type FieldSpec = {
  key: StringKey;
  id: string;
  label: string;
  maxLength: number;
  required?: boolean;
  hint?: string;
  rows?: number;
  type?: 'url' | 'email';
  trimOptional?: boolean;
};

const SITE_FIELDS: FieldSpec[] = [
  { key: 'siteName', id: 'site-name', label: '站点名称', maxLength: 80, required: true },
  {
    key: 'titleSuffix',
    id: 'title-suffix',
    label: '标题后缀',
    maxLength: 80,
    hint: '自动追加在页面标题末尾。',
  },
  { key: 'defaultTitle', id: 'default-title', label: '默认标题', maxLength: 120, required: true },
  {
    key: 'defaultDescription',
    id: 'default-description',
    label: '默认描述',
    maxLength: 320,
    rows: 3,
    required: true,
  },
  { key: 'defaultOgImageUrl', id: 'default-og-image', label: '默认分享图', maxLength: 2048, required: true },
];

const PODCAST_FIELDS: FieldSpec[] = [
  { key: 'podcastAuthor', id: 'podcast-author', label: '作者 / 出品方', maxLength: 120, required: true },
  {
    key: 'podcastAuthorUrl',
    id: 'podcast-author-url',
    label: '作者主页',
    type: 'url',
    maxLength: 2048,
    hint: '可选，仅填写已确认的 HTTPS 主页；将在公开页面与结构化数据中显示。',
  },
  {
    key: 'podcastCoverUrl',
    id: 'podcast-cover',
    label: '播客封面',
    maxLength: 2048,
    hint: '留空使用品牌封面。自定义封面需 1400–3000 像素的正方形 PNG 或 JPEG、RGB 色彩；这里只校验地址。',
  },
  {
    key: 'podcastOwnerEmail',
    id: 'podcast-owner-email',
    label: '播客所有者邮箱',
    type: 'email',
    maxLength: 254,
    hint: '由所有者确认后填写，可留空。邮箱会在 RSS 中公开；提交或认领 Spotify 等平台时需用它接收验证邮件。',
  },
  { key: 'language', id: 'site-language', label: '语言代码', maxLength: 12, required: true },
  {
    key: 'itunesCategory',
    id: 'itunes-category',
    label: 'iTunes 分类',
    maxLength: 80,
    required: true,
    hint: '使用 Apple 官方英文分类，例如 Technology；站内栏目名称不作为 iTunes 子分类。',
  },
];

function renderField(f: FieldSpec, value: SiteSeo, patch: (n: Partial<SiteSeo>) => void, pending: boolean) {
  const onChange = (raw: string) => patch({ [f.key]: f.trimOptional ? raw.trim() || undefined : raw });
  return (
    <Field key={f.key} label={f.label} htmlFor={f.id} required={f.required} hint={f.hint}>
      {f.rows ? (
        <Textarea
          id={f.id}
          value={value[f.key] ?? ''}
          rows={f.rows}
          maxLength={f.maxLength}
          disabled={pending}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id={f.id}
          type={f.type}
          value={value[f.key] ?? ''}
          maxLength={f.maxLength}
          disabled={pending}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

export default function SeoPage() {
  const vm = useSiteSeoSettings();
  const value = vm.value;
  const patch = (next: Partial<SiteSeo>) => value && vm.setValue({ ...value, ...next });
  return (
    <div className="admin-page">
      <PageHeader
        title="搜索与分享"
        description="站点级默认标题、播客 Feed 与公开页结构化数据。"
        actions={
          <Button disabled={!vm.dirty || vm.conflict} loading={vm.pending} onClick={() => void vm.save()}>
            <Check size={16} />
            保存 SEO 设置
          </Button>
        }
      />
      {vm.error && <Failure error={vm.error} retry={!vm.saved ? () => void vm.load() : undefined} />}
      {!value && !vm.error && (
        <LayerCard padding="none">
          <LayerCard.Loading label="正在读取 SEO 设置" />
        </LayerCard>
      )}
      {value && (
        <>
          {vm.conflict && (
            <Banner
              tone="warning"
              size="sm"
              description="站点 SEO 已在别处更新。请读取最新设置后重新编辑。"
              action={
                <Banner.Action variant="secondary" loading={vm.pending} onClick={() => void vm.load()}>
                  读取最新设置
                </Banner.Action>
              }
            />
          )}
          <LayerCard className="studio-stack">
            <strong>站点默认</strong>
            <div className="admin-fields">
              {SITE_FIELDS.map((f) => renderField(f, value, patch, vm.pending))}
            </div>
          </LayerCard>
          <LayerCard className="studio-stack">
            <strong>播客 Feed（RSS / Apple Podcasts）</strong>
            {!value.podcastCoverUrl && (
              <p className="admin-muted" role="status">
                未配置专用封面时，RSS 使用 3000 × 3000 JPEG 品牌封面；保存自定义地址可替换。
              </p>
            )}
            <div className="admin-fields">
              {renderField(
                {
                  key: 'podcastDescription',
                  id: 'podcast-description',
                  label: '播客简介',
                  maxLength: 4000,
                  rows: 4,
                  required: true,
                },
                value,
                patch,
                vm.pending,
              )}
              <Field
                label="作者类型"
                htmlFor="podcast-author-type"
                hint="未确认个人身份时保留机构 / 品牌；选择个人前请由本人确认。"
                required
              >
                <Choice
                  id="podcast-author-type"
                  label="作者类型"
                  value={value.podcastAuthorType}
                  disabled={vm.pending}
                  onChange={(v) => patch({ podcastAuthorType: v as SiteSeo['podcastAuthorType'] })}
                  options={[
                    { value: 'Organization', label: '机构 / 品牌（Organization）' },
                    { value: 'Person', label: '个人（Person）' },
                  ]}
                />
              </Field>
              {PODCAST_FIELDS.map((f) => renderField(f, value, patch, vm.pending))}
              <Field label="含成人内容" htmlFor="itunes-explicit">
                <Switch
                  id="itunes-explicit"
                  checked={value.itunesExplicit}
                  disabled={vm.pending}
                  onCheckedChange={(itunesExplicit) => patch({ itunesExplicit })}
                />
              </Field>
              {renderField(
                {
                  key: 'twitterSite',
                  id: 'twitter-site',
                  label: 'Twitter @站点',
                  maxLength: 80,
                  hint: '可选，用于 twitter:site。',
                  trimOptional: true,
                },
                value,
                patch,
                vm.pending,
              )}
            </div>
          </LayerCard>
          <LayerCard className="studio-stack">
            <strong>全站页面覆盖</strong>
            <p className="admin-muted">作用于首页等未单独配置的公开页。</p>
            <SeoOverrideFields
              idPrefix="site-overrides"
              disabled={vm.pending}
              value={value.overrides ?? {}}
              onChange={(overrides) => patch({ overrides })}
            />
          </LayerCard>
          <SocialPreview
            {...homepageSocialPreview(
              value,
              vm.saved,
              getEnvironment() === 'production' ? 'https://his.fm' : window.location.origin,
            )}
            notice="首页预览跟随当前 SEO 设置；未保存的文字不影响公开页面，新图片保存后才加载。"
          />
          {vm.saved && (
            <p className="admin-muted" role="status">
              {vm.dirty ? '有未保存改动' : `已保存 · v${vm.saved.version}`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
