import {
  grantsSchema,
  principalSchema,
  promptSlotCreateSchema,
  promptSlotPatchSchema,
  promptSlotProjectionSchema,
  promptSlotReplaceSchema,
  promptSlotTableSchema,
  type Scope,
} from '@his-fm/contracts';
import { z } from 'zod';
import onboarding from '../../../docs/api-onboarding.md?raw';
import { version } from '../../../package.json';
import { appearanceSchema, appearanceUpdateSchema, themeIdSchema } from '../src/shared/appearance';
import { categoryInputSchema, categoryMutationSchema, categorySchema } from '../src/shared/category';
import {
  episodeCreateSchema,
  episodeDisplaySchema,
  episodeInputSchema,
  episodeUpdateSchema,
} from '../src/shared/episode';
import {
  actionNames,
  agentActionSchema,
  agentActions,
  briefCreateSchema,
  briefSchema,
  editorialPriority,
  type Production,
  productionActionSchema,
  productionAudioBindSchema,
  productionPatchSchema,
  productionStages,
  publicationPlatforms,
  publicationSchema,
} from '../src/shared/production';
import { cachePurgeRequestSchema } from '../src/shared/public-runtime';
import { seoOverrideSchema, siteSeoSchema, siteSeoUpdateSchema } from '../src/shared/seo';
import { storageCleanupSchema, storageKinds } from '../src/shared/storage';
import {
  voicePreviewStorageKeyMaxLength,
  voicePreviewStorageKeyMinLength,
  voicePreviewStorageKeyOpenApiPattern,
} from '../src/shared/voice-samples';
import { tokenSchema } from './agent-tokens';
import { bumperInputSchema, bumperUpdateSchema } from './bumpers';

const s = z.string();
const n = z.number();
const pos = n.int().positive();
const b = z.boolean();
const lit = z.literal;

export const promptSlotContractSummary =
  'Prompt slots use GET/PUT/POST /channel/prompt-slots and /categories/{id}/prompt-slots, plus PATCH/DELETE /{slotId}. Reads require prompts:read; all writes require prompts:write, independently of category metadata grants. Mutations use the collection version; write-only responses contain only version. Category append adds after the same channel ID; override replaces it. Disabled category slots do not mask channel. Enabled results sort by order then ID. Uninitialized tables behave as empty slot collections at version 0; the first save initializes them. Production prompt reads merge enabled channel and category slots by stable ID.';

const artworkDiagnostic =
  onboarding.split('\n').find((line) => line.startsWith('Successful versioned artwork responses')) ?? '';

const prioritySchema = z.tuple([
  lit(editorialPriority[0]),
  lit(editorialPriority[1]),
  lit(editorialPriority[2]),
  lit(editorialPriority[3]),
]);

export const serviceManifestSchema = z.object({
  name: lit('his.fm'),
  version: s,
  protocol: lit('REST'),
  api: s,
  authentication: z.object({ type: lit('http'), scheme: lit('bearer'), tokenManagement: s, verification: s }),
  links: z.object({
    catalog: s,
    openapi: s,
    instructions: s,
    capabilities: s,
    productions: s,
    channel: s,
    health: s,
  }),
  workflow: s,
  approvalScopes: z.tuple([lit('productions:approve'), lit('publications:write')]),
  editorialPriority: prioritySchema,
});

const approval = z.object({ at: s, by: s }).nullable();
const asset = z
  .object({
    key: s,
    url: s,
    mimeType: s,
    size: n,
    scriptVersion: n,
    createdAt: s,
    durationSeconds: n.optional(),
    voice: s.optional(),
    includesBumpers: b.optional(),
    source: lit('upload').optional(),
  })
  .nullable();

