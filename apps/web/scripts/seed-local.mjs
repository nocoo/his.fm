import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.MINIFLARE_CACHE_DIR = '.cloudflare/cache';

const root = join(import.meta.dirname, '..');
const marker = 'hisfm-website-preview-v1';
const transcript = readFileSync(
  new URL('../../../episodes/001-how-to-live-better/transcript.md', import.meta.url),
  'utf8',
);
const exampleResearchNote = readFileSync(
  new URL('../../../episodes/001-how-to-live-better/summary.md', import.meta.url),
  'utf8',
);
const published = [
  {
    slug: 'how-many-ai-tools-after-work',
    title: '下班后，还要追多少个 AI？',
    summary:
      '十一点半，收藏夹又多了一条教程。沿着《高性价比人生指南》，聊聊睡眠、消息与那个总觉得自己还不够努力的晚上。',
    category: 'manager-notes',
    tags: ['AI 学习', '工作节奏', '注意力'],
    duration: 600,
    transcript,
    researchNote: exampleResearchNote,
  },
  {
    slug: 'a-walk-without-a-goal',
    title: '散个步，不必顺便成为更好的自己',
    summary: '路线不用记录，耳机可以摘掉。今天先把那些待办留在桌上，去看看路边的树，是不是已经换了一点颜色。',
    category: 'life',
    tags: ['散步', '下班以后', '日常'],
    duration: 840,
    transcript:
      '这是一期本地预览样稿。\n\n下班以后，你习惯往哪个方向走？这次试着走一条没有目的地的路。经过熟悉的路口时，看看常去的店有没有开门，听听傍晚街道上的声音。\n\n这期准备聊聊散步中的小发现。没有必须完成的步数，也不用向谁证明今晚安排得很充实。等想回家的时候，就回家。',
    researchNote:
      '本地预览选题：下班后的散步、熟悉街道里的新发现，以及不需要记录的日常。\n\n本期音频尚未制作。',
  },
  {
    slug: 'when-the-model-says-done',
    title: 'AI 说写完了，然后呢？',
    summary:
      '从一段看起来很漂亮的代码开始，聊模型交付之后的那半份工作：读懂、验证，以及敢于说这段我还没想明白。',
    category: 'learning',
    tags: ['开发现场', '代码审查', '学会验证'],
    duration: 1080,
    transcript:
      '这是一期本地预览样稿。\n\n模型在十几秒里交出一整页代码，光标停了下来，工作却还没有结束。你得看懂输入从哪里来，错误会怎样发生，以及同事明天是否能接着改。\n\n可以先挑一条最普通的用户路径，从头走一遍，再试一个空输入。把看不明白的地方留下来，一次问清一个问题。生成速度值得高兴，理解也值得安排时间。',
    researchNote: '本地预览选题：AI 辅助开发里的验证过程、具体测试案例和团队代码沟通。\n\n本期音频尚未制作。',
  },
  {
    slug: 'dinner-before-the-next-prompt',
    title: '下一条 Prompt 之前，先好好吃饭',
    summary: '电脑合上了，脑子还在继续运行。聊一顿不看屏幕的晚饭，以及工作怎样真正结束在今天。',
    category: 'life',
    tags: ['晚饭', '屏幕之外', '生活节奏'],
    duration: 780,
    transcript:
      '这是一期本地预览样稿。\n\n饭已经摆上桌，消息提醒还在闪。你想着回复最后一条，又顺手打开了另一个窗口。等再抬头，菜已经凉了。\n\n今晚试着给饭桌留出一点位置。把要继续的工作记在纸上，吃完再决定是否打开电脑。和一起吃饭的人聊聊今天发生的小事，也可以安静吃完。',
    researchNote:
      '本地预览选题：结束工作的动作、饭桌上的注意力，以及下班之后的具体安排。\n\n本期音频尚未制作。',
  },
  {
    slug: 'the-question-in-code-review',
    title: 'Code Review 里，那句没敢问出口的话',
    summary: '有些问题在脑子里转了很久，却没有发进评论区。一起聊聊怎样把“不明白”说具体，让讨论真正开始。',
    category: 'conversations',
    tags: ['同事之间', '沟通', 'Code Review'],
    duration: 1320,
    transcript:
      '这是一期本地预览样稿，并非真实访谈记录。\n\n打开同事的提交，有一段逻辑你看了三遍。评论框已经点开，打了半句又删掉。担心的问题有很多：是不是只有我不懂，会不会耽误大家。\n\n或许可以从描述理解开始：我目前理解这段是在处理重复请求，但还没想清楚超时后会发生什么。这比一句“这里不对”更容易展开讨论，也给自己留下重新理解的余地。',
    researchNote:
      '本地预览选题：开发者之间的日常沟通。尚未录制访谈，不使用虚构嘉宾或引语。\n\n本期音频尚未制作。',
  },
  {
    slug: 'leave-a-small-note-for-tomorrow',
    title: '给明天的自己，留一条小纸条',
    summary: '不写宏大的计划，只记下今天停在哪里。关于上下文、交接，以及一个不必从零开始的早晨。',
    category: 'manager-notes',
    tags: ['工作习惯', '上下文', '明天再说'],
    duration: 660,
    transcript:
      '这是一期本地预览样稿。\n\n到了下班时间，问题还没完全解决。你可以留下几句话：现在看到了什么，已经试过哪些办法，下一步最想确认什么。\n\n明天打开项目的时候，这几句话会替你保存今天的思路。它不用写成完整报告，只要那个隔了一夜的自己还能读懂。今天的工作就先停在这里。',
    researchNote: '本地预览选题：保存工作上下文的简短记录，以及可接续的个人工作习惯。\n\n本期音频尚未制作。',
  },
];

