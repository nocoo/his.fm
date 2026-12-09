import { Button, Field, Input, LayerCard } from '@nocoo/basalt';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@nocoo/basalt/components/tabs';
import { useEffect, useState } from 'react';
import { FramedCover } from '../../components/FramedCover';
import type { Episode } from '../../shared/episode';
import {
  type Production,
  type Publication,
  publicationSchema,
  resolveEpisodePublishedAt,
} from '../../shared/production';
import { formatWechat, formatXiaoyuzhou } from '../../shared/publication-format';
import { useDraft } from '../draft/useDraft';
import { toLocalDateTime } from '../model';
import { EpisodeSocialPreview } from '../seo/EpisodeSocialPreview';
import { productionPreviewEpisode } from '../seo/social-preview.model';
import { CoverDownload } from './CoverDownload';
import { Choice, Confirm, CopyButton } from './controls';
import { dateLabel } from './model';
import { productionService } from './service';

type PublicationDraft = Pick<Publication, 'platform' | 'publishedAt'> & { url?: string };

export function PublicationPanel({
  production,
  linkedSnapshot,
  categoryName,
  pending,
  mutate,
  onDirty,
}: {
  production: Production;
  linkedSnapshot: Episode | null;
  categoryName: string;
  pending: boolean;
  mutate: (operation: () => Promise<{ production: Production }>, message: string) => Promise<boolean>;
  onDirty: (dirty: boolean) => void;
}) {
  const [saved, setSaved] = useState({
    platform: 'site' as Publication['platform'],
    url: '',
    publishedAt: toLocalDateTime(
      resolveEpisodePublishedAt(production.publications) ?? new Date().toISOString(),
    ),
  });
  const draft = useDraft(saved);
  const { platform, url, publishedAt } = draft.value;
  useEffect(() => {
    onDirty(draft.dirty);
  }, [onDirty, draft.dirty]);
  const [confirm, setConfirm] = useState<PublicationDraft | null>(null);
  const platformLabel = (value: Publication['platform']) =>
    value === 'wechat' ? '微信公众号' : value === 'xiaoyuzhou' ? '小宇宙' : 'his.fm 本站';
  const [error, setError] = useState('');
  const wechat = formatWechat(production);
  const xiaoyuzhou = formatXiaoyuzhou(production);
  return (
    <LayerCard padding="none">
      <LayerCard.Header>
        <strong>发布到你的平台</strong>
      </LayerCard.Header>
      <LayerCard.Body className="studio-stack studio-padding">
        <p className="admin-muted">
          仅发布到 his.fm 时，选择「his.fm
          本站」并确认发布时间即可。若也在微信或小宇宙上线，复制内容完成手动发布后，回来记录真实链接和时间。确认发布会同步更新公开节目页。
        </p>
        {production.assets.cover && (
          <div className="studio-stack">
            <FramedCover
              className="studio-cover"
              src={production.assets.cover.url}
              title={production.title}
              episodeNumber={production.episodeNumber}
              categoryName={categoryName}
              alt={`${production.title}的节目封面`}
            />
            <CoverDownload
              resource="productions"
              id={production.id}
              version={production.version}
              episodeNumber={production.episodeNumber}
              disabled={pending}
            />
          </div>
        )}
        <EpisodeSocialPreview
          episode={linkedSnapshot ?? productionPreviewEpisode(production)}
          saved={linkedSnapshot ?? undefined}
          notice={
            linkedSnapshot
              ? '预览当前节目发布快照，不是制作中的修订。草稿或未来发布时间的快照不加载公开分享图；确认发布后才同步新的内容。'
              : '制作草稿推演：使用当前已保存的制作内容；尚未有节目发布快照，不请求公开分享图。'
          }
        />
        <Tabs defaultValue="wechat">
          <TabsList aria-label="发布平台预览">
            <TabsTrigger value="wechat">微信公众号</TabsTrigger>
            <TabsTrigger value="xiaoyuzhou">小宇宙</TabsTrigger>
          </TabsList>
          <TabsContent value="wechat">
            <div className="studio-stack">
              <div className="studio-row">
                <div className="studio-actions">
                  <CopyButton label="复制微信公众号格式" read={() => wechat} />
                  <CopyButton label="复制 Markdown" read={() => production.transcript} />
                </div>
                <Button variant="ghost" asChild>
                  <a href="https://mp.weixin.qq.com/" target="_blank" rel="noopener noreferrer">
                    打开公众号后台 ↗
                  </a>
                </Button>
              </div>
              <details>
                <summary>展开公众号正文预览</summary>
                <div
                  className="studio-wechat-preview"
                  // biome-ignore lint/security/noDangerouslySetInnerHtml: formatWechat strips raw HTML and escapes all dynamic content and URLs.
                  dangerouslySetInnerHTML={{ __html: wechat.html }}
                />
              </details>
            </div>
          </TabsContent>
          <TabsContent value="xiaoyuzhou">
            <div className="studio-stack">
              <div className="studio-row">
                <CopyButton label="复制小宇宙纯文本" read={() => xiaoyuzhou} />
                <Button variant="ghost" asChild>
                  <a href="https://podcaster.xiaoyuzhoufm.com/" target="_blank" rel="noopener noreferrer">
                    打开小宇宙后台 ↗
                  </a>
                </Button>
              </div>
              <div className="studio-prose">{xiaoyuzhou}</div>
            </div>
          </TabsContent>
        </Tabs>
        <form
          className="studio-stack"
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const date = new Date(String(form.get('publishedAt')));
            const payload =
              platform === 'site'
                ? {
                    version: production.version,
                    platform,
                    publishedAt: Number.isFinite(date.getTime()) ? date.toISOString() : '',
                  }
                : {
                    version: production.version,
                    platform,
                    url: String(form.get('url')),
                    publishedAt: Number.isFinite(date.getTime()) ? date.toISOString() : '',
                  };
            const parsed = publicationSchema.safeParse(payload);
            if (!parsed.success) {
              setError(
                platform === 'site' ? '请填写有效的发布时间。' : '请填写有效的 HTTPS 发布链接和发布时间。',
              );
              return;
            }
            setError('');
            setConfirm(parsed.data);
          }}
        >
          <fieldset
            disabled={pending || !production.approvals.final}
            className="studio-fieldset studio-stack"
          >
            <div className="studio-grid">
              <Field label="发布平台">
                <Choice
                  label="记录发布平台"
                  value={platform}
                  onChange={(next) => draft.change('platform', next as Publication['platform'])}
                  options={[
                    { value: 'site', label: 'his.fm 本站' },
                    { value: 'wechat', label: '微信公众号' },
                    { value: 'xiaoyuzhou', label: '小宇宙' },
                  ]}
                />
              </Field>
              <Field label="实际发布时间" htmlFor="publication-time" required>
                <Input
                  id="publication-time"
                  name="publishedAt"
                  type="datetime-local"
                  required
                  value={publishedAt}
                  onChange={(event) => draft.change('publishedAt', event.target.value)}
                />
              </Field>
            </div>
            {platform !== 'site' && (
              <Field label="已发布的节目链接" htmlFor="publication-url" required>
                <Input
                  id="publication-url"
                  name="url"
                  value={url}
                  onChange={(event) => draft.change('url', event.target.value)}
                  type="url"
                  required
                  maxLength={2048}
                  placeholder="https://"
                />
              </Field>
            )}
            {error && (
              <p className="admin-error" role="alert">
                {error}
              </p>
            )}
            <div className="studio-actions">
              <Button type="submit">记录已发布</Button>
            </div>
          </fieldset>
        </form>
        {production.publications.length > 0 && (
          <div className="studio-stack">
            <strong>发布记录</strong>
            {production.publications.map((publication) => (
              <LayerCard.Well
                key={`${publication.platform}-${publication.version}`}
                className="studio-padding"
              >
                <a
                  className="studio-link"
                  href={publication.platform === 'site' ? `/episodes/${production.slug}` : publication.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {platformLabel(publication.platform)}
                  {publication.platform === 'site' ? '' : ' ↗'}
                </a>
                <p className="admin-muted">{dateLabel(publication.publishedAt)} · 已记录</p>
              </LayerCard.Well>
            ))}
          </div>
        )}
        {confirm && (
          <Confirm
            title="确认记录此次发布"
            description={
              confirm.platform === 'site'
                ? '确认将本次已批准的节目发布到 his.fm 公开节目页，发布时间准确。'
                : `确认内容已在${platformLabel(confirm.platform)}发布，链接与时间准确。his.fm 将同步展示本次已批准的节目。`
            }
            onClose={() => setConfirm(null)}
            onConfirm={async () => {
              const success = await mutate(
                () => productionService.publish(production.id, production.version, confirm),
                '已记录发布，节目页已同步',
              );
              if (success)
                setSaved({
                  platform: confirm.platform,
                  url: confirm.url ?? '',
                  publishedAt: toLocalDateTime(confirm.publishedAt),
                });
              return success;
            }}
          />
        )}
      </LayerCard.Body>
    </LayerCard>
  );
}
