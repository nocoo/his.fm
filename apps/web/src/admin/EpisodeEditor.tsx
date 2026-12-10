import { Button, Field, Input, LayerCard, Switch, toast } from '@nocoo/basalt';
import { PageHeader } from '@nocoo/basalt/components/page-header';
import { Textarea } from '@nocoo/basalt/components/textarea';
import { ArrowUpRight, Save, Trash2 } from '@nocoo/basalt/icons';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { FramedCover } from '../components/FramedCover';
import { type Episode, type EpisodeTopic, episodePublicPath, type Mention } from '../shared/episode';
import type { SeoOverride } from '../shared/seo';
import { CategorySelect } from './categories/CategorySelect';
import { useCategories, useUnsavedChanges } from './hooks';
import {
  MentionsEditor,
  ProseFields,
  parseMentionsInput,
  parseTopicsInput,
  TopicsEditor,
} from './ListEditors';
import { MarkdownEditor } from './markdown/MarkdownEditor';
import {
  canDeleteStandaloneEpisode,
  emptyEpisode,
  errorMessage,
  readEpisodeForm,
  toLocalDateTime,
} from './model';
import { CoverDownload } from './production/CoverDownload';
import { BackTitle, Choice, Confirm, Failure } from './production/controls';
import { EpisodeSocialPreview, SeoOverrideFields } from './seo/SocialPreview';
import { adminService } from './service';

const copyOf = (source: Episode | typeof emptyEpisode) => ({
  title: source.title,
  episodeNumber: source.episodeNumber,
  category: source.category,
  summary: source.summary,
  slug: source.slug,
});

