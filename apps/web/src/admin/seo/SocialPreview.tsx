import { Button, DescriptionList, Field, Input, LayerCard, Switch } from '@nocoo/basalt';
import { Textarea } from '@nocoo/basalt/components/textarea';
import { useEffect, useId, useState } from 'react';
import type { Episode } from '../../shared/episode';
import type { ResolvedPageSeo, SeoOverride, SiteSeo } from '../../shared/seo';
import { getEnvironment } from '../environment';
import { useCategories } from '../hooks';
import { episodeSocialPreview, errorMessage, type SocialPlatform, socialPlatforms } from '../model';
import { Choice, Failure } from '../production/controls';
import { siteSeoService } from '../service';
import './social-preview.css';

export function SeoOverrideFields({
  value,
  disabled,
  onChange,
  idPrefix = 'seo',
}: {
  value: SeoOverride;
  disabled?: boolean;
  onChange: (next: SeoOverride) => void;
  idPrefix?: string;
}) {
  const set = <K extends keyof SeoOverride>(key: K, raw: string) =>
    onChange({ ...value, [key]: raw.trim() || undefined });
  return (
    <div className="admin-fields">
      <Field
        label="SEO 标题"
        htmlFor={`${idPrefix}-title`}
        hint="写清具体主题，避免只用栏目名或日期；留空则使用页面默认标题。"
      >
        <Input
          id={`${idPrefix}-title`}
          value={value.title ?? ''}
          maxLength={120}
          disabled={disabled}
          placeholder="自定义搜索结果与分享标题"
          onChange={(e) => set('title', e.target.value)}
        />
      </Field>
      <Field label="SEO 描述" htmlFor={`${idPrefix}-description`} hint="留空则使用摘要或站点默认描述。">
        <Textarea
          id={`${idPrefix}-description`}
          value={value.description ?? ''}
          rows={3}
          maxLength={320}
          disabled={disabled}
          placeholder="一句话说明这一页适合谁、会看到什么"
          onChange={(e) => set('description', e.target.value)}
        />
      </Field>
      <Field
        label="分享图地址"
        htmlFor={`${idPrefix}-og-image`}
        hint="HTTPS 或站内 /brand/、/images/、/media/ 路径；节目留空使用专属 share.jpg，其他页面使用站点分享图。"
      >
        <Input
          id={`${idPrefix}-og-image`}
          value={value.ogImageUrl ?? ''}
          maxLength={2048}
          disabled={disabled}
          placeholder="https://… 或 /images/episode-01.webp"
          onChange={(e) => set('ogImageUrl', e.target.value)}
        />
      </Field>
      <Field label="不编入索引" htmlFor={`${idPrefix}-noindex`} hint="开启后公开页会输出 noindex。">
        <Switch
          id={`${idPrefix}-noindex`}
          checked={Boolean(value.noindex)}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ ...value, noindex: checked || undefined })}
        />
      </Field>
    </div>
  );
}

