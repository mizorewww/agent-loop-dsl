import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const config: Config = {
  title: 'agent-loop-dsl',
  tagline: '将 agent loop 与 context compaction 表达为可组合的 TypeScript 程序',
  favicon: 'img/logo.svg',

  future: {
    v4: true,
  },

  url: 'https://mizorewww.github.io',
  baseUrl: '/agent-loop-dsl/',

  organizationName: 'mizorewww',
  projectName: 'agent-loop-dsl',

  onBrokenLinks: 'throw',

  markdown: {
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  themes: ['@docusaurus/theme-mermaid'],

  i18n: {
    defaultLocale: 'zh-Hans',
    locales: ['zh-Hans'],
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
          to: '/docs/design',
          label: '设计逻辑',
          position: 'left',
        },
        {
          to: '/docs/compaction-styles',
          label: 'Compaction Styles',
          position: 'left',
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
          title: '核心文档',
          items: [
            {label: '简介', to: '/docs/intro'},
            {label: '核心概念', to: '/docs/concepts'},
            {label: '设计逻辑与取舍', to: '/docs/design'},
          ],
        },
        {
          title: '实现与实验',
          items: [
            {label: 'Compaction Styles', to: '/docs/compaction-styles'},
            {label: '编写自己的 Style', to: '/docs/writing-styles'},
            {label: '运行与实验', to: '/docs/experiments'},
          ],
        },
        {
          title: '背景与工程',
          items: [
            {label: '相关工作', to: '/docs/related-work'},
            {label: '开发过程', to: '/docs/development'},
            {label: 'GitHub 仓库', href: 'https://github.com/mizorewww/agent-loop-dsl'},
          ],
        },
      ],
      copyright: `agent-loop-dsl · Built with Docusaurus.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'json', 'python', 'rust', 'yaml'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