export const productionResponseSchema = briefSchema.extend({
  id: s,
  version: n.int(),
  stage: z.enum(productionStages),
  transcript: s,
  scriptVersion: n.int(),
  summary: s,
  lead: s,
  researchNote: s,
  credits: s,
  body: s,
  topics: z.array(z.object({ title: s, detail: s, sourceUrls: z.array(s) })),
  assets: z.object({ cover: asset, audio: asset }),
  approvals: z.object({ brief: approval, script: approval, final: approval }),
  publications: z.array(
    z.object({
      platform: z.enum(publicationPlatforms),
      url: s,
      publishedAt: s,
      confirmedAt: s,
      confirmedBy: s,
      version: n,
    }),
  ),
  events: z.array(
    z.object({
      id: s,
      at: s,
      actor: principalSchema.extend({ scopes: z.array(s).optional() }),
      action: s,
      feedback: s,
    }),
  ),
  createdAt: s,
  updatedAt: s,
}) satisfies z.ZodType<Production>;

export const productionCapabilitiesSchema = z.object({
  id: s,
  version: n,
  stage: z.enum(productionStages),
  editableFields: z.array(s),
  availableActions: z.array(z.enum(actionNames)),
  blockedActions: z.record(s, s),
  canDelete: b,
  canUploadCover: b,
  canUploadAudio: b,
  links: z.object({
    self: s,
    production: s,
    prompts: s,
    actions: s,
    cover: s,
    uploadAudio: s,
    bindAudio: s,
    review: s,
  }),
});

export const serviceCapabilitiesSchema = z.object({
  authentication: lit('Bearer'),
  editorial: z.object({ priority: prioritySchema, channelUrl: s, readBeforeEveryTask: lit(true) }),
  editableFields: z.record(s, z.array(s)),
  agentActions: z.array(z.enum(agentActions)),
  scopes: grantsSchema,
  limits: z.object({ jsonBytes: n, coverBytes: n, auditEvents: n }),
  audio: z.object({
    execution: lit('external'),
    uploadMimeTypes: z.array(z.enum(['audio/wav', 'audio/mpeg'])),
    maximumSeconds: n,
    maximumBytes: n,
    maximumMp3Bytes: n,
  }),
});

type JsonSchema = {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
  [key: string]: unknown;
};
type Param = { name: string; in: string; required?: boolean; schema: JsonSchema; description?: string };
type ResponseDef = {
  description: string;
  headers?: Record<string, unknown>;
  content?: Record<string, { schema: JsonSchema }>;
};
type Op = {
  operationId: string;
  summary: string;
  description?: string;
  security?: unknown[];
  'x-required-scopes'?: Scope[];
  'x-required-scopes-by-action'?: Record<string, Scope[]>;
  parameters?: Param[];
  requestBody?: { required: boolean; content: Record<string, { schema: JsonSchema }> };
  responses: Record<string, ResponseDef>;
};
type Method = 'get' | 'head' | 'post' | 'put' | 'patch' | 'delete';
type PathItem = { parameters?: Param[] } & Partial<Record<Method, Op>>;
type OpExtra = {
  res?: JsonSchema;
  status?: number;
  body?: z.ZodType | string[] | Op['requestBody'];
  params?: Param[];
  description?: string;
  security?: unknown[];
  responses?: Record<string, ResponseDef>;
  actionScopes?: Record<string, Scope[]>;
};

