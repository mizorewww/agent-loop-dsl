import {useState, type ReactNode} from 'react';
import clsx from 'clsx';
import Link from '@docusaurus/Link';
import Translate, {translate} from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import {Code} from '@site/src/components/HomeCode';
import styles from './index.module.css';

const GITHUB = 'https://github.com/mizorewww/agent-loop-dsl';

// Copied from src/styles/*.ts
const STYLES: {id: string; code: string; caption: ReactNode}[] = [
  {
    id: 'codex',
    code: `export default agent({ remember: codexCompact({ threshold: 0.9 }) });`,
    caption: <Translate id="homepage.style.codex">到窗口 90% 时总结历史。</Translate>,
  },
  {
    id: 'swe-agent',
    code: `export default agent({ view: maskObservations({ keepLast: 5 }) });`,
    caption: <Translate id="homepage.style.sweAgent">只显示最近 5 个 tool 输出。</Translate>,
  },
  {
    id: 'plan-execute',
    code: `export default agent(() => {
  let current = "";
  return {
    init: plan((p) => (current = p)),
    view: [maskObservations({ keepLast: 8 }), showPlan(() => current)],
    remember: [piCompact(), reflectOnErrors(3)],
  };
});`,
    caption: <Translate id="homepage.style.planExecute">计划始终可见，并遮盖旧输出。</Translate>,
  },
];

const LINKS: {to: string; title: ReactNode; body: ReactNode}[] = [
  {
    to: '/docs/quickstart',
    title: <Translate id="homepage.link.quickstart.title">快速开始</Translate>,
    body: <Translate id="homepage.link.quickstart.body">在一个任务上运行内置 style。</Translate>,
  },
  {
    to: '/docs/guides/write-compaction',
    title: <Translate id="homepage.link.compaction.title">编写 compaction</Translate>,
    body: <Translate id="homepage.link.compaction.body">一个 Rewrite 函数，放进 view 或 remember。</Translate>,
  },
  {
    to: '/docs/changing-the-loop',
    title: <Translate id="homepage.link.loop.title">改写 loop</Translate>,
    body: <Translate id="homepage.link.loop.body">从改一个参数到写整个程序。</Translate>,
  },
];

function Styles(): ReactNode {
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
        message: '用几行 TypeScript 组合出 Codex、Claude Code、SWE-agent 式的 agent，并在相同条件下比较。',
      })}>
      <main className={styles.home}>
        <header className={styles.hero}>
          <Heading as="h1" className={styles.title}>
            <Translate id="homepage.hero.title" values={{br: <br />}}>{'把 agent loop{br}写成程序'}</Translate>
          </Heading>
          <p className={styles.lede}>
            <Translate id="homepage.hero.lede">用几行 TypeScript 组合出 Codex、Claude Code、SWE-agent 式的 agent，并在相同条件下比较。</Translate>
          </p>
          <div className={styles.ctas}>
            <Link className={clsx(styles.button, styles.buttonPrimary)} to="/docs/intro">
              <Translate id="homepage.cta.start">开始阅读</Translate>
            </Link>
            <Link className={clsx(styles.button, styles.buttonSecondary)} href={GITHUB}>
              GitHub
            </Link>
          </div>
          <Styles />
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