export function SocialPreview({
  seo,
  siteName,
  imageAvailable,
  notice,
  unsavedRecord = false,
}: {
  seo: ResolvedPageSeo;
  siteName: string;
  imageAvailable: boolean;
  notice: string;
  unsavedRecord?: boolean;
}) {
  const [platform, setPlatform] = useState<SocialPlatform>('x');
  const [failedImage, setFailedImage] = useState('');
  const labelId = useId();
  const platformLabel = socialPlatforms.find((item) => item.id === platform)?.label;
  const showImage = imageAvailable && failedImage !== seo.ogImageUrl;
  const host = new URL(seo.canonical).host;
  const metadata = [
    ['og:title / twitter:title', seo.title],
    ['og:description / twitter:description', seo.description],
    ['og:url / canonical', seo.canonical],
    ['og:image / twitter:image', unsavedRecord ? '保存节目后生成分享图地址' : seo.ogImageUrl],
    ['站点名称（站点设置）', siteName],
    ['twitter:card', 'summary_large_image'],
    ['robots', seo.noindex ? 'noindex, follow' : 'index, follow'],
  ] as const;
  return (
    <LayerCard padding="none" className="social-preview">
      <LayerCard.Header className="social-preview-heading">
        <strong id={labelId}>社交分享预览</strong>
        <Choice
          label="社交预览平台"
          className="social-preview-selector"
          value={platform}
          options={socialPlatforms.map((item) => ({ value: item.id, label: item.label }))}
          onChange={(value) => setPlatform(value as SocialPlatform)}
        />
      </LayerCard.Header>
      <LayerCard.Body className="studio-stack">
        <p className="admin-muted">{notice}</p>
        <div className="social-preview-stage">
          <article
            className={`social-card social-card-${platform}`}
            aria-label={`${platformLabel} 分享卡片近似预览`}
          >
            <div className="social-card-image">
              {showImage ? (
                <img
                  src={seo.ogImageUrl}
                  alt="分享图片"
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedImage(seo.ogImageUrl)}
                />
              ) : (
                <span>{imageAvailable ? '图片暂时无法加载' : '图片待公开或保存后可用'}</span>
              )}
            </div>
            <div className="social-card-copy">
              <span className="social-card-site">{platform === 'x' ? host : siteName}</span>
              <strong className="social-card-title">{seo.title}</strong>
              <p className="social-card-description">{seo.description}</p>
              <span className="social-card-domain">{host}</span>
            </div>
          </article>
        </div>
        {imageAvailable && failedImage === seo.ogImageUrl && (
          <Button type="button" variant="outline" onClick={() => setFailedImage('')}>
            重新加载分享图片
          </Button>
        )}
        <p className="admin-muted">
          近似模拟，非平台实时抓取；实际裁切、摘要和缓存由平台决定。微信还可能需要 JS-SDK 配置。
        </p>
        <details className="social-preview-metadata">
          <summary>查看实际解析的 SEO 元数据</summary>
          <DescriptionList columns={1} aria-labelledby={labelId}>
            {metadata.map(([term, val]) => (
              <DescriptionList.Item key={term} term={term}>
                {val}
              </DescriptionList.Item>
            ))}
          </DescriptionList>
        </details>
      </LayerCard.Body>
    </LayerCard>
  );
}

export function EpisodeSocialPreview({
  episode,
  saved,
  notice = '文字跟随当前编辑；未保存内容不会改变公开页面。图片仅显示已公开且未改动的分享图。',
}: {
  episode: Episode;
  saved?: Episode;
  notice?: string;
}) {
  const [site, setSite] = useState<SiteSeo | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { categories, error: categoryError, loading, load } = useCategories();
  const categoryName = categories.find((item) => item.id === episode.category)?.name;
  const origin = getEnvironment() === 'production' ? 'https://his.fm' : window.location.origin;
  const [preview, setPreview] = useState<{
    episode: Episode;
    saved?: Episode;
    site: SiteSeo;
    categoryName: string;
    value: Awaited<ReturnType<typeof episodeSocialPreview>>;
  } | null>(null);
  useEffect(() => {
    let active = true;
    if (site && categoryName) {
      void episodeSocialPreview(site, origin, episode, categoryName, saved).then(
        (value) => active && setPreview({ episode, saved, site, categoryName, value }),
        (cause: unknown) => active && setError(errorMessage(cause)),
      );
    }
    return () => {
      active = false;
    };
  }, [site, origin, episode, categoryName, saved]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry key restarts the aborted read.
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void siteSeoService.read(controller.signal).then(
      ({ seo }) => !controller.signal.aborted && setSite(seo),
      (cause: unknown) => !controller.signal.aborted && setError(errorMessage(cause)),
    );
    return () => controller.abort();
  }, [attempt]);
  if (error) return <Failure error={error} retry={() => setAttempt((n) => n + 1)} />;
  if (categoryError) return <Failure error={categoryError} retry={() => void load()} />;
  if (!site || loading || (!preview && categoryName))
    return (
      <LayerCard padding="none">
        <LayerCard.Loading label="正在读取分享预览元数据" />
      </LayerCard>
    );
  if (!categoryName || !preview)
    return <Failure error="请先选择有效栏目，再重新加载分享预览" retry={() => void load()} />;
  return (
    <SocialPreview
      {...preview.value}
      imageAvailable={
        preview.episode === episode &&
        preview.saved === saved &&
        preview.site === site &&
        preview.categoryName === categoryName &&
        preview.value.imageAvailable
      }
      unsavedRecord={!episode.id && !episode.seo.ogImageUrl}
      notice={notice}
    />
  );
}
