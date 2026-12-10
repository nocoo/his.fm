import { Button, LayerCard, Popover, PopoverContent, PopoverTrigger, toast } from '@nocoo/basalt';
import { DataTable, type DataTableColumn } from '@nocoo/basalt/components/data-table';
import { PageHeader } from '@nocoo/basalt/components/page-header';
import { TagBadge } from '@nocoo/basalt/components/tag-badge';
import { RefreshCw } from '@nocoo/basalt/icons';
import { useCallback, useEffect, useState } from 'react';
import type { AgentTokenRecord } from '../../shared/production';
import { getEnvironment } from '../environment';
import { dateLabel, errorMessage } from '../model';
import { productionService } from '../service';
import { Confirm, CopyButton } from './controls';
import { scopeLabels, TokenDialog } from './TokenDialog';

const grantIssue = (r: AgentTokenRecord) =>
  r.invalidScopes?.length ? '权限已失效' : r.scopes.length ? null : '无授权';
const ShortDate = ({ value }: { value: string }) => (
  <time dateTime={value} title={dateLabel(value)}>
    {new Date(value).toLocaleDateString('zh-CN')}
  </time>
);

export function ConnectionsPage() {
  const base = getEnvironment() === 'production' ? 'https://his.fm' : window.location.origin;
  const [tokens, setTokens] = useState<AgentTokenRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<AgentTokenRecord | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const result = await productionService.tokens(signal);
      if (!signal?.aborted) setTokens(result.tokens);
    } catch (cause) {
      if (!signal?.aborted) setError(errorMessage(cause));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const columns: DataTableColumn<AgentTokenRecord>[] = [
    {
      id: 'name',
      header: '令牌',
      sortValue: (r) => r.name,
      accessor: (r) => (
        <div className="studio-stack studio-gap-sm studio-wrap">
          <strong>{r.name}</strong>
          <code className="admin-muted">{r.prefix}…</code>
          <span className="admin-muted">
            创建于 <ShortDate value={r.createdAt} />
          </span>
        </div>
      ),
    },
    {
      id: 'status',
      header: '状态 / 有效期',
      sortable: false,
      accessor: (r) => {
        const issue = grantIssue(r);
        const badge = r.revokedAt
          ? { name: '已撤销', color: 'slate' as const }
          : issue
            ? { name: issue, color: 'amber' as const }
            : Date.parse(r.expiresAt) <= Date.now()
              ? { name: '已过期', color: 'amber' as const }
              : { name: '有效', color: 'success' as const };
        return (
          <div className="studio-stack studio-gap-sm studio-token-validity">
            <TagBadge {...badge} />
            <span className="admin-muted">
              <ShortDate value={r.revokedAt ?? r.expiresAt} />
              {r.revokedAt ? ' 撤销' : ' 到期'}
            </span>
          </div>
        );
      },
    },
    {
      id: 'scopes',
      header: '权限',
      sortValue: (r) => r.scopes.length,
      accessor: (r) => {
        const issue = grantIssue(r);
        return (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                aria-label={
                  issue ? `${r.name}：${issue}，需要重新签发` : `${r.name}：已授权 ${r.scopes.length} 项权限`
                }
              >
                {issue ? '需重新签发' : `${r.scopes.length} 项权限`}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="studio-token-scopes" align="start" aria-label={`${r.name}的权限`}>
              <strong>
                {r.name} · {issue ?? '已授权权限'}
              </strong>
              {r.invalidScopes?.length ? (
                <div className="studio-stack studio-gap-sm">
                  <p className="admin-muted">
                    包含已移除或未知权限，此令牌无法通过认证。请撤销后按当前权限重新签发；不会自动扩大授权。
                  </p>
                  <ul className="studio-token-grants">
                    {r.invalidScopes.map((scope) => (
                      <li key={scope}>
                        <code className="studio-scope-code">{scope}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : r.scopes.length ? (
                <ul className="studio-token-grants">
                  {r.scopes.map((scope) => (
                    <li key={scope}>
                      {scopeLabels[scope]}
                      <code className="admin-muted studio-scope-code">{scope}</code>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="admin-muted">无授权，此令牌无法通过认证。请撤销后按当前权限重新签发。</p>
              )}
            </PopoverContent>
          </Popover>
        );
      },
    },
    {
      id: 'used',
      header: '最近使用',
      sortValue: (r) => r.lastUsedAt ?? '',
      accessor: (r) =>
        r.lastUsedAt ? <ShortDate value={r.lastUsedAt} /> : <span className="admin-muted">尚未使用</span>,
    },
    {
      id: 'actions',
      header: '操作',
      sortable: false,
      accessor: (r) => (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`${r.revokedAt ? '删除' : '撤销'} ${r.name}`}
          onClick={() => setTarget(r)}
        >
          {r.revokedAt ? '删除' : '撤销'}
        </Button>
      ),
    },
  ];

  return (
    <div className="admin-page">
      <PageHeader
        title="连接管理"
        actions={
          <>
            <Button
              variant="outline"
              size="icon"
              aria-label="刷新令牌列表"
              disabled={loading}
              onClick={() => void load()}
            >
              <RefreshCw size={16} />
            </Button>
            <TokenDialog onCreated={(record) => setTokens((cur) => [record, ...cur])} />
          </>
        }
      />
      <LayerCard className="studio-connection-info">
        <div className="studio-stack studio-gap-sm studio-wrap">
          <strong>API 接入</strong>
          <code className="studio-wrap">{base}/api/agent</code>
          <span className="admin-muted">
            使用当前环境的令牌，通过 /me 验证权限；按已授予的有限权限访问 REST API。
          </span>
        </div>
        <div className="studio-actions">
          <CopyButton label="复制接口地址" read={() => `${base}/api/agent`} />
          {[
            ['接入说明', `${base}/api/agent/instructions`],
            ['OpenAPI', `${base}/api/agent/openapi.json`],
          ].map(([label, href]) => (
            <Button key={label} variant="ghost" size="sm" asChild>
              <a href={href} target="_blank" rel="noopener noreferrer">
                {label}
              </a>
            </Button>
          ))}
        </div>
      </LayerCard>
      <LayerCard padding="none">
        <LayerCard.Header>
          <strong>访问令牌{!loading && !error && ` · ${tokens.length}`}</strong>
          <span className="admin-muted">撤销立即失效，已撤销记录可删除。</span>
        </LayerCard.Header>
        <div className="studio-table studio-token-table">
          <DataTable
            aria-label="访问令牌列表"
            getRowId={(r) => r.id}
            data={tokens}
            columns={columns}
            loading={loading}
            error={error || undefined}
            onRetry={() => void load()}
            retryLabel="重试"
            empty={
              <LayerCard.Empty title="尚未创建访问令牌" description="点击右上角创建令牌，按用途选择权限。" />
            }
          />
        </div>
      </LayerCard>
      {target && (
        <Confirm
          title={target.revokedAt ? '确认删除令牌' : '确认撤销令牌'}
          description={
            target.revokedAt
              ? `从管理列表删除「${target.name}」。保留撤销记录和审计关联，权限不会恢复。`
              : `「${target.name}」及其签发的子令牌将立即失去访问权限，撤销后不可恢复。`
          }
          onClose={() => setTarget(null)}
          onConfirm={async () => {
            if (target.revokedAt) {
              await productionService.deleteToken(target.id);
              setTokens((cur) => cur.filter((r) => r.id !== target.id));
              toast.success('令牌已删除');
            } else {
              await productionService.revokeToken(target.id);
              await load();
              toast.success('令牌及子令牌已撤销');
            }
          }}
        />
      )}
    </div>
  );
}