const diverseMarker = 'hisfm-layout-diversity-v1';
const diversePublished = [
  {
    slug: 'proactive-agent-platforms-long-tail',
    title: 'Ashpreet Bedi: 主动式 Agent 平台，怎么帮团队接住公共长尾工作 | 看看外面',
    summary:
      '本期一起学习 Agno 创始人 Ashpreet Bedi 的架构文章，探讨为何再强的个人编程助手也解决不了团队文档滞后与问题单积压，以及如何通过持续目标接住公共长尾。',
    category: 'conversations',
    tags: ['Agent 平台', '团队协作'],
    duration: 1740,
    publishedAt: '2026-12-13T08:00:00.000Z',
  },
  {
    slug: 'software-ate-the-world-now-starving',
    title: 'Andrew Wilkinson: 软件吞噬了世界，如今正在挨饿 | 看看外面',
    summary:
      '本期一起学习软件创业与运营者 Andrew Wilkinson 的长文，拆解当大模型与编程 Agent 让定制开发边际成本逼近于零时，为何软件总量会像铝箔纸一样迅速贬值。',
    category: 'conversations',
    tags: ['SaaS', '软件行业'],
    duration: 2040,
    publishedAt: '2026-12-13T06:00:00.000Z',
  },
  {
    slug: 'daily-pour-over-2026-12-13',
    title: '每日手冲 | 2026-12-13',
    summary:
      '本期审视 OpenAI 未经形式化核验的数学仓库新论文与 GPT-6.3 Astra 登榜实测，追踪 Molmo 3 空间视觉及长效令牌失窃与 AI 搜索自证偏差。',
    category: 'learning',
    tags: ['每日手冲', 'AI 日报'],
    duration: 2100,
    publishedAt: '2026-12-13T04:00:00.000Z',
  },
  {
    slug: 'quiet-margin',
    title: '留白',
    summary: '把日程表空出半小时，什么也不听。',
    category: 'life',
    tags: ['极简标题', '生活节奏'],
    duration: 420,
    publishedAt: '2026-12-10T08:00:00.000Z',
  },
  {
    slug: 'three-am-incident-queue-rewrite',
    title: '从一次凌晨三点的线上告警说起：我们为什么花了三个月重写整个异步任务队列、重试策略与可观测性链路',
    summary:
      '复盘一次因为幂等键缺失和指数退避配置失当引发的雪崩事故，聊清楚为什么小团队在引入分布式队列之前，往往更需要把状态机和死信排查做简单。',
    category: 'manager-notes',
    tags: ['故障复盘', '系统架构'],
    duration: 2460,
    publishedAt: '2026-12-08T08:00:00.000Z',
  },
  {
    slug: 'claude-code-to-codex-cli-sandboxes',
    title: 'From Claude Code to Codex CLI: Building Reliable Multi-Agent Sandboxes | 深度对谈',
    summary:
      'Comparing filesystem isolation, deterministic verification gates, and tool permission boundaries across modern coding agents.',
    category: 'conversations',
    tags: ['Multi-Agent', 'Sandbox'],
    duration: 1920,
    publishedAt: '2026-12-05T08:00:00.000Z',
  },
  {
    slug: 'week-42-notes-slow-reading',
    title: '第 42 周手记 / 为什么越快的模型越需要慢下来读文档',
    summary: '当生成十页方案只需要八秒，真正的瓶颈就变成了我们是否愿意花十五分钟把边界条件读透。',
    category: 'manager-notes',
    tags: [],
    duration: 960,
    publishedAt: '2026-11-28T08:00:00.000Z',
  },
  {
    slug: 'wind-outside-five-years-indie-tools',
    title: '窗外有风：一个人做小工具的第五年',
    summary: '没有融资计划，也不追增长曲线，聊聊维护几个常青小软件的日常体感。',
    category: 'life',
    tags: ['独立开发'],
    duration: 1140,
    publishedAt: '2026-11-22T08:00:00.000Z',
  },
  {
    slug: 'engineering-judgment-without-punctuation',
    title: '如果明天所有编程语言都退居幕后工程师真正不可替代的判断力到底藏在哪些日常决策里',
    summary:
      '测试无标点超长中文标题在封面折行、截断与列表卡片中的排版表现，同时聊聊需求取舍、边界定义与长期维护成本。',
    category: 'learning',
    tags: ['工程判断', '长标题测试'],
    duration: 1560,
    publishedAt: '2026-11-15T08:00:00.000Z',
  },
];

