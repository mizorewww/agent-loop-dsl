import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const config: Config = {
  title: 'agent-loop-dsl',
  tagline: '用小型 TypeScript 程序表达编程智能体循环与上下文压缩',
  favicon: 'img/logo.svg',

  future: {
    v4: true,
  },

  url: 'https://mizorewww.github.io',
  baseUrl: '/agent-loop-dsl/',

  organizationName: 'mizorewww',
  projectName: 'agent-loop-dsl',

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',

  markdown: {
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  themes: ['@docusaurus/theme-mermaid'],

  i18n: {
    defaultLocale: 'zh-Hans',
    locales: ['zh-Hans', 'en'],
    localeConfigs: {
      'zh-Hans': {
        label: '简体中文',
        htmlLang: 'zh-Hans',
      },
      en: {
        label: 'English',
        htmlLang: 'en-US',
      },
    },
  },

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          editUrl: 'https://github.com/mizorewww/agent-loop-dsl/tree/main/website/',
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    colorMode: {
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'agent-loop-dsl',
      logo: {
        alt: 'agent-loop-dsl logo',
        src: 'img/logo.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docsSidebar',
          position: 'left',
          label: '文档',
        },
        {
          to: '/docs/styles',
          label: '内置风格',
          position: 'left',
        },
        {
          to: '/docs/changing-the-loop',
          label: '改写循环',
          position: 'left',
        },
        {
          to: '/docs/theory',
          label: '理论边界',
          position: 'left',
        },
        {
          type: 'localeDropdown',
          position: 'right',
        },
        {
          href: 'https://github.com/mizorewww/agent-loop-dsl',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: '入门与概念',
          items: [
            {label: '项目简介', to: '/docs/intro'},
            {label: '核心概念与循环结构', to: '/docs/concepts'},
          ],
        },
        {
          title: '风格与工具',
          items: [
            {label: '内置风格与压缩算子', to: '/docs/styles'},
            {label: '代码模式', to: '/docs/codemode'},
            {label: '四个层次改写循环', to: '/docs/changing-the-loop'},
          ],
        },
        {
          title: '理论与实验',
          items: [
            {label: '理论边界', to: '/docs/theory'},
            {label: '运行、日志与评测实验', to: '/docs/running-and-experiments'},
            {label: '相关工作', to: '/docs/related-work'},
            {label: 'GitHub 仓库', href: 'https://github.com/mizorewww/agent-loop-dsl'},
          ],
        },
      ],
      copyright: 'agent-loop-dsl documentation',
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'json', 'python', 'typescript', 'yaml'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
