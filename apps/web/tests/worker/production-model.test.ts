import { describe, expect, it } from 'bun:test';
import {
  type Actor,
  actionNames,
  productionPatchSchema,
  publicationSchema,
  sourceSchema,
} from '../../src/shared/production';
import { agentOpenApi } from '../../worker/agent-contract';
import {
  applyAction,
  applyPatch,
  editAssets,
  productionPrompts,
  requireFinalAssets,
} from '../../worker/production-model';
import { appendEvent, mediaUrl, nextVersion } from '../../worker/production-store';
import { agent, fixture, fullAgent, human, readyFixture } from './production-fixture';

describe('production state machine and approvals', () => {
  it('advances through review stages and enforces approval vs reopening scopes', () => {
    let p = applyAction(fixture(), { version: 1, action: 'submit_brief' }, agent);
    p = applyAction(p, { version: 1, action: 'approve_brief' }, human);
    expect(p).toMatchObject({ stage: 'scripting', approvals: { brief: { by: human.name } } });
    p = applyAction({ ...p, transcript: '今晚先吃饭。' }, { version: 1, action: 'submit_script' }, agent);
    p = applyAction(p, { version: 1, action: 'approve_script' }, human);
    expect(p).toMatchObject({ stage: 'production', approvals: { script: { by: human.name } } });
    p = applyAction(readyFixture({ stage: 'production' }), { version: 1, action: 'submit_final' }, agent);
    p = applyAction(p, { version: 1, action: 'approve_final' }, human);
    expect(p).toMatchObject({ stage: 'ready', approvals: { final: { by: human.name } } });

    for (const action of actionNames.filter((n) => !n.startsWith('submit_')))
      expect(() => applyAction(readyFixture(), { version: 1, action, feedback: '改' }, agent)).toThrow(
        'Missing scope:',
      );

    const approver: Actor = { ...agent, scopes: ['productions:approve'] };
    const reopener: Actor = { ...agent, scopes: ['productions:reopen'] };
    for (const [stage, action, expected] of [
      ['brief_review', 'approve_brief', 'scripting'],
      ['script_review', 'approve_script', 'production'],
      ['final_review', 'approve_final', 'ready'],
    ] as const) {
      expect(applyAction(readyFixture({ stage }), { version: 1, action }, approver).stage).toBe(expected);
      expect(() => applyAction(readyFixture({ stage }), { version: 1, action }, reopener)).toThrow(
        'productions:approve',
      );
    }
    for (const [stage, action, expected] of [
      ['brief_review', 'revise_brief', 'draft'],
      ['script_review', 'revise_script', 'scripting'],
      ['final_review', 'revise_assets', 'production'],
      ['ready', 'reopen_brief', 'draft'],
      ['ready', 'reopen_script', 'scripting'],
      ['ready', 'reopen_assets', 'production'],
    ] as const) {
      const input = { version: 1, action, feedback: 'Please revise' };
      expect(() => applyAction(readyFixture({ stage }), input, approver)).toThrow('productions:reopen');
      expect(applyAction(readyFixture({ stage }), input, reopener).stage).toBe(expected);
      if (action.startsWith('revise_'))
        expect(applyAction(fixture({ stage }), input, human).stage).toBe(expected);
    }

    let fa = applyAction(fixture(), { version: 1, action: 'approve_brief' }, fullAgent);
    fa = applyAction(
      applyPatch(fa, { transcript: 'OK' }, fullAgent),
      { version: 1, action: 'approve_script' },
      fullAgent,
    );
    expect(fa.approvals).toMatchObject({ brief: { by: fullAgent.name }, script: { by: fullAgent.name } });
    expect(applyPatch(readyFixture(), { category: 'manager-notes' }, fullAgent)).toMatchObject({
      stage: 'draft',
      approvals: { brief: null, script: null, final: null },
    });
    expect(applyAction(readyFixture(), { version: 1, action: 'reopen_assets' }, fullAgent).stage).toBe(
      'production',
    );
    expect(() => applyPatch(fixture(), { intent: 'No' }, { ...agent, scopes: [] })).toThrow(
      'productions:write',
    );
    expect(() =>
      applyAction(fixture(), { version: 1, action: 'submit_brief' }, { ...agent, scopes: [] }),
    ).toThrow('productions:submit');
  });

  it('rejects invalid transitions, missing material and enforces reopen on patches and assets', () => {
    const ready = readyFixture();
    const approver: Actor = { ...agent, scopes: ['productions:write', 'productions:approve'] };
    const reopener: Actor = { ...agent, scopes: ['productions:write', 'productions:reopen'] };
    const seo = { ogImageUrl: '/media/uploads/share.png' };

    for (const [p, input, actor, err] of [
      [fixture({ sources: [] }), { version: 1, action: 'submit_brief' }, agent, '素材'],
      [fixture({ intent: '' }), { version: 1, action: 'submit_brief' }, human, '素材'],
      [fixture({ sources: [] }), { version: 1, action: 'approve_brief' }, human, '素材'],
      [fixture({ stage: 'scripting' }), { version: 1, action: 'submit_script' }, agent, '逐字稿'],
      [fixture({ stage: 'scripting' }), { version: 1, action: 'approve_script' }, human, '逐字稿'],
      [
        fixture({ stage: 'scripting', transcript: 'T' }),
        { version: 1, action: 'approve_script' },
        human,
        '选题',
      ],
      [ready, { version: 1, action: 'approve_brief' }, human, '阶段'],
      [fixture(), { version: 1, action: 'reopen_brief', feedback: '改' }, human, '已在'],
      [fixture(), { version: 1, action: 'revise_brief' }, human, '修改意见'],
      [fixture(), { version: 1, action: 'revise_brief', feedback: ' ' }, human, '修改意见'],
    ] as const)
      expect(() => applyAction(p, input, actor)).toThrow(err);

    for (const fields of [{ category: 'manager-notes' }, { transcript: 'S' }, { summary: 'N' }, { seo }])
      expect(() => applyPatch(ready, fields, approver)).toThrow('阶段');
    expect(() => applyPatch(ready, { seo }, agent)).toThrow('阶段');
    expect(() =>
      applyPatch({ ...ready, stage: 'production' }, { category: 'manager-notes' }, approver),
    ).toThrow('productions:reopen');
    expect(() => applyPatch({ ...ready, stage: 'production' }, { transcript: 'C' }, approver)).toThrow(
      'productions:reopen',
    );
    expect(() =>
      applyPatch(ready, { summary: 'No' }, { ...reopener, scopes: ['productions:reopen'] }),
    ).toThrow('productions:write');
    expect(() => editAssets(ready, approver)).toThrow('阶段');
    expect(() => editAssets(ready, agent)).toThrow('阶段');
    expect(() => applyPatch(fixture(), { transcript: 'Early' }, agent)).toThrow('权限');

    expect(applyPatch(ready, { title: ready.title }, human)).toEqual(ready);
    expect(applyPatch(ready, { seo }, human)).toMatchObject({
      seo,
      stage: 'production',
      approvals: { final: null },
    });
    expect(applyPatch(fixture({ seo }), { intent: 'New' }, agent).seo).toEqual(seo);
    expect(applyPatch(ready, { category: 'manager-notes' }, reopener)).toMatchObject({
      stage: 'draft',
      scriptVersion: 2,
      approvals: { brief: null, script: null, final: null },
    });
    expect(applyPatch(ready, { transcript: 'Revised' }, reopener)).toMatchObject({
      stage: 'scripting',
      scriptVersion: 2,
      approvals: { brief: ready.approvals.brief, script: null, final: null },
    });
    expect(applyPatch(ready, { summary: 'New' }, reopener)).toMatchObject({
      stage: 'production',
      scriptVersion: 1,
      approvals: { brief: ready.approvals.brief, script: ready.approvals.script, final: null },
    });
    expect(applyPatch(fixture(), { transcript: 'Draft' }, human)).toMatchObject({
      stage: 'draft',
      scriptVersion: 1,
    });
    expect(applyPatch(fixture(), { intent: 'Again' }, human).scriptVersion).toBe(0);
    expect(applyPatch(fixture(), { summary: 'Pre' }, human).stage).toBe('draft');
    expect(applyPatch(ready, { tags: ['T'] }, human).approvals.final).toBeNull();
    expect(editAssets(ready, reopener)).toMatchObject({ stage: 'production', approvals: { final: null } });
    expect(editAssets(fixture(), human).stage).toBe('draft');
    expect(editAssets(readyFixture({ stage: 'production' }), agent).stage).toBe('production');
    expect(applyAction(ready, { version: 1, action: 'reopen_script', feedback: '改' }, human)).toMatchObject({
      stage: 'scripting',
      scriptVersion: 2,
      transcript: ready.transcript,
      approvals: { brief: ready.approvals.brief, script: null, final: null },
    });
    expect(applyAction(ready, { version: 1, action: 'reopen_brief', feedback: '换' }, human)).toMatchObject({
      stage: 'draft',
      scriptVersion: 2,
      approvals: { brief: null, script: null, final: null },
    });
  });

  it('validates final assets, audit events, prompts, schemas and helpers', () => {
    const ready = readyFixture();
    const audio = ready.assets.audio;
    if (!audio) throw new Error('Expected fixture audio');
    requireFinalAssets(ready);
    requireFinalAssets({
      ...ready,
      assets: { ...ready.assets, audio: { ...audio, source: 'upload', durationSeconds: 7200 } },
    });
    for (const invalid of [
      { ...ready, approvals: { ...ready.approvals, brief: null } },
      { ...ready, approvals: { ...ready.approvals, script: null } },
      { ...ready, transcript: '' },
      { ...ready, summary: '' },
      { ...ready, topics: ready.topics.slice(0, 2) },
      { ...ready, assets: { ...ready.assets, cover: null } },
      { ...ready, assets: { ...ready.assets, audio: null } },
      { ...ready, scriptVersion: 2 },
      { ...ready, assets: { ...ready.assets, audio: { ...audio, durationSeconds: 0 } } },
    ])
      expect(() => requireFinalAssets(invalid)).toThrow();
    for (const durationSeconds of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY, 7201])
      expect(() =>
        requireFinalAssets({ ...ready, assets: { ...ready.assets, audio: { ...audio, durationSeconds } } }),
      ).toThrow('有效');

    const p = appendEvent(fixture(), human, 'revise_script', '需要原始出处');
    expect(p.events[0]).toMatchObject({ actor: human, action: 'revise_script', feedback: '需要原始出处' });
    expect(appendEvent(p, agent, 'edit').events[1].feedback).toBe('');
    expect(() =>
      appendEvent({ ...p, events: Array.from({ length: 200 }, () => p.events[0]) }, human, 'edit'),
    ).toThrow('200');
    const prompts = productionPrompts(p, [
      {
        id: 'positioning',
        title: '定位',
        body: '频道自定义定位。',
        order: 0,
        enabled: true,
        mode: 'override',
      },
      { id: 'editor', title: '编辑', body: '栏目风格', order: 1, enabled: true, mode: 'override' },
      { id: 'editorial', title: '优先级', body: '编辑原则。', order: 2, enabled: true, mode: 'override' },
    ]);
    expect(prompts.brief).toContain('频道自定义定位');
    expect(prompts.brief).toContain('需要原始出处');
    expect(prompts.script).toBe(prompts.brief);
    expect(prompts.cover).toBe(prompts.brief);
    expect(prompts.description).toBe(prompts.brief);

    expect(mediaUrl({ ENVIRONMENT: 'local' }, 'c.png')).toBe('/media/c.png');
    expect(mediaUrl({ ENVIRONMENT: 'production' }, 'c.png')).toBe('https://f.no.mt/c.png');
    expect(nextVersion(fixture(), 1).version).toBe(2);
    expect(() => nextVersion(fixture(), 2)).toThrow('已更新');

    const contract = agentOpenApi('https://his.fm');
    for (const name of ['CreateProduction', 'UpdateProduction', 'Production'] as const)
      expect(contract.components.schemas[name].properties).toHaveProperty('seo');
    expect(contract.paths['/productions/{id}'].put?.['x-required-scopes']).toEqual(['productions:write']);
    expect(productionPatchSchema.parse({ version: 1, transcript: '今晚先吃饭。' })).toEqual({
      version: 1,
      transcript: '今晚先吃饭。',
    });
    expect(
      productionPatchSchema.safeParse({ version: 1, seo: { ogImageUrl: 'http://bad.test/a.png' } }).success,
    ).toBe(false);
    expect(
      sourceSchema.parse({ id: 's1', type: 'github', title: '', content: 'https://github.com/owner/repo' })
        .content,
    ).toContain('github.com');
    expect(
      sourceSchema.safeParse({ id: 's2', type: 'github', title: 't', content: 'http://example.com' }).success,
    ).toBe(false);
    expect(
      publicationSchema.safeParse({ version: 1, platform: 'site', publishedAt: '2026-09-24T00:00:00Z' })
        .success,
    ).toBe(true);
    for (const bad of [
      { platform: 'site', url: 'https://example.com' },
      { platform: 'wechat', url: 'http://mp.weixin.qq.com/s/test' },
      { platform: 'wechat', url: 'https://:pass@mp.weixin.qq.com/s/test' },
    ])
      expect(
        publicationSchema.safeParse({ version: 1, publishedAt: '2026-09-24T00:00:00Z', ...bad }).success,
      ).toBe(false);
  });
});