const quote = (value) => (value === null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`);
const nextEpisodeNumberInCategory = (category) =>
  `(SELECT COALESCE(MAX(episode_number), 0) + 1 FROM episode_number_claims WHERE category = ${quote(category)})`;

function episodeSeedStatements(batchMarker, items, idPrefix, options = {}) {
  const guard = `NOT EXISTS (SELECT 1 FROM local_seed_runs WHERE name = ${quote(batchMarker)})`;
  const rows = items.flatMap((episode, index) => {
    const timestamp =
      episode.publishedAt ?? `2026-09-${String(24 - index * 3).padStart(2, '0')}T08:00:00.000Z`;
    const id = `${idPrefix}-${String(index + 1).padStart(2, '0')}`;
    const coverSlot = (index + Math.floor(index / 3)) % 3;
    const cover = `/images/episode-${String(coverSlot + 1).padStart(2, '0')}.webp`;
    const episodeTranscript = episode.transcript ?? `这是一期本地排版验证样稿。\n\n${episode.summary}`;
    const episodeResearchNote =
      episode.researchNote ?? `本地排版验证样稿（${episode.slug}）。\n\n本期音频尚未制作。`;
    const values = [
      quote(id),
      quote(episode.slug),
      nextEpisodeNumberInCategory(episode.category),
      quote(episode.title),
      quote(episode.summary),
      quote(episodeTranscript),
      quote(''),
      quote(episodeResearchNote),
      quote(''),
      quote(''),
      quote(cover),
      quote(episode.category),
      quote(JSON.stringify(episode.tags)),
      episode.duration,
      'NULL',
      quote('published'),
      options.featureFirst && index === 0 ? 1 : 0,
      quote(timestamp),
      quote(timestamp),
      quote(timestamp),
    ];
    const episodeInsert = `INSERT OR IGNORE INTO episodes (id, slug, episode_number, title, summary, transcript, lead, research_note, credits, body, cover_url, category, tags, duration_seconds, audio_url, status, featured, published_at, created_at, updated_at, version, write_id) SELECT ${values.join(', ')}, 1, lower(hex(randomblob(16))) WHERE ${guard};`;
    const claimInsert = `INSERT INTO episode_number_claims (category, episode_number, holder_id, holder_kind)
     SELECT category, episode_number, id, 'episode' FROM episodes
     WHERE id = ${quote(id)} AND ${guard}
     AND NOT EXISTS (
       SELECT 1 FROM episode_number_claims existing
       WHERE existing.holder_kind = 'episode' AND existing.holder_id = episodes.id
     );`;
    return [episodeInsert, claimInsert];
  });
  rows.push(
    `INSERT OR IGNORE INTO local_seed_runs (name, created_at) VALUES (${quote(batchMarker)}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`,
  );
  return rows;
}

const statements = [
  ...episodeSeedStatements(marker, published, 'local-episode', { featureFirst: true }),
  ...episodeSeedStatements(diverseMarker, diversePublished, 'local-diverse-episode'),
];
const exampleMarker = 'hisfm-real-production-example-v1';
const research = readFileSync(
  new URL('../../../episodes/001-how-to-live-better/research.md', import.meta.url),
  'utf8',
).trim();
const manuscript = transcript.trim();
const description = exampleResearchNote.trim();
const now = new Date().toISOString();
const writeId = quote(randomBytes(16).toString('hex'));
const exampleProduction = {
  id: 'example-how-to-live-better',
  version: 1,
  stage: 'draft',
  title: manuscript.split('\n')[0].replace(/^#\s+/, ''),
  slug: 'how-to-live-better',
  category: 'manager-notes',
  tags: ['AI 学习', '工作节奏', '睡眠', '注意力', '休息'],
  targetDurationSeconds: 600,
  sources: [
    {
      id: 'example-research-link',
      type: 'github',
      title: 'HowToLiveBetter — researched revision',
      content:
        'https://github.com/eternity4719/HowToLiveBetter/tree/6576d14715d61bf70d05cfeb7e6f45cd88e24e7f',
    },
    {
      id: 'example-research-notes',
      type: 'text',
      title: 'Research notes and primary-source verification',
      content: research,
    },
  ],
  intent:
    '从 AI 转型压力之下的年轻程序员视角，切入下班后还在追赶新工具的夜晚。沿着 HowToLiveBetter，讲清睡眠、邮件查看节奏和呼吸练习的真实研究、适用条件与证据边界。将项目引申到学习任务、团队沟通、晚饭和休息；中文单人讲述，约十分钟，具体自然，不把生活变成另一张任务表。',
  transcript: manuscript.replace(/^#\s+[^\n]+\n+/, ''),
  scriptVersion: 1,
  description,
  summary: description.split('## 发表摘要\n')[1].split('\n## ')[0].trim(),
  assets: { cover: null, audio: null },
  approvals: { brief: null, script: null, final: null },
  publications: [],
  events: [
    {
      id: 'example-import',
      at: now,
      actor: { kind: 'agent', name: 'Example import' },
      action: 'import_existing_materials',
      feedback:
        'Imported the existing manuscript, description and verified research. No human approval or publication has been recorded.',
    },
  ],
  createdAt: now,
  updatedAt: now,
};
statements.push(
  `INSERT INTO productions (id, version, stage, data, created_at, updated_at, write_id)
   SELECT ${quote(exampleProduction.id)}, 1, 'draft', json_set(${quote(JSON.stringify(exampleProduction))}, '$.episodeNumber', ${nextEpisodeNumberInCategory(exampleProduction.category)}), ${quote(now)}, ${quote(now)}, ${writeId}
   WHERE NOT EXISTS (SELECT 1 FROM productions WHERE json_extract(data, '$.slug') = ${quote(exampleProduction.slug)})
   AND NOT EXISTS (SELECT 1 FROM local_seed_runs WHERE name = ${quote(exampleMarker)});`,
  `INSERT INTO episode_number_claims (category, episode_number, holder_id, holder_kind)
   SELECT json_extract(data, '$.category'), CAST(json_extract(data, '$.episodeNumber') AS INTEGER), id, 'production'
   FROM productions
   WHERE write_id = ${writeId}
   AND NOT EXISTS (
     SELECT 1 FROM episode_number_claims existing
     WHERE existing.holder_kind = 'production' AND existing.holder_id = productions.id
   );`,
  `INSERT OR IGNORE INTO local_seed_runs (name, created_at) VALUES (${quote(exampleMarker)}, ${quote(now)});`,
);

const result = spawnSync(
  process.execPath,
  [
    fileURLToPath(new URL('bin/cf', import.meta.resolve('cf/package.json'))),
    'd1',
    'raw',
    '00000000-0000-4000-8000-000000007056',
    '--local',
    '--persist-to',
    '.cloudflare/state',
    '--sql',
    statements.join('\n'),
  ],
  { cwd: root, stdio: 'inherit', env: { ...process.env, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' } },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
