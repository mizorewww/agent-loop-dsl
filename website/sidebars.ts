import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  docsSidebar: [
    {
      type: 'category',
      label: '入门与概念',
      collapsed: false,
      items: ['intro', 'concepts'],
    },
    {
      type: 'category',
      label: '风格与工具',
      collapsed: false,
      items: ['styles', 'codemode', 'changing-the-loop'],
    },
    {
      type: 'category',
      label: '理论、评测与背景',
      collapsed: false,
      items: ['theory', 'running-and-experiments', 'related-work'],
    },
  ],
};

export default sidebars;
