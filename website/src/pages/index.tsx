import {useState, type ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import Translate, {translate} from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import {Code} from '@site/src/components/HomeCode';
import styles from './index.module.css';

const GITHUB = 'https://github.com/mizorewww/agent-loop-dsl';

const EXAMPLES: {id: string; code: string; caption: ReactNode}[] = [
  {
    id: 'agent',
    code: `import { agent, maskObservations, piCompact } from "./src/dsl";

const view = maskObservations({ keepLast: 5 });
const remember = piCompact();

export default agent({ view, remember });`,
    caption: <Translate id="homepage.example.agent">定义本轮可见的消息和下一轮保留的历史。</Translate>,
  },
  {
    id: 'start',
    code: `import { start, toolCalls, type Program } from "./src/dsl";

const main: Program = async (task, run) => {
  const session = start(task, run);
  let history = [session.task];

  for (let turn = 1; ; turn++) {
    const reply = await session.query(history);
    if (session.isOverflow(reply)) {
      return { messages: history, turns: turn, reason: "context_overflow" };
    }

    const results = await session.execute(reply, history, turn);
    history = [...history, reply, ...results];

    if (toolCalls(reply).length === 0) {
      return { messages: history, turns: turn, reason: "completed" };
    }
  }
};

export default main;`,
    caption: <Translate id="homepage.example.start">展开循环，直接修改请求、工具执行和停止的顺序。</Translate>,
  },
  {
    id: 'compaction',
    code: `import { agent, compaction, splitByTokens, windowUsed } from "./src/dsl";

const PROMPT = "Update the previous summary. Keep user constraints, decisions, changed files, failing tests and next steps.";

export const rollingSummary = compaction({
  name: "rolling-summary",
  when: windowUsed(0.8),

  async rewrite(history, { summarize }) {
    const [task, ...work] = history;
    const [older, recent] = splitByTokens(work, 16_000);
    if (!task || !older.length) return history;

    const summary = await summarize([task, ...older], { prompt: PROMPT, maxTokens: 2_000 });
    return [task, summary, ...recent];
  },
});

export default agent({ remember: rollingSummary });`,
    caption: <Translate id="homepage.example.compaction">把旧消息替换为摘要，保留原始任务和近期记录。</Translate>,
  },
];

const LINKS: {to: string; title: ReactNode; body: ReactNode}[] = [
  {
    to: '/docs/quickstart',
    title: <Translate id="homepage.link.quickstart.title">快速开始</Translate>,
    body: <Translate id="homepage.link.quickstart.body">在一个任务上运行内置 style 或自定义 Program。</Translate>,
  },
  {
    to: '/docs/guides/write-compaction',
    title: <Translate id="homepage.link.compaction.title">编写 compaction</Translate>,
    body: <Translate id="homepage.link.compaction.body">一个 Rewrite 函数，传给 session.view 或 session.remember。</Translate>,
  },
  {
    to: '/docs/changing-the-loop',
    title: <Translate id="homepage.link.loop.title">改写 loop</Translate>,
    body: <Translate id="homepage.link.loop.body">从改一个参数到写整个程序。</Translate>,
  },
];

function Examples(): ReactNode {
  const [active, setActive] = useState(0);
  const tab = EXAMPLES[active];
  return (
    <div className={styles.showcase}>
      <div
        className={styles.tabs}
        role="tablist"
        aria-label={translate({id: 'homepage.tabs.label', message: '循环示例'})}>
        {EXAMPLES.map((s, i) => (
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
      <Code code={tab.code} />
      <p className={styles.caption}>{tab.caption}</p>
    </div>
  );
}

export default function Home(): ReactNode {
  return (
    <Layout
      title={translate({id: 'homepage.meta.title', message: '把 agent loop 写成程序'})}
      description={translate({
        id: 'homepage.meta.description',
        message: '用直白的 TypeScript 写出显式 agent loop 与上下文压缩策略，并在相同条件下比较。',
      })}>
      <main className={styles.home}>
        <header className={styles.hero}>
          <Heading as="h1" className={styles.title}>
            <Translate id="homepage.hero.title" values={{br: <br />}}>{'把 agent loop{br}写成程序'}</Translate>
          </Heading>
          <p className={styles.lede}>
            <Translate id="homepage.hero.lede">用直白的 TypeScript 写出显式 agent loop 与上下文压缩策略，并在相同条件下比较。</Translate>
          </p>
          <div className={styles.ctas}>
            <Link className={clsx(styles.button, styles.buttonPrimary)} to="/docs/intro">
              <Translate id="homepage.cta.start">开始阅读</Translate>
            </Link>
            <Link className={clsx(styles.button, styles.buttonSecondary)} href={GITHUB}>
              GitHub
            </Link>
          </div>
          <Examples />
        </header>
        <section className={styles.links}>
          {LINKS.map((l) => (
            <Link key={l.to} to={l.to} className={styles.link}>
              <Heading as="h2" className={styles.linkTitle}>
                {l.title} <span aria-hidden="true">→</span>
              </Heading>
              <p className={styles.linkBody}>{l.body}</p>
            </Link>
          ))}
        </section>
      </main>
    </Layout>
  );
}
