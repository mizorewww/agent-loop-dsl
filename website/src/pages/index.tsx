import type {ReactNode} from 'react';
import Link from '@docusaurus/Link';
import Translate, {translate} from '@docusaurus/Translate';
import useDocusaurusContext from '@docusaurus/useDocusaurusContext';
import Layout from '@theme/Layout';
import Heading from '@theme/Heading';

import styles from './index.module.css';

interface CardItem {
  title: ReactNode;
  description: ReactNode;
  to: string;
  cta: ReactNode;
}

const CARDS: CardItem[] = [
  {
    title: (
      <Translate id="homepage.card.concepts.title">
        核心概念与循环结构
      </Translate>
    ),
    description: (
      <Translate id="homepage.card.concepts.desc">
        介绍外部调用接口 IO，以及主循环里的 view、think、act、stop、remember 五个步骤。同时说明临时筛选消息与永久改写历史这两种做法的区别。
      </Translate>
    ),
    to: '/docs/concepts',
    cta: <Translate id="homepage.card.concepts.cta">阅读核心概念</Translate>,
  },
  {
    title: (
      <Translate id="homepage.card.styles.title">
        内置风格与压缩算子
      </Translate>
    ),
    description: (
      <Translate id="homepage.card.styles.desc">
        对比 pi、Codex、Claude Code、Gemini CLI、SWE-agent 和 plan-execute 等八种内置风格。每种风格都在相同的模型与工具之上采用不同的历史压缩方式。
      </Translate>
    ),
    to: '/docs/styles',
    cta: <Translate id="homepage.card.styles.cta">查看内置风格</Translate>,
  },
  {
    title: (
      <Translate id="homepage.card.custom.title">
        四个层次改写循环
      </Translate>
    ),
    description: (
      <Translate id="homepage.card.custom.desc">
        从调整阈值参数和替换单个步骤开始，逐步加入跨轮次验证状态。你也可以直接编写多阶段 TypeScript 程序来调度子智能体。
      </Translate>
    ),
    to: '/docs/changing-the-loop',
    cta: <Translate id="homepage.card.custom.cta">查看代码示例</Translate>,
  },
  {
    title: (
      <Translate id="homepage.card.theory.title">
        理论边界与压缩契约
      </Translate>
    ),
    description: (
      <Translate id="homepage.card.theory.desc">
        解释为什么仅靠静态分析无法证明智能体循环一定会停机。同时介绍宿主侧运行时预算，以及用来限制压缩后上下文长度的 bounded 函数。
      </Translate>
    ),
    to: '/docs/theory',
    cta: <Translate id="homepage.card.theory.cta">阅读理论边界</Translate>,
  },
];

export default function Home(): ReactNode {
  const {siteConfig} = useDocusaurusContext();
  return (
    <Layout
      title={siteConfig.title}
      description={translate({
        id: 'homepage.meta.description',
        message: '用小型 TypeScript 函数表达、对比与改写编程智能体循环和上下文压缩',
      })}>
      <header className={styles.heroBanner}>
        <div className="container">
          <div className={styles.heroInner}>
            <Heading as="h1" className={styles.heroTitle}>
              {siteConfig.title}
            </Heading>
            <p className={styles.heroSubtitle}>
              <Translate id="homepage.hero.subtitle">
                agent-loop-dsl 是一个小型 TypeScript 库，底层调用开源工具包 pi-sdk 访问语言模型。它把模型请求、默认提示词以及 bash、read、edit、write 四个工具固定下来。你可以在同一套底座上用普通函数编写智能体的主循环和历史压缩规则。
              </Translate>
            </p>
            <pre className={styles.codePreview}>
              <code>{`// src/styles/codex.ts
export default agent({ remember: codexCompact({ threshold: 0.9 }) });

// src/styles/swe-agent.ts
export default agent({ view: maskObservations({ keepLast: 5 }) });`}</code>
            </pre>
            <div className={styles.buttons}>
              <Link className="button button--primary button--md" to="/docs/intro">
                <Translate id="homepage.hero.primaryButton">开始阅读</Translate>
              </Link>
              <Link className="button button--secondary button--md" to="/docs/changing-the-loop">
                <Translate id="homepage.hero.secondaryButton">四个层次改写循环</Translate>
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
