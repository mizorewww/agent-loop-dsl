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
        了解 IO 能力边界、五个循环角色（view、think、act、stop、remember），以及为什么同一个 Rewrite 函数放在不同位置会产生投影或改写两种效果。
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
        查看 pi、Codex、Claude Code、Gemini CLI、SWE-agent、plan-execute 以及两种代码模式变体如何在同一套模型与工具底座上管理上下文。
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
        从调整单行参数、替换单个角色、引入跨轮次验证状态，一直到直接编写调度子智能体的完整 TypeScript 程序。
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
        说明为什么静态终止判定不可行、如何用宿主侧守卫与可受控性代替死板步数上限，以及如何通过 bounded 组合子保证压缩后的窗口上界。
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
        message: '基于 pi-sdk 的小型 TypeScript 库，用可组合程序表达编程智能体循环与上下文压缩',
      })}>
      <header className={styles.heroBanner}>
        <div className="container">
          <div className={styles.heroInner}>
            <Heading as="h1" className={styles.heroTitle}>
              {siteConfig.title}
            </Heading>
            <p className={styles.heroSubtitle}>
              <Translate id="homepage.hero.subtitle">
                agent-loop-dsl 是一个建立在 pi-sdk 之上的小型 TypeScript 库。它固定底层的模型调用、系统提示词与四个基础编程工具，让你在统一底座上用普通函数表达、对比和改写智能体的主循环与上下文压缩策略。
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
