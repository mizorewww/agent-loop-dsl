import {useState, type ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import Translate, {translate} from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import {Code, CodeWindow} from '@site/src/components/HomeCode';
import styles from './index.module.css';

const GITHUB = 'https://github.com/mizorewww/agent-loop-dsl';
const DOCS = '/docs/intro';

// ---------------------------------------------------------------------------
// Hero: the built-in styles, copied from src/styles/*.ts

type Role = 'view' | 'remember' | 'both';

interface StyleTab {
  id: string;
  role: Role;
  code: string;
  caption: ReactNode;
}

const STYLES: StyleTab[] = [
  {
    id: 'codex',
    role: 'remember',
    code: `import { agent } from "../agent";
import { codexCompact } from "../steps/compaction/codex";

/** Codex: at 90% of the window, keep the real user messages plus a handoff summary. */
export default agent({ remember: codexCompact({ threshold: 0.9 }) });`,
    caption: (
      <Translate id="homepage.style.codex">到 90% 时保留用户消息，加一条 handoff 摘要。</Translate>
    ),
  },
  {
    id: 'claude-code',
    role: 'remember',
    code: `import { agent } from "../agent";
import { claudeCodeCompact } from "../steps/compaction/claude-code";

/** Claude Code: a 9-section summary plus the current contents of recently touched files. */
export default agent({ remember: claudeCodeCompact({ maxFiles: 5 }) });`,
    caption: (
      <Translate id="homepage.style.claudeCode">9 段摘要，附最近 5 个文件的内容。</Translate>
    ),
  },
  {
    id: 'swe-agent',
    role: 'view',
    code: `import { agent } from "../agent";
import { maskObservations } from "../steps/compaction/mask-observations";

/** SWE-agent: nothing is ever deleted; the model sees only the last 5 tool outputs. */
export default agent({ view: maskObservations({ keepLast: 5 }) });`,
    caption: (
      <Translate id="homepage.style.sweAgent">历史全部保留，只显示最近 5 个输出。</Translate>
    ),
  },
  {
    id: 'gemini-cli',
    role: 'remember',
    code: `import { agent } from "../agent";
import { geminiCompact } from "../steps/compaction/gemini";

/** Gemini CLI: at 50% of the window, fold the oldest 70% into a self-verified <state_snapshot>. */
export default agent({ remember: geminiCompact({ threshold: 0.5, preserve: 0.3 }) });`,
    caption: (
      <Translate id="homepage.style.geminiCli">到 50% 时把最早的 70% 折叠成快照。</Translate>
    ),
  },
  {
    id: 'pi',
    role: 'remember',
    code: `import { agent } from "../agent";
import { piCompact } from "../steps/compaction/pi";

/** pi: near the window limit, summarize everything but the newest ~20k tokens. */
export default agent({ remember: piCompact() });`,
    caption: (
      <Translate id="homepage.style.pi">接近上限时，总结最新约 20k token 之前的内容。</Translate>
    ),
  },
  {
    id: 'plan-execute',
    role: 'both',
    code: `// imports omitted

/** Plan first and keep the plan in view; mask old outputs; pi-compact; nudge after 3 tool errors in a row. */
export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});`,
    caption: (
      <Translate id="homepage.style.planExecute">先写计划并保持可见，遮盖旧输出。</Translate>
    ),
  },
];

function RoleBadge({role}: {role: Role}): ReactNode {
  const label =
    role === 'view'
      ? translate({id: 'homepage.role.view', message: 'view：只改本轮'})
      : role === 'remember'
        ? translate({id: 'homepage.role.remember', message: 'remember：改写历史'})
        : translate({id: 'homepage.role.both', message: 'view + remember'});
  return <span className={clsx(styles.badge, styles[`badge_${role}`])}>{label}</span>;
}

function StyleShowcase(): ReactNode {
  const [active, setActive] = useState(0);
  const tab = STYLES[active];
  return (
    <div className={styles.showcase}>
      <div
        className={styles.tabs}
        role="tablist"
        aria-label={translate({id: 'homepage.tabs.label', message: '内置 style'})}>
        {STYLES.map((s, i) => (
          <button
            key={s.id}
            type="button"
            role="tab"
            aria-selected={i === active}
            className={clsx(styles.tab, i === active && styles.tabActive)}
            onClick={() => setActive(i)}>
            {s.id}
          </button>
        ))}
      </div>
      <CodeWindow file={`src/styles/${tab.id}.ts`} aside={<RoleBadge role={tab.role} />}>
        <Code code={tab.code} />
      </CodeWindow>
      <p className={styles.caption}>{tab.caption}</p>
    </div>
  );
}

function CopyCommand({command}: {command: string}): ReactNode {
  const [copied, setCopied] = useState(false);
  return (
    <div className={styles.command}>
      <span className={styles.prompt} aria-hidden="true">
        $
      </span>
      <code>{command}</code>
      <button
        type="button"
        className={styles.copy}
        aria-label={translate({id: 'homepage.copy', message: '复制命令'})}
        onClick={() => {
          navigator.clipboard?.writeText(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}>
        {copied ? (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <path d="M10.5 3.5V3a1.5 1.5 0 0 0-1.5-1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5" fill="none" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        )}
      </button>
    </div>
  );
}

function Hero(): ReactNode {
  return (
    <header className={styles.hero}>
      <div className={styles.wrap}>
        <p className={styles.eyebrow}>
          <Translate id="homepage.hero.eyebrow">基于 pi-sdk 的 TypeScript DSL</Translate>
        </p>
        <Heading as="h1" className={styles.title}>
          <Translate id="homepage.hero.title">把 agent loop 写成程序</Translate>
        </Heading>
        <p className={styles.lede}>
          <Translate id="homepage.hero.lede">compaction 是 loop 的一步，多数 style 只要一行。</Translate>
        </p>
        <div className={styles.ctas}>
          <Link className={clsx(styles.button, styles.buttonPrimary)} to={DOCS}>
            <Translate id="homepage.cta.start">开始阅读</Translate>
          </Link>
          <Link className={clsx(styles.button, styles.buttonSecondary)} href={GITHUB}>
            GitHub
          </Link>
        </div>
        <CopyCommand command="dslh --style codex --instruction task.md" />
      </div>
      <div className={styles.wrapWide}>
        <StyleShowcase />
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// The loop

const LOOP = `for (let turn = 1; ; turn++) {
  const context = await view(messages, ctx);       // what the model sees this turn
  const reply   = await think(context, ctx);       // AssistantMessage
  const results = await act(reply, ctx);           // ToolResultMessage[]
  messages = [...messages, reply, ...results];     // the loop commits the turn itself
  if (stop({ reply, results, messages, turn })) return { messages, turns: turn, reason: "completed" };
  messages = await remember(messages, ctx);        // never runs on the final turn
}`;

const ROLES: {name: string; desc: ReactNode}[] = [
  {
    name: 'view',
    desc: <Translate id="homepage.loop.view">本轮模型看到什么</Translate>,
  },
  {
    name: 'think',
    desc: <Translate id="homepage.loop.think">调用模型</Translate>,
  },
  {
    name: 'act',
    desc: <Translate id="homepage.loop.act">执行 tool call</Translate>,
  },
  {
    name: 'stop',
    desc: <Translate id="homepage.loop.stop">默认：没有 tool call 就结束</Translate>,
  },
  {
    name: 'remember',
    desc: <Translate id="homepage.loop.remember">改写保存的历史</Translate>,
  },
];

function LoopSection(): ReactNode {
  return (
    <section className={styles.section}>
      <div className={styles.wrapWide}>
        <div className={styles.sectionIntro}>
          <p className={styles.kicker}>src/loop.ts</p>
          <Heading as="h2" className={styles.h2}>
            <Translate id="homepage.loop.title">一轮 loop，五个角色</Translate>
          </Heading>
          <p className={styles.body}>
            <Translate id="homepage.loop.body">整个 loop 约 30 行。</Translate>
          </p>
        </div>
        <CodeWindow file={translate({id: 'homepage.loop.file', message: 'src/loop.ts（简化）'})}>
          <Code code={LOOP} />
        </CodeWindow>
        <dl className={styles.roles}>
          {ROLES.map((r) => (
            <div key={r.name} className={styles.roleItem}>
              <dt>
                <code>{r.name}</code>
              </dt>
              <dd>{r.desc}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Features

interface Feature {
  title: ReactNode;
  body: ReactNode;
  file: string;
  code: string;
  language?: string;
  to: string;
}

const FEATURES: Feature[] = [
  {
    title: <Translate id="homepage.feature.rewrite.title">一个 Rewrite 类型</Translate>,
    body: (
      <Translate id="homepage.feature.rewrite.body">同一个 Rewrite 可放进 view 或 remember。</Translate>
    ),
    file: 'src/core/types.ts',
    code: `type Rewrite = (msgs: AgentMessage[], ctx: Ctx) =>
  AgentMessage[] | Promise<AgentMessage[]>;

agent({ view: truncate() });     // projection
agent({ remember: truncate() }); // rewrites history`,
    to: '/docs/concepts',
  },
  {
    title: <Translate id="homepage.feature.io.title">副作用都经过 io</Translate>,
    body: (
      <Translate id="homepage.feature.io.body">每次调用都被记录，可以回放。</Translate>
    ),
    file: 'shell',
    language: 'bash',
    code: `dslh --style codex --instruction task.md --record run.json
dslh --style codex --instruction task.md --replay run.json`,
    to: '/docs/running-and-experiments',
  },
  {
    title: <Translate id="homepage.feature.bounded.title">契约与 bounded()</Translate>,
    body: (
      <Translate id="homepage.feature.bounded.body">契约违反记为事件；超出 limit 时 bounded() 回退。</Translate>
    ),
    file: 'my-style.ts',
    code: `// cap a remember step at 60% of the window
agent({
  remember: bounded(codexCompact(), { limit: 0.6 }),
});
// from the CLI: --bounded 0.6`,
    to: '/docs/theory',
  },
  {
    title: <Translate id="homepage.feature.codemode.title">code mode</Translate>,
    body: (
      <Translate id="homepage.feature.codemode.body">模型写脚本调用工具，只有输出进入 context。</Translate>
    ),
    file: 'src/styles/pi-codemode.ts',
    code: `export default agent({
  tools: codemode({ mode: "only" }),
  remember: piCompact(),
});`,
    to: '/docs/codemode',
  },
];

function Features(): ReactNode {
  return (
    <section className={styles.section}>
      <div className={styles.wrapWide}>
        <Heading as="h2" className={clsx(styles.h2, styles.sectionHead)}>
          <Translate id="homepage.features.title">围绕 compaction 设计</Translate>
        </Heading>
        <div className={styles.featureGrid}>
          {FEATURES.map((f) => (
            <article key={f.to} className={styles.feature}>
              <Heading as="h3" className={styles.h3}>
                {f.title}
              </Heading>
              <p className={styles.featureBody}>{f.body}</p>
              <CodeWindow file={f.file} className={styles.featureCode}>
                <Code code={f.code} language={f.language} />
              </CodeWindow>
              <Link to={f.to} className={styles.more}>
                <Translate id="homepage.feature.more">文档</Translate>
                <span aria-hidden="true"> →</span>
              </Link>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Research goal

function Research(): ReactNode {
  const fixed = [
    translate({id: 'homepage.research.fixed.model', message: '模型'}),
    translate({id: 'homepage.research.fixed.tools', message: '工具'}),
    'system prompt',
  ];
  const varied = ['view', 'remember', translate({id: 'homepage.research.varied.tools', message: 'direct 或 codemode'})];
  return (
    <section className={styles.section}>
      <div className={clsx(styles.wrapWide, styles.split)}>
        <div className={styles.splitText}>
          <Heading as="h2" className={styles.h2}>
            <Translate id="homepage.research.title">只换 loop</Translate>
          </Heading>
          <p className={styles.body}>
            <Translate id="homepage.research.body">在 FrontierHarness Eval 上做受控对比。</Translate>
          </p>
          <p className={styles.status}>
            <span className={styles.statusDot} aria-hidden="true" />
            <Translate id="homepage.research.status">实验进行中，暂无结果。</Translate>
          </p>
        </div>
        <div className={styles.compare}>
          <div className={styles.compareCol}>
            <p className={styles.compareHead}>
              <Translate id="homepage.research.fixed">固定</Translate>
            </p>
            <ul>
              {fixed.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
          <div className={styles.compareCol}>
            <p className={styles.compareHead}>
              <Translate id="homepage.research.varied">变化</Translate>
            </p>
            <ul>
              {varied.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

function Closing(): ReactNode {
  return (
    <section className={clsx(styles.section, styles.closing)}>
      <div className={styles.wrap}>
        <Heading as="h2" className={styles.h2}>
          <Translate id="homepage.closing.title">开始阅读文档</Translate>
        </Heading>
        <div className={styles.ctas}>
          <Link className={clsx(styles.button, styles.buttonPrimary)} to={DOCS}>
            <Translate id="homepage.cta.start">开始阅读</Translate>
          </Link>
          <Link className={clsx(styles.button, styles.buttonSecondary)} href={GITHUB}>
            GitHub
          </Link>
        </div>
      </div>
    </section>
  );
}

export default function Home(): ReactNode {
  return (
    <Layout
      title={translate({id: 'homepage.meta.title', message: '把 agent loop 写成可以组合的程序'})}
      description={translate({
        id: 'homepage.meta.description',
        message: '基于 pi-sdk 的 TypeScript DSL：agent loop 是可以组合的程序，context compaction 是其中一步。',
      })}>
      <main className={styles.home}>
        <Hero />
        <LoopSection />
        <Features />
        <Research />
        <Closing />
      </main>
    </Layout>
  );
}
