import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    {
      type: 'category',
      label: '快速入门',
      collapsed: false,
      items: ['intro', 'research-philosophy', 'quickstart', 'foundations'],
    },
    {
      type: 'category',
      label: '使用指南',
      collapsed: false,
      items: [
        'guides/context-study',
        'guides/choose-and-combine-styles',
        'guides/write-compaction',
        'changing-the-loop',
        'guides/bounded',
        'codemode',
        'guides/record-and-replay',
        'guides/harbor',
      ],
    },
    {
      type: 'category',
      label: '概念与内置 Style',
      collapsed: false,
      items: ['concepts', 'styles'],
    },
    {
      type: 'category',
      label: 'API 参考',
      collapsed: false,
      items: [
        'reference/agent-and-core',
        'reference/steps-and-helpers',
        'reference/cli-and-logs',
      ],
    },
    {
      type: 'category',
      label: '研究与背景',
      collapsed: false,
      items: ['theory', 'running-and-experiments', 'related-work'],
    },
  ],
};

export default sidebars;
