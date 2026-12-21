import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';
import starlight from '@astrojs/starlight';

export default defineConfig({
  vite: {
    plugins: [tailwindcss()],
  },
  site: 'https://songsid.github.io',
  base: '/AgEnD',
  integrations: [
    starlight({
      title: 'AgEnD Docs',
      favicon: '/favicon.svg',
      logo: { src: './src/assets/logo.svg', alt: 'AgEnD' },
      head: [
        { tag: 'link', attrs: { rel: 'alternate icon', type: 'image/x-icon', href: '/AgEnD/favicon.ico' } },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/AgEnD/apple-touch-icon.png' } },
      ],
      defaultLocale: 'root',
      locales: {
        root: { label: 'English', lang: 'en' },
        'zh-tw': { label: '繁體中文', lang: 'zh-TW' },
      },
      sidebar: [
        { label: "What's new in 2.5", translations: { 'zh-TW': '2.5 更新重點' }, slug: 'docs/whats-new' },
        { label: "What's new in 2.4", translations: { 'zh-TW': '2.4 更新重點' }, slug: 'docs/whats-new-2-4' },
        { label: "What's new in 2.3", translations: { 'zh-TW': '2.3 更新重點' }, slug: 'docs/whats-new-2-3' },
        { label: "What's new in 2.2", translations: { 'zh-TW': '2.2 更新重點' }, slug: 'docs/whats-new-2-2' },
        { label: 'Getting Started', slug: 'docs/getting-started' },
        { label: 'Learning path', translations: { 'zh-TW': '學習路線' }, slug: 'docs/learning-path' },
        { label: 'Web Guide', translations: { 'zh-TW': '網頁使用說明' }, slug: 'docs/web-guide' },
        { label: 'Settings guide', translations: { 'zh-TW': '設定指南' }, slug: 'docs/settings-guide' },
        { label: 'Office', translations: { 'zh-TW': '辦公室' }, slug: 'docs/office' },
        { label: 'Set up and join a Hub (preview)', translations: { 'zh-TW': '設定與加入 Hub（預覽版）' }, slug: 'docs/hub-join' },
        { label: 'Hub Group Permissions (preview)', translations: { 'zh-TW': 'Hub 群組權限（預覽版）' }, slug: 'docs/hub-group-permissions' },
        { label: 'Docker', slug: 'docs/docker' },
        { label: 'Use Cases', translations: { 'zh-TW': '使用情境' }, slug: 'docs/use-cases' },
        { label: 'Features', slug: 'docs/features' },
        { label: 'CLI Reference', slug: 'docs/cli' },
        { label: 'Configuration', slug: 'docs/configuration' },
      ],
      disable404Route: true,
    }),
  ],
});