export function EpisodeEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [loading, setLoading] = useState(Boolean(id));
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [coverPreview, setCoverPreview] = useState(emptyEpisode.coverUrl);
  const [coverCopy, setCoverCopy] = useState(() => copyOf(emptyEpisode));
  const { categories } = useCategories();
  const [mentions, setMentions] = useState<Mention[]>(emptyEpisode.mentions);
  const [topics, setTopics] = useState<EpisodeTopic[]>(emptyEpisode.topics);
  const [seo, setSeo] = useState<SeoOverride>(emptyEpisode.seo);
  useUnsavedChanges(dirty);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry key intentionally restarts the request.
  useEffect(() => {
    setError('');
    setErrors({});
    setEpisode(null);
    setDirty(false);
    setLoading(Boolean(id));
    if (!id) return;
    const controller = new AbortController();
    adminService
      .get(id, controller.signal)
      .then(({ episode: result }) => {
        setEpisode(result);
        setMentions(result.mentions);
        setTopics(result.topics);
        setSeo(result.seo);
      })
      .catch((cause: unknown) => !controller.signal.aborted && setError(errorMessage(cause)))
      .finally(() => !controller.signal.aborted && setLoading(false));
    return () => controller.abort();
  }, [id, attempt]);

  useEffect(() => {
    setCoverPreview(episode?.coverUrl ?? emptyEpisode.coverUrl);
    setCoverCopy(copyOf(episode ?? emptyEpisode));
  }, [episode]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || episode?.sourceProductionId || (id && !episode)) return;
    const result = readEpisodeForm(new FormData(event.currentTarget));
    setErrors(result.errors ?? {});
    setError('');
    if (!result.data) return;
    const parsedTopics = parseTopicsInput(topics);
    if (!parsedTopics.success) return setErrors({ topics: '请检查「本期听点」的标题、说明和来源链接' });
    const parsedMentions = parseMentionsInput(mentions);
    if (!parsedMentions.success) return setErrors({ mentions: '请检查「本期提到」的名称、说明和链接格式' });
    setPending(true);
    try {
      const payload = { ...result.data, mentions: parsedMentions.data, topics: parsedTopics.data, seo };
      const { episode: saved } =
        id && episode
          ? await adminService.update(id, payload, episode.version)
          : await adminService.create(payload);
      setEpisode(saved);
      setDirty(false);
      toast.success(saved.status === 'published' ? '节目已发布，网站内容已更新' : '草稿已保存');
      if (!id) navigate(`/admin/episodes/${saved.id}`, { replace: true });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  }

  const value = episode ?? emptyEpisode;
  if (episode?.sourceProductionId) {
    return (
      <div className="admin-page">
        <PageHeader
          title={<BackTitle to="/admin" backLabel="返回节目库" title={episode.title} />}
          description="这是制作流程同步的已发布快照。请回到制作记录管理内容与发布。"
          actions={
            <Button asChild>
              <Link to={`/admin/productions/${episode.sourceProductionId}`}>打开制作记录</Link>
            </Button>
          }
        />
        <LayerCard className="studio-stack">
          <strong>已发布节目 · 第 {episode.episodeNumber} 期</strong>
          <p className="studio-prose">{episode.summary}</p>
          <Link
            className="studio-link"
            to={episodePublicPath(episode.category, episode.slug)}
            target="_blank"
          >
            查看节目页面 ↗
          </Link>
        </LayerCard>
        <EpisodeSocialPreview
          episode={episode}
          saved={episode}
          notice="预览当前节目发布快照。内容修改请前往制作记录；草稿或未来发布时间的快照不加载公开分享图。"
        />
      </div>
    );
  }

  return (
    <div className="admin-page">
      <PageHeader
        title={<BackTitle to="/admin" backLabel="返回节目库" title={id ? value.title : '直接录入成品'} />}
        actions={
          <>
            {episode && canDeleteStandaloneEpisode(episode) && (
              <Button variant="ghost" disabled={pending || dirty} onClick={() => setDeleteOpen(true)}>
                <Trash2 size={16} /> 删除节目
              </Button>
            )}
            {episode?.status === 'published' && (
              <Button variant="outline" asChild>
                <Link to={episodePublicPath(episode.category, episode.slug)} target="_blank">
                  查看页面 <ArrowUpRight size={16} />
                </Link>
              </Button>
            )}
            <Button
              form="episode-form"
              type="submit"
              loading={pending}
              disabled={loading || Boolean(id && !episode)}
            >
              <Save size={16} /> 保存节目
            </Button>
          </>
        }
      />
      {loading ? (
        <LayerCard>
          <LayerCard.Loading label="正在读取节目" />
        </LayerCard>
      ) : id && !episode ? (
        <LayerCard>
          <LayerCard.Empty
            title="节目暂时无法读取"
            description={error}
            action={<Button onClick={() => setAttempt(attempt + 1)}>重新加载</Button>}
          />
        </LayerCard>
      ) : (
        <form
          id="episode-form"
          key={episode?.updatedAt ?? 'new'}
          onSubmit={save}
          onChange={(event) => {
            setDirty(true);
            const data = new FormData(event.currentTarget);
            setCoverCopy({
              title: String(data.get('title') ?? ''),
              episodeNumber: Number(data.get('episodeNumber')),
              category: String(data.get('category') ?? coverCopy.category),
              summary: String(data.get('summary') ?? ''),
              slug: String(data.get('slug') ?? ''),
            });
          }}
          className="admin-editor-form"
        >
          {(error || Object.keys(errors).length > 0) && (
            <Failure error={error || '请检查下方标记的字段，再试一次。'} />
          )}
          <fieldset disabled={pending} className="admin-editor-grid">
            <div className="admin-editor-main">
              <LayerCard padding="none">
                <LayerCard.Header>
                  <strong>节目内容</strong>
                </LayerCard.Header>
                <LayerCard.Body className="admin-fields">
                  <Field label="节目标题" htmlFor="title" required error={errors.title}>
                    <Input
                      id="title"
                      name="title"
                      defaultValue={value.title}
                      placeholder="一个具体、让人想听下去的问题"
                      maxLength={160}
                      required
                    />
                  </Field>
                  <Field
                    label="摘要"
                    htmlFor="summary"
                    required
                    error={errors.summary}
                    hint="用于列表与分享，告诉听众这一期会聊到什么。"
                  >
                    <Textarea
                      id="summary"
                      name="summary"
                      defaultValue={value.summary}
                      rows={4}
                      maxLength={2000}
                      required
                      placeholder="这一期，我们从……聊起。"
                    />
                  </Field>
                  <Field
                    label="逐字稿"
                    htmlFor="transcript"
                    error={errors.transcript}
                    hint="保留自然的停顿与表达，让内容可以被阅读、校对和继续打磨。"
                  >
                    <MarkdownEditor
                      id="transcript"
                      name="transcript"
                      label="逐字稿"
                      disabled={pending}
                      defaultValue={value.transcript}
                      maxLength={100000}
                      placeholder="写下这一期的完整讲述……"
                      onChange={() => setDirty(true)}
                    />
                  </Field>
                  <ProseFields
                    defaultValues={value}
                    errors={errors}
                    disabled={pending}
                    onDirty={() => setDirty(true)}
                  />
                </LayerCard.Body>
              </LayerCard>
              <TopicsEditor
                value={topics}
                disabled={pending}
                onChange={(next) => {
                  setTopics(next);
                  setDirty(true);
                }}
              />
              <MentionsEditor
                value={mentions}
                disabled={pending}
                onChange={(next) => {
                  setMentions(next);
                  setDirty(true);
                }}
              />
              <LayerCard padding="none">
                <LayerCard.Header>
                  <strong>节目 SEO</strong>
                </LayerCard.Header>
                <LayerCard.Body>
                  <SeoOverrideFields
                    idPrefix="episode-seo"
                    disabled={pending}
                    value={seo}
                    onChange={(next) => {
                      setSeo(next);
                      setDirty(true);
                    }}
                  />
                </LayerCard.Body>
              </LayerCard>
              {errors.topics && <Failure error={errors.topics} />}
              {errors.mentions && <Failure error={errors.mentions} />}
              <LayerCard padding="none">
                <LayerCard.Header>
                  <strong>封面与声音</strong>
                </LayerCard.Header>
                <LayerCard.Body className="admin-fields">
                  <Field
                    label="封面地址"
                    htmlFor="coverUrl"
                    required
                    error={errors.coverUrl}
                    hint="使用 HTTPS 地址，或 /images/、/media/ 开头的站内路径。"
                  >
                    <Input
                      id="coverUrl"
                      name="coverUrl"
                      defaultValue={value.coverUrl}
                      required
                      onChange={(e) => setCoverPreview(e.target.value)}
                    />
                  </Field>
                  {coverPreview.trim() && (
                    <FramedCover
                      className="studio-cover"
                      src={coverPreview.trim()}
                      title={coverCopy.title}
                      episodeNumber={coverCopy.episodeNumber}
                      categoryName={categories.find((c) => c.id === coverCopy.category)?.name ?? ''}
                      alt={`${coverCopy.title || '节目'}的封面预览`}
                    />
                  )}
                  {episode && (
                    <CoverDownload
                      resource="episodes"
                      id={episode.id}
                      version={episode.version}
                      episodeNumber={episode.episodeNumber}
                      disabled={dirty || pending}
                    />
                  )}
                  <Field
                    label="音频地址"
                    htmlFor="audioUrl"
                    error={errors.audioUrl}
                    hint="留空时，详情页展示文稿；添加完整音频后才会出现播放器。"
                  >
                    <Input
                      id="audioUrl"
                      name="audioUrl"
                      defaultValue={value.audioUrl ?? ''}
                      placeholder="https://…"
                    />
                  </Field>
                </LayerCard.Body>
              </LayerCard>
            </div>
            <div className="admin-editor-aside">
              <LayerCard padding="none">
                <LayerCard.Header>
                  <strong>发布设置</strong>
                </LayerCard.Header>
                <LayerCard.Body className="admin-fields">
                  <Field label="发布状态" htmlFor="status" required error={errors.status}>
                    <Choice
                      id="status"
                      name="status"
                      label="发布状态"
                      defaultValue={value.status}
                      onChange={() => setDirty(true)}
                      options={[
                        { value: 'draft', label: '草稿 · 仅工作室可见' },
                        { value: 'published', label: '发布 · 所有人可见' },
                      ]}
                    />
                  </Field>
                  <Field
                    label="发布时间"
                    htmlFor="publishedAt"
                    error={errors.publishedAt}
                    hint="按本机时区填写，公开发布时必填。此处不提供定时发布。"
                  >
                    <Input
                      id="publishedAt"
                      name="publishedAt"
                      type="datetime-local"
                      defaultValue={toLocalDateTime(value.publishedAt)}
                    />
                  </Field>
                  <Field label="首页精选" htmlFor="featured" hint="开启后，此节目参与首页精选展示。">
                    <Switch
                      id="featured"
                      name="featured"
                      defaultChecked={value.featured}
                      onCheckedChange={() => setDirty(true)}
                    />
                  </Field>
                </LayerCard.Body>
              </LayerCard>
              <LayerCard padding="none">
                <LayerCard.Header>
                  <strong>节目资料</strong>
                </LayerCard.Header>
                <LayerCard.Body className="admin-fields">
                  <div className="admin-field-pair">
                    <Field label="期数" htmlFor="episodeNumber" required error={errors.episodeNumber}>
                      <Input
                        id="episodeNumber"
                        name="episodeNumber"
                        type="number"
                        min={1}
                        max={99999}
                        step={1}
                        defaultValue={value.episodeNumber}
                        required
                      />
                    </Field>
                    <Field
                      label="时长 / 分钟"
                      htmlFor="durationMinutes"
                      required
                      error={errors.durationSeconds}
                    >
                      <Input
                        id="durationMinutes"
                        name="durationMinutes"
                        type="number"
                        min={0}
                        max={720}
                        step="any"
                        defaultValue={value.durationSeconds / 60}
                        required
                      />
                    </Field>
                  </div>
                  <Field
                    label="链接名称"
                    htmlFor="slug"
                    required
                    error={errors.slug}
                    hint="小写英文字母、数字与连字符。"
                  >
                    <Input
                      id="slug"
                      name="slug"
                      defaultValue={value.slug}
                      placeholder="a-little-room-to-breathe"
                      required
                      pattern="[a-z0-9]+(-[a-z0-9]+)*"
                      maxLength={120}
                    />
                  </Field>
                  <Field label="栏目" htmlFor="category" required error={errors.category}>
                    <CategorySelect
                      id="category"
                      defaultValue={value.category}
                      disabled={pending}
                      onChange={(category) => {
                        setDirty(true);
                        setCoverCopy((copy) => ({ ...copy, category }));
                      }}
                    />
                  </Field>
                  <Field label="标签" htmlFor="tags" error={errors.tags} hint="使用逗号分隔，最多 10 个。">
                    <Input
                      id="tags"
                      name="tags"
                      defaultValue={value.tags.join('，')}
                      placeholder="AI，工作日常，留白"
                    />
                  </Field>
                </LayerCard.Body>
              </LayerCard>
              <p className="admin-footnote">
                {dirty
                  ? '有尚未保存的改动。'
                  : episode
                    ? '所有改动已保存。'
                    : '准备好后，点击右上角保存节目。'}
              </p>
            </div>
          </fieldset>
        </form>
      )}
      {!loading && !(id && !episode) && (
        <EpisodeSocialPreview
          episode={{
            ...value,
            ...coverCopy,
            coverUrl: coverPreview,
            seo,
            id: episode?.id ?? '',
            version: episode?.version ?? 0,
            createdAt: episode?.createdAt ?? '',
            updatedAt: episode?.updatedAt ?? '',
          }}
          saved={episode ?? undefined}
        />
      )}
      {deleteOpen && episode && (
        <Confirm
          title="确认删除节目"
          description={`「${episode.title}」将被永久删除，关联媒体原件不会删除。此操作无法撤销。`}
          onClose={() => setDeleteOpen(false)}
          onConfirm={async () => {
            await adminService.remove(episode.id, episode.version);
            toast.success('节目已删除');
            navigate('/admin');
            return true;
          }}
        />
      )}
    </div>
  );
}