const toJson = (v: z.ZodType, io: 'input' | 'output' = 'output') => z.toJSONSchema(v, { io }) as JsonSchema;
const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });
const jc = (schema: JsonSchema) => ({ 'application/json': { schema } });
const obj = (k: string, schema: JsonSchema): JsonSchema => ({
  type: 'object',
  required: [k],
  properties: { [k]: schema },
});
const list = (k: string, item: JsonSchema): JsonSchema => obj(k, { type: 'array', items: item });
const mut = (k: string, full: JsonSchema): JsonSchema => ({
  anyOf: [
    obj(k, full),
    obj(k, {
      type: 'object',
      required: ['id', 'version'],
      properties: { id: { type: 'string' }, version: { type: 'integer' } },
      additionalProperties: false,
    }),
  ],
});
const errors: Record<string, ResponseDef> = Object.fromEntries(
  [400, 401, 403, 404, 405, 409, 413, 415, 422, 500, 502, 503].map((code) => [
    String(code),
    { description: `HTTP ${code}; read error and documentation.`, content: jc(ref('Error')) },
  ]),
);
const param = (
  name: string,
  loc: string,
  schema: JsonSchema,
  required = false,
  description?: string,
): Param => ({
  name,
  in: loc,
  ...(required ? { required: true } : {}),
  schema,
  ...(description ? { description } : {}),
});
const idParam = param('id', 'path', { type: 'string' }, true, 'Stable resource ID returned by create/list.');
const verParam = param(
  'version',
  'query',
  { type: 'integer', minimum: 1 },
  true,
  'Expected resource version.',
);

