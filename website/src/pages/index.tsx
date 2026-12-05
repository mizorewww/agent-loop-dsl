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
      <Translate id="homepage.style.codex">
        达到窗口的 90% 时，只保留真实的用户消息，再加一条 handoff 摘要。
      </Translate>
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
      <Translate id="homepage.style.claudeCode">
        生成 9 段式摘要，并附上最近读写过的文件的当前内容，最多 5 个。
      </Translate>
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
      <Translate id="homepage.style.sweAgent">
        历史里什么都不删，模型每轮只看到最近 5 个 tool 输出。
      </Translate>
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
      <Translate id="homepage.style.geminiCli">
        达到窗口的 50% 时，把最早的 70% 折叠成一个经过自检的 state_snapshot。
      </Translate>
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
      <Translate id="homepage.style.pi">
        接近窗口上限时，把最新约 20k token 之前的内容全部总结掉。
      </Translate>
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
      <Translate id="homepage.style.planExecute">
        先写计划，并让计划每轮都可见；遮盖旧输出；用 pi 的 compaction；连续 3 次 tool 出错后提醒一次。状态放在闭包里，每次运行重新创建。
      </Translate>
    ),
  },
];

function RoleBadge({role}: {role: Role}): ReactNode {
  const label =
    role === 'view'
      ? translate({id: 'homepage.role.view', message: 'view：只改本轮所见'})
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
          <Translate id="homepage.hero.title">把 agent loop 写成可以组合的程序</Translate>
        </Heading>
        <p className={styles.lede}>
          <Translate id="homepage.hero.lede">
            一轮 loop 分成 view、think、act、stop、remember 五步，context compaction 是其中一步。Codex、Claude Code、SWE-agent 等 style 大多只需一行配置，并且共用同一套模型、工具和 system prompt。
          </Translate>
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
    desc: <Translate id="homepage.loop.view">决定模型这一轮看到什么。改动只作用于本轮，transcript 不变。</Translate>,
  },
  {
    name: 'think',
    desc: <Translate id="homepage.loop.think">调用模型，返回一条 AssistantMessage。</Translate>,
  },
  {
    name: 'act',
    desc: <Translate id="homepage.loop.act">执行回复里的 tool call，返回 tool 结果。</Translate>,
  },
  {
    name: 'stop',
    desc: <Translate id="homepage.loop.stop">判断是否结束。默认规则是回复里没有 tool call。</Translate>,
  },
  {
    name: 'remember',
    desc: <Translate id="homepage.loop.remember">改写保存下来的历史。最后一轮不会运行。</Translate>,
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
            <Translate id="homepage.loop.body">
              整个 loop 大约 30 行。数据在角色之间显式传递，每一轮的消息由 loop 自己提交。真实代码只多一个分支：context 溢出时先做 compaction，而不是重试。
            </Translate>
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
    title: <Translate id="homepage.feature.rewrite.title">compaction 只有一个类型</Translate>,
    body: (
      <Translate id="homepage.feature.rewrite.body">
        每个 compaction 都是 Rewrite：输入消息列表，输出消息列表。放进 view，它只影响模型这一轮看到的内容；放进 remember，它会替换保存的历史。同一个 Rewrite 两处都能放。
      </Translate>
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
      <Translate id="homepage.feature.io.body">
        program 只能通过 io 接触外部：llm、tool、readFile、script。每次调用都消耗 fuel，所以 program 一定会终止。每次调用都会记录下来，回放时一直返回记录的结果，直到 program 走上另一条路径。
      </Translate>
    ),
    file: 'shell',
    language: 'bash',
    code: `dslh --style codex --instruction task.md \\
  --fuel 3000 --record run.json --log runs/codex

# serve recorded results instead of calling the model
dslh --style codex --instruction task.md --replay run.json`,
    to: '/docs/running-and-experiments',
  },
  {
    title: <Translate id="homepage.feature.bounded.title">compaction 契约与 bounded()</Translate>,
    body: (
      <Translate id="homepage.feature.bounded.body">
        defineCompaction 每次触发都检查两条契约：压缩后是否变小（no-shrink），以及压缩后是否离下一次触发线太近（thrash）。违反时只发一个事件，不改变行为。bounded() 是可选的包装：r 压缩后超出 limit 时，改用确定性的 fallback。只要 task 和一条说明本身放得下，结果就不会超过 limit。
      </Translate>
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
      <Translate id="homepage.feature.codemode.body">
        tools 字段决定工具怎样交给模型。在 codemode 下，模型写一段 JavaScript，在 QuickJS 沙箱里调用 tools.read() 等函数，只有脚本的输出进入 context。嵌套调用仍是普通的 io.tool 调用，同样消耗 fuel、被记录。
      </Translate>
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
          <Translate id="homepage.features.title">compaction 是 loop 的一部分</Translate>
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
                <Translate id="homepage.feature.more">阅读文档</Translate>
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
  return (
    <section className={styles.section}>
      <div className={clsx(styles.wrapWide, styles.split)}>
        <div className={styles.splitText}>
          <p className={styles.kicker}>
            <Translate id="homepage.research.kicker">研究目标</Translate>
          </p>
          <Heading as="h2" className={styles.h2}>
            <Translate id="homepage.research.title">只换 loop，其他都不变</Translate>
          </Heading>
          <p className={styles.body}>
            <Translate id="homepage.research.body">
              这个仓库用来在受控条件下比较 harness 的设计选择，重点是 compaction。在 FrontierHarness Eval 上，每个 style 用同一个模型、同一组工具和同一个 system prompt，差别只在 loop 的各个步骤。之后的计划是让 agent 改写自己的 loop。
            </Translate>
          </p>
          <p className={styles.status}>
            <span className={styles.statusDot} aria-hidden="true" />
            <Translate id="homepage.research.status">实验正在运行，目前没有可以报告的结果。</Translate>
          </p>
        </div>
        <div className={styles.compare}>
          <div className={styles.compareCol}>
            <p className={styles.compareHead}>
              <Translate id="homepage.research.fixed">固定</Translate>
            </p>
            <ul>
              <li>
                <Translate id="homepage.research.fixed.model">模型与 provider</Translate>
              </li>
              <li>
                <Translate id="homepage.research.fixed.tools">工具：bash、read、edit、write</Translate>
              </li>
              <li>system prompt</li>
              <li>
                <Translate id="homepage.research.fixed.budget">fuel 与 context window</Translate>
              </li>
            </ul>
          </div>
          <div className={styles.compareCol}>
            <p className={styles.compareHead}>
              <Translate id="homepage.research.varied">变化</Translate>
            </p>
            <ul>
              <li>
                <Translate id="homepage.research.varied.view">view：模型每轮看到什么</Translate>
              </li>
              <li>
                <Translate id="homepage.research.varied.remember">remember：历史怎样被压缩</Translate>
              </li>
              <li>
                <Translate id="homepage.research.varied.tools">工具暴露方式：direct 或 codemode</Translate>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Run

const RUN = `bun install
bun --env-file=.env src/cli.ts \\
  --style codex --model deepseek-v4.1-flash:1017 \\
  --instruction task.md --cwd ./repo \\
  --window 16384 --log runs/codex`;

const PROGRAM = `// dslh --program my-loop.ts --instruction task.md
export const program = (d) => d.agent({
  view: d.maskObservations({ keepLast: 3 }),
  remember: d.truncate({ threshold: 0.7 }),
});`;

function Run(): ReactNode {
  return (
    <section className={styles.section}>
      <div className={styles.wrapWide}>
        <Heading as="h2" className={clsx(styles.h2, styles.sectionHead)}>
          <Translate id="homepage.run.title">运行一个 style，或者写自己的</Translate>
        </Heading>
        <div className={styles.runGrid}>
          <div>
            <p className={styles.featureBody}>
              <Translate id="homepage.run.cli">
                dslh 一次运行一个任务。日志目录里有 events.jsonl（每次模型调用、tool 调用和 compaction 各一行）和 summary.json（token、峰值 context、成本、契约违反次数）。
              </Translate>
            </p>
            <CodeWindow file="shell">
              <Code code={RUN} language="bash" />
            </CodeWindow>
          </div>
          <div>
            <p className={styles.featureBody}>
              <Translate id="homepage.run.program">
                --program 文件导出一个函数，参数是整个 DSL，所以编译好的二进制不需要任何 import 就能加载它。
              </Translate>
            </p>
            <CodeWindow file="my-loop.ts">
              <Code code={PROGRAM} />
            </CodeWindow>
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
          <Translate id="homepage.closing.title">从项目简介开始</Translate>
        </Heading>
        <p className={styles.body}>
          <Translate id="homepage.closing.body">文档会依次讲 loop 的结构、内置 style、改写 loop 的方式和理论边界。</Translate>
        </p>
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
        <Run />
        <Closing />
      </main>
    </Layout>
  );
}
