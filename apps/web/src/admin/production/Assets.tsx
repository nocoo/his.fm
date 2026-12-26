import {
  Button,
  Field,
  LayerCard,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@nocoo/basalt';
import { FileDropzone } from '@nocoo/basalt/components/file-dropzone';
import { Textarea } from '@nocoo/basalt/components/textarea';
import { CircleHelp, ExternalLink, Link2Off, Replace } from '@nocoo/basalt/icons';
import { type ReactNode, useEffect, useState } from 'react';
import { AudioPlayer } from '../../components/AudioPlayer';
import { FramedCover } from '../../components/FramedCover';
import {
  type Production,
  productionAudioMaxBytes,
  productionAudioMaxDurationSeconds,
  productionAudioMp3MaxBytes,
} from '../../shared/production';
import { ReadingText } from '../../shared/ReadingText';
import { useDraft } from '../hooks';
import { ProseFields, TopicsEditor } from '../ListEditors';
import { productionService } from '../service';
import { CoverDownload } from './CoverDownload';
import { Confirm, DraftConflicts } from './controls';

type AssetKind = 'cover' | 'audio';

const SLOTS: Record<
  AssetKind,
  {
    title: string;
    noun: string;
    rules: string;
    accept: string;
    maxSize: number;
    browseLabel: string;
    rejectMessage: string;
    errorMessage: string;
    uploadedMessage: string;
    upload: (production: Production, file: File) => Promise<{ production: Production }>;
  }
> = {
  cover: {
    title: '节目封面',
    noun: '封面',
    rules: 'JPEG、PNG 或 WebP，最大 8 MB。只上传无文字、标志、边框的干净原图；品牌框架仅在下载成品时叠加。',
    accept: 'image/jpeg,image/png,image/webp',
    maxSize: 8 * 1024 * 1024,
    browseLabel: '选择封面',
    rejectMessage: '请选择 8 MB 以内的 JPEG、PNG 或 WebP 图片。',
    errorMessage: '封面格式或大小不符合要求。',
    uploadedMessage: '封面已上传',
    upload: (p, f) => productionService.cover(p.id, p.version, f),
  },
  audio: {
    title: '完整音频',
    noun: '音频',
    rules: `WAV：24 kHz / 单声道 / 16-bit PCM，最大 ${productionAudioMaxBytes.toLocaleString('en-US')} 字节。MP3：audio/mpeg，推荐 96–128 kbps 单声道，最大 ${productionAudioMp3MaxBytes.toLocaleString('en-US')} 字节。最长 ${productionAudioMaxDurationSeconds} 秒；服务器检查格式并读取真实时长。`,
    accept: 'audio/wav,.wav,audio/mpeg,.mp3',
    maxSize: Math.max(productionAudioMaxBytes, productionAudioMp3MaxBytes),
    browseLabel: '选择 WAV 或 MP3 音频',
    rejectMessage: '请选择符合大小与格式要求的 WAV 或 MP3 文件。',
    errorMessage: '音频格式或大小不符合要求。',
    uploadedMessage: '音频已上传',
    upload: (p, f) => productionService.audio(p.id, p.version, f),
  },
};

function InfoPopover({
  label,
  className,
  children,
}: {
  label: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="studio-info-trigger" aria-label={label}>
          <CircleHelp size={14} />
        </Button>
      </PopoverTrigger>
      <PopoverContent className={className} align="start">
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function Assets({
  production,
  categoryName,
  pending,
  onDirty,
  onSave,
  mutate,
}: {
  production: Production;
  categoryName: string;
  pending: boolean;
  onDirty: (dirty: boolean) => void;
  onSave: (fields: {
    summary: string;
    lead: string;
    researchNote: string;
    credits: string;
    body: string;
    topics: Production['topics'];
  }) => Promise<void>;
  mutate: (operation: () => Promise<{ production: Production }>, message: string) => Promise<boolean>;
}) {
  const [files, setFiles] = useState<Record<AssetKind, File | null>>({ cover: null, audio: null });
  const [error, setError] = useState('');
  const [detach, setDetach] = useState<AssetKind | null>(null);
  const [replaceOpen, setReplaceOpen] = useState<Record<AssetKind, boolean>>({
    cover: !production.assets.cover,
    audio: !production.assets.audio,
  });
  const draft = useDraft({
    summary: production.summary,
    lead: production.lead,
    researchNote: production.researchNote,
    credits: production.credits,
    body: production.body,
    topics: production.topics,
  });
  useEffect(() => {
    onDirty(draft.dirty || Boolean(files.cover || files.audio));
  }, [draft.dirty, files.cover, files.audio, onDirty]);
  useEffect(() => {
    setReplaceOpen((cur) => {
      const cover = cur.cover || !production.assets.cover;
      const audio = cur.audio || !production.assets.audio;
      return cover === cur.cover && audio === cur.audio ? cur : { cover, audio };
    });
  }, [production.assets.cover, production.assets.audio]);
  const blocked = pending || draft.dirty || draft.conflicts.length > 0;
  const toolsDisabled = blocked || Boolean(files.cover || files.audio);
  return (
    <div className="studio-stack">
      <p className="admin-muted">
        外部工具制作成品，在此上传干净原图与完整音频。上传不会覆盖原文件，解除关联也不会删除存储中的原件。
      </p>
      <div className="studio-grid studio-assets-grid">
        {(['cover', 'audio'] as const).map((kind) => {
          const slot = SLOTS[kind];
          const asset = production.assets[kind];
          const file = files[kind];
          const actions = [
            {
              label: `替换节目${slot.noun}`,
              tip: `替换${slot.noun}`,
              icon: Replace,
              onClick: () => setReplaceOpen((cur) => ({ ...cur, [kind]: !cur[kind] })),
            },
            {
              label: `解除${slot.noun}关联`,
              tip: '解除关联',
              icon: Link2Off,
              onClick: () => setDetach(kind),
            },
          ];
          return (
            <LayerCard className="studio-asset-card" key={kind}>
              <div className="studio-asset-card-head">
                <strong>{slot.title}</strong>
                {asset && (
                  <InfoPopover label="原件信息" className="studio-asset-meta">
                    <p>
                      逐字稿 v{asset.scriptVersion}
                      {asset.scriptVersion !== production.scriptVersion ? ' · 与当前稿不一致' : ''}
                    </p>
                    <p>
                      {(asset.size / 1024 / 1024).toFixed(2)} MB · {asset.mimeType}
                    </p>
                    <p>{new Date(asset.createdAt).toLocaleString('zh-CN')}</p>
                    <code className="studio-wrap studio-asset-meta-key">{asset.key}</code>
                  </InfoPopover>
                )}
                <div className="studio-asset-card-tools">
                  {asset &&
                    actions.map(({ label, tip, icon: Icon, onClick }) => (
                      <Tooltip key={label}>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={label}
                            disabled={toolsDisabled}
                            onClick={onClick}
                          >
                            <Icon size={15} />
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{tip}</TooltipContent>
                      </Tooltip>
                    ))}
                </div>
              </div>
              <div className="studio-asset-card-body">
                {kind === 'cover' ? (
                  <CoverPreview production={production} categoryName={categoryName} />
                ) : (
                  <AudioPreview production={production} categoryName={categoryName} />
                )}
              </div>
              {replaceOpen[kind] && (
                <div className="studio-asset-upload">
                  <p className="admin-muted studio-asset-upload-hint">
                    格式要求
                    <InfoPopover label={`${slot.noun}上传格式`} className="studio-asset-rules">
                      <p>{slot.rules}</p>
                    </InfoPopover>
                  </p>
                  <FileDropzone
                    label={`${asset ? '替换' : '上传'}节目${slot.noun}`}
                    description={slot.rules}
                    accept={slot.accept}
                    multiple={false}
                    maxSize={slot.maxSize}
                    disabled={pending}
                    browseLabel={slot.browseLabel}
                    formatRejection={() => slot.rejectMessage}
                    onFilesAccepted={([next]) => {
                      setFiles((cur) => ({ ...cur, [kind]: next }));
                      setError('');
                    }}
                    onFilesRejected={() => setError(slot.errorMessage)}
                  />
                  {file && (
                    <div className="studio-row">
                      <span className="studio-wrap">{file.name}</span>
                      <div className="studio-actions">
                        <Button
                          variant="ghost"
                          disabled={pending}
                          onClick={() => setFiles((cur) => ({ ...cur, [kind]: null }))}
                        >
                          取消选择
                        </Button>
                        <Button
                          loading={pending}
                          disabled={blocked || (kind === 'audio' && !production.approvals.script)}
                          onClick={async () => {
                            if (await mutate(() => slot.upload(production, file), slot.uploadedMessage)) {
                              setFiles((cur) => ({ ...cur, [kind]: null }));
                              setReplaceOpen((cur) => ({ ...cur, [kind]: false }));
                            }
                          }}
                        >
                          上传{slot.noun}
                        </Button>
                      </div>
                    </div>
                  )}
                  {kind === 'audio' && !production.approvals.script && (
                    <p className="admin-muted">确认逐字稿后，才能上传对应版本的音频。</p>
                  )}
                </div>
              )}
            </LayerCard>
          );
        })}
      </div>
      {error && (
        <p className="admin-error" role="alert">
          {error}
        </p>
      )}
      {draft.dirty && <p className="admin-muted">先保存发布文案，再上传或解除资产关联。</p>}
      <LayerCard className="studio-stack">
        <strong>发布文案</strong>
        <DraftConflicts fields={draft.conflicts} resolve={draft.resolve} />
        <Field label="节目摘要" htmlFor="production-summary" hint="用于网站列表与分享，最多 2,000 字。">
          <Textarea
            id="production-summary"
            value={draft.value.summary}
            onChange={(e) => draft.change('summary', e.target.value)}
            maxLength={2000}
            rows={3}
            disabled={pending}
          />
        </Field>
        <ProseFields
          idPrefix="production"
          values={draft.value}
          disabled={pending}
          onChange={(key, next) => draft.change(key, next)}
          afterLead={
            <TopicsEditor
              value={draft.value.topics}
              disabled={pending}
              onChange={(next) => draft.change('topics', next)}
            />
          }
        />
        <div className="studio-actions">
          <Button
            disabled={pending || !draft.dirty || draft.conflicts.length > 0}
            onClick={() => void onSave(draft.value)}
          >
            保存发布文案
          </Button>
        </div>
      </LayerCard>
      {detach && (
        <Confirm
          title={`解除${detach === 'cover' ? '封面' : '音频'}关联`}
          description="当前节目将不再使用这份资产；原件和已发布快照保留。最终批准将被撤销，重新发布前需完成检查。"
          onClose={() => setDetach(null)}
          onConfirm={() =>
            mutate(
              () => productionService.detach(production.id, production.version, detach),
              '资产关联已解除',
            )
          }
        />
      )}
    </div>
  );
}

function CoverPreview({ production, categoryName }: { production: Production; categoryName: string }) {
  const cover = production.assets.cover;
  return cover ? (
    <div className="studio-asset-preview studio-asset-preview-cover">
      <FramedCover
        className="studio-cover"
        src={cover.url}
        title={production.title}
        episodeNumber={production.episodeNumber}
        categoryName={categoryName}
        alt={`${production.title}的节目封面`}
      />
      <div className="studio-asset-preview-actions">
        <a
          className="studio-link studio-asset-quiet-link"
          href={cover.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />
          原图
        </a>
        <CoverDownload
          resource="productions"
          id={production.id}
          version={production.version}
          episodeNumber={production.episodeNumber}
          compact
        />
      </div>
      {cover.scriptVersion !== production.scriptVersion && (
        <p className="studio-notice">这是旧版封面，请上传对应当前逐字稿的成品。</p>
      )}
    </div>
  ) : (
    <p className="admin-muted">尚未上传封面。</p>
  );
}

function AudioPreview({ production, categoryName }: { production: Production; categoryName: string }) {
  const audio = production.assets.audio;
  return audio ? (
    <div className="studio-asset-preview">
      <AudioPlayer
        src={audio.url}
        title={production.title}
        episodeNumber={production.episodeNumber}
        categoryName={categoryName}
        coverUrl={production.assets.cover?.url}
        subtitle={`第 ${production.episodeNumber} 期 · 完整音频`}
        compact
      />
      <div className="studio-asset-preview-meta">
        <span className="admin-muted">
          {Math.round(audio.durationSeconds ?? 0)} 秒{audio.voice ? ` · ${audio.voice}` : ''}
          {audio.includesBumpers ? ' · 含片头与片尾' : ''}
        </span>
        <a
          className="studio-link studio-asset-quiet-link"
          href={audio.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />
          原件
        </a>
      </div>
      {audio.scriptVersion !== production.scriptVersion && (
        <p className="studio-notice">这是旧版音频，请上传对应当前逐字稿的成品。</p>
      )}
    </div>
  ) : (
    <p className="admin-muted">尚未上传完整音频。</p>
  );
}

export function FinalReview({ production, categoryName }: { production: Production; categoryName: string }) {
  return (
    <div className="studio-stack">
      <div className="studio-grid studio-assets-grid">
        <LayerCard className="studio-asset-card">
          <strong>封面检查</strong>
          <CoverPreview production={production} categoryName={categoryName} />
        </LayerCard>
        <LayerCard className="studio-asset-card">
          <strong>完整试听</strong>
          <AudioPreview production={production} categoryName={categoryName} />
        </LayerCard>
      </div>
      <strong>节目摘要</strong>
      <ReadingText text={production.summary || '摘要尚未准备。'} />
      <strong>开篇导语</strong>
      <ReadingText text={production.lead || '导语尚未准备。'} />
      <strong>本期听点</strong>
      {production.topics.length ? (
        <ol>
          {production.topics.map((topic) => (
            <li key={topic.title}>
              <strong>{topic.title}</strong>
              {topic.detail && <p>{topic.detail}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <p>听点尚未准备。</p>
      )}
    </div>
  );
}
