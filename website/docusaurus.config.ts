import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const config: Config = {
  title: 'agent-loop-dsl',
  tagline: '把 agent loop 与 context compaction 写成可组合的 TypeScript 程序',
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
          to: '/docs/quickstart',
          label: '快速开始',
          position: 'left',
        },
        {
          to: '/docs/styles',
          label: '内置 Style',
          position: 'left',
        },
        {
          to: '/docs/reference/agent-and-core',
          label: 'API 参考',
          position: 'left',
        },
        {
          to: '/docs/theory',
          label: '研究',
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
          title: '快速入门',
          items: [
            {label: '简介', to: '/docs/intro'},
            {label: '快速开始', to: '/docs/quickstart'},
            {label: '核心概念', to: '/docs/concepts'},
          ],
        },
        {
          title: '使用指南',
          items: [
            {label: '编写自定义 Compaction', to: '/docs/guides/write-compaction'},
            {label: '改写 Loop', to: '/docs/changing-the-loop'},
            {label: '使用 Code Mode', to: '/docs/codemode'},
            {label: '录制与回放运行', to: '/docs/guides/record-and-replay'},
          ],
        },
        {
          title: '参考与研究',
          items: [
            {label: '内置 Style', to: '/docs/styles'},
            {label: 'API 参考', to: '/docs/reference/agent-and-core'},
            {label: '理论边界与契约', to: '/docs/theory'},
            {label: '实验设计与进展', to: '/docs/running-and-experiments'},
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