// Format: METHOD /path operationId scopes(comma-sep or -) [status] | summary
const ROUTE_TABLE = `
GET / discoverService - | Discover endpoints; no authentication check
GET /openapi.json readOpenApi - | Read the OpenAPI contract
GET /instructions readInstructions - | Read agent instructions
GET /me checkAgentToken - | Verify authenticated agent identity, token ID, grants and expiry
GET /capabilities getServiceCapabilities - | Read limits, permissions and external audio upload requirements
GET /channel getEditorialPriority prompts:read | Read editorial priority order; guidance lives in prompt-slots only.
GET /channel/prompt-slots readChannelPromptSlots prompts:read | Read private channel prompt slots; optional slot= merges enabled slots.
PUT /channel/prompt-slots replaceChannelPromptSlots prompts:write | Replace/reorder slot table by collection version; first save initializes. Without prompts:read returns only version.
POST /channel/prompt-slots addChannelPromptSlot prompts:write 201 | Add a unique slot ID using collection version.
PATCH /channel/prompt-slots/{slotId} editChannelPromptSlot prompts:write | Edit slot fields using collection version.
DELETE /channel/prompt-slots/{slotId} deleteChannelPromptSlot prompts:write | Delete a slot using collection version.
GET /categories/{id}/prompt-slots readCategoryPromptSlots prompts:read | Read private category prompt slots; optional slot= merges channel and category.
PUT /categories/{id}/prompt-slots replaceCategoryPromptSlots prompts:write | Replace/reorder slot table by collection version; first save initializes. Without prompts:read returns only version.
POST /categories/{id}/prompt-slots addCategoryPromptSlot prompts:write 201 | Add a unique slot ID using collection version.
PATCH /categories/{id}/prompt-slots/{slotId} editCategoryPromptSlot prompts:write | Edit slot fields using collection version.
DELETE /categories/{id}/prompt-slots/{slotId} deleteCategoryPromptSlot prompts:write | Delete a slot using collection version.
GET /productions listProductions productions:read | List productions; publications projected by publications:read
POST /productions createProduction productions:write 201 | Create a brief with server-owned identity, stage and audit history
GET /productions/{id} getProduction productions:read | Read latest fields, version, feedback and audio status
PUT /productions/{id} updateProduction productions:write | Edit stage-allowed business fields with an expected version
DELETE /productions/{id} deleteProduction productions:delete 204 | Delete an unpublished production only
GET /categories listCategories categories:read | Read category metadata only; prompt guidance uses /categories/{id}/prompt-slots.
POST /categories createCategory categories:write 201 | Create category metadata; legacy prompt input is rejected.
GET /categories/{id} readCategory categories:read | Read category metadata
PUT /categories/{id} updateCategory categories:write | Update category metadata by version; nextId renames atomically
DELETE /categories/{id} deleteCategory categories:delete 204 | Delete an unreferenced category by version
GET /productions/{id}/capabilities getProductionCapabilities productions:read | Discover valid actions and blocking reasons
GET /productions/{id}/prompts getProductionPrompts productions:read,prompts:read | Read external research, script, cover and description prompts
POST /productions/{id}/actions performProductionAction - | Submit/approve/revise/reopen by version; inline changes require productions:write.
PUT /productions/{id}/assets/cover uploadProductionCover productions:write,storage:write | Upload clean unframed square raster original <=8 MiB; artwork derivatives pregenerate on publication.
DELETE /productions/{id}/assets/cover detachProductionCover productions:write,storage:write | Detach cover by version; preserves R2 bytes and snapshots
PUT /productions/{id}/assets/audio uploadProductionAudio productions:write,storage:write | Upload 24 kHz mono PCM16 WAV or MP3 <=7200s after script approval
DELETE /productions/{id}/assets/audio detachProductionAudio productions:write,storage:write | Detach audio by version; reviewed assets require productions:reopen
POST /productions/{id}/assets/audio/bind bindProductionAudio productions:write,storage:write | Bind validated R2 WAV/MP3 key after script approval; adopted uploads/ deleted after commit
GET /productions/{id}/publications listPublicationRecords publications:read | Read recorded publication facts
POST /productions/{id}/publications recordPublication publications:write | Record platform publication and atomically update public snapshot
PATCH /productions/{id}/publications/{platform} correctPublication publications:write | Correct publication record and snapshot atomically
DELETE /productions/{id}/publications/{platform} withdrawPublication publications:delete | Withdraw publication record by version; last withdrawal unpublishes snapshot
GET /episodes listEpisodes episodes:read | Read private episode catalogue including drafts
POST /episodes createEpisode episodes:write 201 | Create manual episode; publishing requires episodes:publish. Without episodes:read returns id/version.
GET /productions/{id}/cover.png downloadProductionCover productions:read | Download 1600x1600 PNG cover with selected theme frame
GET /episodes/{id}/cover.png downloadEpisodeCover episodes:read | Download 1600x1600 PNG cover with selected theme frame
GET /episodes/{id} getEpisode episodes:read | Read exact catalogue episode and version
PUT /episodes/{id} updateEpisode episodes:write | Update manual episode by version; publish changes require episodes:publish
PATCH /episodes/{id} updateEpisodeDisplay episodes:write | Change featured flag by version, including on linked snapshots
DELETE /episodes/{id} deleteEpisode episodes:delete 204 | Delete unowned manual episode by version
GET /appearance getAppearance appearance:read | Read saved public appearance and version
PUT /appearance updateAppearance appearance:write | Update saved public theme by version
GET /seo getSiteSeo prompts:read | Read site-wide SEO and podcast feed defaults
PUT /seo updateSiteSeo prompts:write | Update site-wide SEO and RSS defaults by version
GET /bumpers listBumpers bumpers:read | List saved immutable bumper audio and metadata
POST /bumpers uploadBumper bumpers:write 201 | Upload 24 kHz mono PCM16 WAV <=3 MiB / 30s. Without bumpers:read returns only bumper.id/version.
GET /bumpers/{id} getBumper bumpers:read | Read saved bumper and optimistic version
PUT /bumpers/{id} updateBumper bumpers:write | Rename or reposition bumper by version. Without bumpers:read returns only bumper.id/version.
DELETE /bumpers/{id} deleteBumper bumpers:delete 204 | Delete unreferenced bumper metadata by version
GET /agent-tokens listAgentTokens tokens:read | Read token metadata and grants, never secrets
POST /agent-tokens issueAgentToken tokens:issue 201 | Issue finite scoped bearer token; delegation must be a subset
DELETE /agent-tokens/{id} deleteAgentToken tokens:delete 204 | Remove revoked token; active or merely expired tokens return 409.
POST /agent-tokens/{id}/revoke revokeAgentToken tokens:revoke 204 | Revoke target token and descendants
GET /storage scanStorage storage:read | Scan R2 inventory with references and scheduled purgeAfter
POST /storage uploadStorageObject storage:write 201 | Upload raster/WAV/MP3 <=25 MiB to uploads/<uuid> or optional query key=reference/voices/<name>.mp3.
GET /storage/object downloadStorageObject storage:read | Download private object with Range support
HEAD /storage/object inspectStorageObject storage:read | Read exact object headers without bytes
DELETE /storage/object deleteStorageObject storage:delete | Delete unused unprotected object older than 24h by version
POST /storage/cleanup cleanupStorage storage:delete | Revalidate and clean up at most 50 scanned items
POST /cache/purge purgePublicCache publications:write | Replay pending public cache purges or explicitly purge public HTML, RSS and optional episode thumbnails
`;

