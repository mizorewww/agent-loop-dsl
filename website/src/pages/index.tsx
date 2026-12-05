import type {ReactNode} from 'react';
import Link from '@docusaurus/Link';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import styles from './index.module.css';

interface CardItem {
  title: string;
  description: string;
  to: string;
  cta: string;
}

const CARDS: CardItem[] = [
  {
    title: '简介',
    description:
      '为什么需要把 agent loop 与 context compaction 统一到同一个程序空间：剥离 prompt 与工具干扰，在相同基座上做控制变量对比、组合与搜索。',
    to: '/docs/intro',
    cta: '阅读简介 →',
  },
  {
    title: '设计逻辑与取舍',
    description:
      '为什么放弃 JSON-AST 与 5-slot 配置而采用完整 TypeScript；如何用 IO capability + fuel 替代静态终止证明，并通过确定性重放做反事实评估。',
    to: '/docs/design',
    cta: '查看设计决策 →',
  },
  {
    title: '编写自己的 Style',
    description:
      '使用 defineCompaction 与 compaction 词表（splitByTokens、mask、summarize、askInContext 等）编写新策略，或通过 --program 直接运行自定义程序。',
    to: '/docs/writing-styles',
    cta: '开始编写 Style →',
  },
];

export default function Home(): ReactNode {
  const {siteConfig} = useDocusaurusContext();
  return (
    <Layout
      title={siteConfig.title}
      description="TypeScript DSL for composable agent loops and context compaction built on pi-sdk">
      <header className={styles.heroBanner}>
        <div className="container">
          <div className={styles.heroInner}>
            <Heading as="h1" className={styles.heroTitle}>
              {siteConfig.title}
            </Heading>
            <p className={styles.heroSubtitle}>
              基于 <code>pi-sdk</code> 的小型 TypeScript DSL，将 coding agent 的控制流与上下文压缩（context compaction）统一表达为可组合程序。同一套原语可表达{' '}
              <code>pi</code>、<code>codex</code>、<code>claude-code</code>、<code>swe-agent</code>、<code>gemini-cli</code>、<code>openhands</code> 与{' '}
              <code>plan-execute</code>。
            </p>
            <pre className={styles.codePreview}>
              <code>{`// src/styles/codex.ts
export default agent({ remember: codexCompact({ threshold: 0.9 }) });

// src/styles/swe-agent.ts
export default agent({ view: maskObservations({ keepLast: 5 }) });`}</code>
            </pre>
            <div className={styles.buttons}>
              <Link className="button button--primary button--md" to="/docs/intro">
                阅读文档
              </Link>
              <Link className="button button--secondary button--md" to="/docs/design">
                设计逻辑与取舍
              </Link>
            </div>
          </div>
        </div>
      </header>
      <main className={styles.features}>
        <div className="container">
          <div className={styles.cardGrid}>
            {CARDS.map((card) => (
              <Link key={card.to} to={card.to} className={styles.card}>
                <div>
                  <Heading as="h2" className={styles.cardTitle}>
                    {card.title}
                  </Heading>
                  <p className={styles.cardBody}>{card.description}</p>
                </div>
                <span className={styles.cardLink}>{card.cta}</span>
              </Link>
            ))}
          </div>
        </div>
      </main>
    </Layout>
  );
}
