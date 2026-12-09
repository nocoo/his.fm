import { hasScope, type PromptSlotInput, synthesizePromptSlots } from '@his-fm/contracts';
import {
  type Actor,
  agentEditableFields,
  type Production,
  type ProductionAction,
  type ProductionBrief,
  type ProductionPrompts,
  productionAudioMaxDurationSeconds,
} from '../src/shared/production';
import { HttpError, requireScope } from './http';

const briefFields = new Set([
  'title',
  'episodeNumber',
  'targetDurationSeconds',
  'sources',
  'intent',
  'category',
  'mentions',
]);

export function requireStage(production: Production, ...stages: Production['stage'][]) {
  if (!stages.includes(production.stage)) throw new HttpError(409, '当前阶段不能进行此操作');
}

export function requireFinalAssets(production: Production) {
  if (!production.approvals.brief || !production.approvals.script || !production.transcript.trim())
    throw new HttpError(409, '请先完成选题与逐字稿确认');
  if (!production.summary.trim()) throw new HttpError(409, '请完成摘要与发布简介');
  if ((production.topics ?? []).length < 3) throw new HttpError(409, '请至少填写三条本期听点');
  if (!production.assets.cover || !production.assets.audio) throw new HttpError(409, '请完成封面与音频');
  if (
    production.assets.cover.scriptVersion !== production.scriptVersion ||
    production.assets.audio.scriptVersion !== production.scriptVersion
  )
    throw new HttpError(409, '素材不属于当前逐字稿版本，请重新制作');
  const duration = production.assets.audio.durationSeconds ?? 0;
  if (!Number.isFinite(duration) || duration <= 0 || duration > productionAudioMaxDurationSeconds)
    throw new HttpError(409, '请上传有效的成品音频');
}

function reopenContent(production: Production, stage: 'draft' | 'scripting'): Production {
  return {
    ...production,
    stage,
    scriptVersion: production.scriptVersion + 1,
    approvals: { brief: stage === 'draft' ? null : production.approvals.brief, script: null, final: null },
  };
}

const canReopen = (actor: Actor) => hasScope(actor, 'productions:reopen');

export function editAssets(production: Production, actor: Actor): Production {
  if (!canReopen(actor)) requireStage(production, 'production');
  return {
    ...production,
    stage: ['final_review', 'ready'].includes(production.stage) ? 'production' : production.stage,
    approvals: { ...production.approvals, final: null },
  };
}

type EditableProductionFields = Partial<
  ProductionBrief &
    Pick<Production, 'transcript' | 'summary' | 'lead' | 'researchNote' | 'credits' | 'body' | 'topics'>
>;

export function applyPatch(
  production: Production,
  fields: EditableProductionFields,
  actor: Actor,
  editedKeys?: string[],
): Production {
  requireScope(actor, 'productions:write');
  if (!canReopen(actor)) {
    requireStage(production, 'draft', 'scripting', 'production');
    const allowed = agentEditableFields[production.stage];
    if ((editedKeys ?? Object.keys(fields)).some((key) => !allowed.includes(key)))
      throw new HttpError(409, '当前字段需要 productions:reopen 权限');
  }
  const changed = Object.keys(fields).filter(
    (key) =>
      JSON.stringify(fields[key as keyof typeof fields]) !==
      JSON.stringify(production[key as keyof Production]),
  );
  if (!changed.length) return production;
  const briefChanged = changed.some((key) => briefFields.has(key));
  if (briefChanged && production.approvals.brief && !canReopen(actor))
    requireScope(actor, 'productions:reopen');
  let next = production;
  if (
    briefChanged &&
    (production.stage !== 'draft' ||
      production.transcript ||
      production.assets.cover ||
      production.assets.audio)
  )
    next = reopenContent(production, 'draft');
  else if (changed.includes('transcript'))
    next = reopenContent(production, production.approvals.brief ? 'scripting' : 'draft');
  else if (['final_review', 'ready'].includes(production.stage)) next = editAssets(production, actor);
  return { ...next, ...fields };
}

type Stage = Production['stage'];
type Transition = {
  from?: Stage[];
  to?: Stage;
  approve?: 'brief' | 'script' | 'final';
  check?: (p: Production) => void;
  run?: (p: Production, actor: Actor) => Production;
};

const requireBriefReady = (p: Production) => {
  if (!p.sources.length || !p.intent.trim()) throw new HttpError(400, '请补充素材和创作意图');
};

const transitions: Record<ProductionAction['action'], Transition> = {
  submit_brief: { from: ['draft'], to: 'brief_review', check: requireBriefReady },
  approve_brief: {
    from: ['draft', 'brief_review'],
    to: 'scripting',
    approve: 'brief',
    check: requireBriefReady,
  },
  revise_brief: { from: ['brief_review'], to: 'draft' },
  submit_script: {
    from: ['scripting'],
    to: 'script_review',
    check: (p) => {
      if (!p.transcript.trim()) throw new HttpError(400, '请先完成逐字稿');
    },
  },
  approve_script: {
    from: ['scripting', 'script_review'],
    to: 'production',
    approve: 'script',
    check: (p) => {
      if (!p.approvals.brief || !p.transcript.trim()) throw new HttpError(400, '请先完成选题与逐字稿');
    },
  },
  revise_script: { from: ['script_review'], to: 'scripting' },
  submit_final: { from: ['production'], to: 'final_review', check: requireFinalAssets },
  approve_final: { from: ['final_review'], to: 'ready', approve: 'final', check: requireFinalAssets },
  revise_assets: { from: ['final_review'], to: 'production' },
  reopen_script: { from: ['production', 'final_review', 'ready'], run: (p) => reopenContent(p, 'scripting') },
  reopen_brief: {
    run: (p) => {
      if (p.stage === 'draft') throw new HttpError(409, '当前已在选题阶段');
      return reopenContent(p, 'draft');
    },
  },
  reopen_assets: { from: ['final_review', 'ready'], run: (p, actor) => editAssets(p, actor) },
};

export function applyAction(production: Production, action: ProductionAction, actor: Actor): Production {
  const isRevise = action.action.startsWith('revise_');
  requireScope(
    actor,
    action.action.startsWith('submit_')
      ? 'productions:submit'
      : action.action.startsWith('reopen_') || isRevise
        ? 'productions:reopen'
        : 'productions:approve',
  );
  if (isRevise && !action.feedback?.trim()) throw new HttpError(400, '请填写修改意见');
  const rule = transitions[action.action];
  if (rule.from) requireStage(production, ...rule.from);
  rule.check?.(production);
  if (rule.run) return rule.run(production, actor);
  return {
    ...production,
    stage: rule.to as Stage,
    ...(rule.approve
      ? {
          approvals: {
            ...production.approvals,
            [rule.approve]: { at: new Date().toISOString(), by: actor.name },
          },
        }
      : {}),
  };
}

export function productionPrompts(production: Production, slots: PromptSlotInput[]): ProductionPrompts {
  const context = JSON.stringify(
    {
      title: production.title,
      stage: production.stage,
      intent: production.intent,
      targetDurationSeconds: production.targetDurationSeconds,
      sources: production.sources,
      transcript: production.transcript,
      feedback: production.events
        .filter((event) => event.feedback)
        .map((event) => ({ action: event.action, feedback: event.feedback })),
    },
    null,
    2,
  );
  const guidance = `${synthesizePromptSlots(slots)}\n${context}`;
  return { brief: guidance, script: guidance, cover: guidance, description: guidance };
}