function buildStaticSpec() {
  const prodMut = mut('production', ref('Production'));
  const catJson = toJson(categorySchema.omit({ prompt: true }));
  const { prompt: _p, ...catMeta } = categoryMutationSchema.shape;
  const catMetaMut = z.strictObject(catMeta).refine((v) => Object.keys(v).length > 1);
  const tokenRec = tokenSchema.omit({ expiresInDays: true }).extend({
    scopes: grantsSchema,
    invalidScopes: z.array(s).optional(),
    id: s,
    prefix: s,
    createdAt: s,
    expiresAt: s,
    lastUsedAt: s.nullable(),
    revokedAt: s.nullable(),
  });
  const tokenIn = toJson(tokenSchema, 'input');
  tokenIn.properties = {
    ...tokenIn.properties,
    scopes: { ...toJson(tokenSchema.shape.scopes, 'input'), minItems: 1, uniqueItems: true },
  };
  const epJson = toJson(
    episodeInputSchema.safeExtend({
      publishedAt: episodeInputSchema.shape.publishedAt.unwrap().in.nullable(),
      id: s,
      version: pos,
      sourceProductionId: s.nullable().optional(),
      createdAt: s,
      updatedAt: s,
    }),
  );
  const epMut = mut('episode', epJson);
  const storageObj = z.object({
    key: s,
    version: s,
    size: n,
    uploaded: s,
    contentType: s,
    kind: z.enum(storageKinds),
    state: z.enum(['referenced', 'protected', 'recent', 'unused']),
    reasons: z.array(s),
    purgeAfter: s.nullable().optional(),
  });
  const cleanupRes = toJson(
    z.object({
      results: z.array(
        z.object({ key: s, status: z.enum(['deleted', 'skipped', 'failed']), reason: s, bytes: n }),
      ),
    }),
  );
  const bumperJson = toJson(
    z.object({
      id: s,
      name: s,
      position: z.enum(['intro', 'outro']),
      version: pos,
      key: s,
      url: s,
      durationSeconds: n,
      size: n,
    }),
  );
  const bumperMut = mut('bumper', bumperJson);
  const seoRec = toJson(
    z.object({ seo: siteSeoSchema.extend({ version: pos, updatedAt: s, updatedBy: s }) }),
  );
  const appRec = toJson(z.object({ appearance: appearanceSchema }));
  const slotMut = toJson(z.union([promptSlotTableSchema, z.strictObject({ version: pos })]));
  const slotRead = toJson(
    z.union([
      promptSlotTableSchema,
      promptSlotTableSchema.extend({
        slots: z.array(promptSlotProjectionSchema),
        body: s,
        versions: z.object({ channel: n, category: n.optional() }),
      }),
    ]),
  );
  const actionScopes = Object.fromEntries(
    actionNames.map((a) => [
      a,
      [
        a.startsWith('submit_')
          ? 'productions:submit'
          : a.startsWith('approve_')
            ? 'productions:approve'
            : 'productions:reopen',
      ],
    ]),
  ) as Record<(typeof actionNames)[number], Scope[]>;
  const themeSchema = toJson(themeIdSchema);
  const coverExtra: OpExtra = {
    params: [param('theme', 'query', themeSchema, true), { ...verParam, required: false }],
    responses: {
      ...errors,
      503: {
        ...errors['503'],
        headers: {
          'Retry-After': { description: 'Retry seconds.', schema: { type: 'integer', minimum: 1 } },
        },
      },
      200: {
        description: 'Composited PNG attachment (private, no-store).',
        headers: {
          'X-Cover-Theme': { schema: themeSchema },
          'X-Resource-Version': { schema: { type: 'integer' } },
        },
        content: { 'image/png': { schema: { type: 'string', format: 'binary' } } },
      },
    },
  };
  const slotReadExtra: OpExtra = {
    res: slotRead,
    description: promptSlotContractSummary,
    params: [param('slot', 'query', { type: 'string' })],
  };
  const slotPutExtra: OpExtra = { res: slotMut, body: promptSlotReplaceSchema };
  const slotPostExtra: OpExtra = { res: slotMut, body: promptSlotCreateSchema };
  const slotPatchExtra: OpExtra = { res: slotMut, body: promptSlotPatchSchema };
  const slotDelExtra: OpExtra = { res: slotMut, params: [verParam] };
  const rawDoc = (mime: string, type: string): OpExtra => ({
    security: [],
    responses: { '200': { description: 'Success', content: { [mime]: { schema: { type } } } } },
  });
  const extras: Record<string, OpExtra> = {
    discoverService: { res: ref('ServiceManifest'), security: [] },
    readOpenApi: rawDoc('application/vnd.oai.openapi+json', 'object'),
    readInstructions: rawDoc('text/markdown', 'string'),
    checkAgentToken: {
      res: toJson(
        z.object({
          actor: principalSchema.extend({
            kind: lit('agent'),
            tokenId: s,
            scopes: grantsSchema,
            expiresAt: n.positive(),
          }),
        }),
      ),
    },
    getServiceCapabilities: { res: ref('ServiceCapabilities') },
    getEditorialPriority: { res: obj('priority', toJson(prioritySchema)) },
    readChannelPromptSlots: slotReadExtra,
    replaceChannelPromptSlots: slotPutExtra,
    addChannelPromptSlot: slotPostExtra,
    editChannelPromptSlot: slotPatchExtra,
    deleteChannelPromptSlot: slotDelExtra,
    readCategoryPromptSlots: slotReadExtra,
    replaceCategoryPromptSlots: slotPutExtra,
    addCategoryPromptSlot: slotPostExtra,
    editCategoryPromptSlot: slotPatchExtra,
    deleteCategoryPromptSlot: slotDelExtra,
    listProductions: { res: list('productions', ref('Production')) },
    createProduction: { res: prodMut, body: briefCreateSchema },
    getProduction: {
      res: {
        type: 'object',
        required: ['production', 'categoryProfile'],
        properties: { production: ref('Production'), categoryProfile: catJson },
      },
    },
    updateProduction: { res: prodMut, body: productionPatchSchema },
    deleteProduction: { params: [verParam] },
    listCategories: { res: list('categories', catJson) },
    createCategory: { res: obj('category', catJson), body: categoryInputSchema.omit({ prompt: true }) },
    readCategory: { res: obj('category', catJson) },
    updateCategory: { res: obj('category', catJson), body: catMetaMut },
    deleteCategory: { params: [verParam] },
    getProductionCapabilities: { res: ref('ProductionCapabilities') },
    getProductionPrompts: { res: ref('Prompts') },
    performProductionAction: { res: prodMut, body: productionActionSchema, actionScopes },
    uploadProductionCover: { res: prodMut, body: ['image/png', 'image/jpeg', 'image/webp'] },
    detachProductionCover: { res: prodMut },
    uploadProductionAudio: { res: prodMut, body: ['audio/wav', 'audio/mpeg'] },
    detachProductionAudio: { res: prodMut },
    bindProductionAudio: { res: prodMut, body: productionAudioBindSchema },
    listPublicationRecords: { res: list('publications', ref('Publication')) },
    recordPublication: { res: prodMut, body: publicationSchema },
    correctPublication: { res: prodMut, body: publicationSchema },
    withdrawPublication: { res: prodMut, params: [verParam] },
    listEpisodes: { res: list('episodes', epJson) },
    createEpisode: { res: epMut, body: episodeCreateSchema },
    downloadProductionCover: coverExtra,
    downloadEpisodeCover: coverExtra,
    getEpisode: { res: obj('episode', epJson) },
    updateEpisode: { res: epMut, body: episodeUpdateSchema },
    updateEpisodeDisplay: { res: epMut, body: episodeDisplaySchema },
    deleteEpisode: { params: [verParam] },
    getAppearance: { res: appRec },
    updateAppearance: { res: appRec, body: appearanceUpdateSchema },
    getSiteSeo: { res: seoRec },
    updateSiteSeo: { res: seoRec, body: siteSeoUpdateSchema },
    listBumpers: { res: list('bumpers', bumperJson) },
    uploadBumper: {
      res: bumperMut,
      body: ['audio/wav'],
      params: Object.entries(toJson(bumperInputSchema, 'input').properties ?? {}).map(([name, sc]) =>
        param(name, 'query', sc, true),
      ),
    },
    getBumper: { res: obj('bumper', bumperJson) },
    updateBumper: { res: bumperMut, body: bumperUpdateSchema },
    deleteBumper: { params: [verParam] },
    listAgentTokens: { res: toJson(z.object({ tokens: z.array(tokenRec) })) },
    issueAgentToken: {
      res: toJson(z.object({ token: s, record: tokenRec })),
      body: { required: true, content: jc(tokenIn) },
    },
    scanStorage: {
      res: toJson(z.object({ objects: z.array(storageObj), cursor: s.nullable() })),
      params: [param('cursor', 'query', { type: 'string', maxLength: 4096 })],
    },
    uploadStorageObject: {
      res: toJson(z.object({ object: storageObj, url: s })),
      body: ['image/png', 'image/jpeg', 'image/webp', 'audio/wav', 'audio/mpeg'],
      params: [
        {
          name: 'key',
          in: 'query',
          required: false,
          schema: {
            type: 'string',
            minLength: voicePreviewStorageKeyMinLength,
            maxLength: voicePreviewStorageKeyMaxLength,
            pattern: voicePreviewStorageKeyOpenApiPattern,
          },
        },
      ],
    },
    downloadStorageObject: {
      params: [param('Range', 'header', { type: 'string' }), param('If-Range', 'header', { type: 'string' })],
      responses: {
        ...errors,
        '200': {
          description: 'Object bytes',
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
        '206': { description: 'Requested byte range' },
        '416': { description: 'Invalid byte range' },
      },
    },
    inspectStorageObject: { responses: { ...errors, '200': { description: 'Object headers' } } },
    deleteStorageObject: {
      res: cleanupRes,
      params: [param('version', 'query', { type: 'string', minLength: 1, maxLength: 256 }, true)],
    },
    cleanupStorage: { res: cleanupRes, body: storageCleanupSchema },
    purgePublicCache: {
      body: { required: false, content: jc(toJson(cachePurgeRequestSchema, 'input')) },
      res: toJson(z.object({ ok: b, purgedCount: n.int().min(0), remainingCount: n.int().min(0) })),
    },
  };

  const paths: Record<string, PathItem> = {};
  for (const line of ROUTE_TABLE.trim().split('\n')) {
    const [head, rawSummary] = line.split(' | ');
    const [rawMethod, path, operationId, scopeStr, statusStr] = head.trim().split(/\s+/);
    const method = rawMethod.toLowerCase() as Method;
    const scopes = (scopeStr === '-' ? [] : scopeStr.split(',')) as Scope[];
    const status = statusStr ? Number(statusStr) : 200;
    const ex = extras[operationId] ?? {};
    const summary =
      operationId === 'uploadProductionCover' || operationId === 'recordPublication'
        ? `${rawSummary} ${artworkDiagnostic}`
        : rawSummary;
    if (!paths[path]) {
      const pathParams: Param[] = [
        ...(path.includes('{id}') ? [idParam] : []),
        ...(path.includes('{slotId}') ? [param('slotId', 'path', { type: 'string' }, true)] : []),
        ...(path.includes('{platform}')
          ? [param('platform', 'path', { type: 'string', enum: publicationPlatforms }, true)]
          : []),
        ...(path.endsWith('/assets/cover') || path.endsWith('/assets/audio') ? [verParam] : []),
        ...(path === '/storage/object'
          ? [param('key', 'query', { type: 'string', minLength: 1, maxLength: 1024 }, true)]
          : []),
      ];
      paths[path] = pathParams.length ? { parameters: pathParams } : {};
    }
    const reqBody = ex.body
      ? ex.body instanceof z.ZodType
        ? { required: true as const, content: jc(toJson(ex.body, 'input')) }
        : Array.isArray(ex.body)
          ? {
              required: true as const,
              content: Object.fromEntries(
                ex.body.map((t) => [t, { schema: { type: 'string', format: 'binary' } }]),
              ),
            }
          : ex.body
      : undefined;
    paths[path][method] = {
      operationId,
      summary,
      ...(ex.description ? { description: ex.description } : {}),
      ...(ex.security ? { security: ex.security } : { 'x-required-scopes': scopes }),
      ...(ex.actionScopes ? { 'x-required-scopes-by-action': ex.actionScopes } : {}),
      ...(ex.params ? { parameters: ex.params } : {}),
      ...(reqBody ? { requestBody: reqBody } : {}),
      responses: ex.responses ?? {
        ...errors,
        [String(status)]: {
          description: 'Success',
          ...(status === 204 ? {} : { content: jc(ex.res ?? {}) }),
        },
      },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'his.fm Scoped Site API',
      version,
      description:
        'Scoped external REST CMS. Content/audio generation happens outside this service. Each operation declares x-required-scopes; writes require optimistic versions and retain the real authenticated audit actor. Editorial priority: global prompt, category prompt, intent, sources.',
    },
    security: [{ AgentBearer: [] }],
    paths,
    components: {
      securitySchemes: {
        AgentBearer: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'hisfm_<64 hex characters>',
          description: 'Studio-issued bearer token. Never send to other origins.',
        },
      },
      schemas: {
        ServiceManifest: toJson(serviceManifestSchema),
        CreateProduction: toJson(briefCreateSchema, 'input'),
        UpdateProduction: toJson(productionPatchSchema, 'input'),
        AgentAction: toJson(agentActionSchema, 'input'),
        ProductionAction: toJson(productionActionSchema, 'input'),
        BindProductionAudio: toJson(productionAudioBindSchema, 'input'),
        Production: toJson(productionResponseSchema),
        Publication: toJson(productionResponseSchema.shape.publications.element),
        ProductionCapabilities: toJson(productionCapabilitiesSchema),
        ServiceCapabilities: toJson(serviceCapabilitiesSchema),
        Prompts: toJson(z.object({ brief: s, script: s, cover: s, description: s })),
        Error: toJson(z.object({ error: s, code: s, documentation: s })),
        SeoOverride: toJson(seoOverrideSchema),
        SiteSeo: toJson(siteSeoSchema),
      },
    },
  };
}

let cachedSpec: ReturnType<typeof buildStaticSpec> | null = null;

export function agentOpenApi(origin: string) {
  cachedSpec ??= buildStaticSpec();
  return {
    ...cachedSpec,
    servers: [{ url: `${origin}/api/agent` }],
    externalDocs: {
      url: `${origin}/api/agent/instructions`,
      description: 'Agent onboarding and end-to-end examples',
    },
  };
}
