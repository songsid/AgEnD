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
        { label: 'Setup guide for AI assistants', translations: { 'zh-TW': 'AI 助理設定指南' }, slug: 'docs/assistant-setup' },
        { label: 'Run an agent on Windows', translations: { 'zh-TW': '在 Windows 上執行 Agent' }, slug: 'docs/windows-runtime' },
        { label: 'Learning path', translations: { 'zh-TW': '學習路線' }, slug: 'docs/learning-path' },
        { label: 'Web Guide', translations: { 'zh-TW': '網頁使用說明' }, slug: 'docs/web-guide' },
        { label: 'Dashboard access', translations: { 'zh-TW': '儀表板的存取' }, slug: 'docs/dashboard-access' },
        { label: 'Settings guide', translations: { 'zh-TW': '設定指南' }, slug: 'docs/settings-guide' },
        { label: 'Updates and AI accounts', translations: { 'zh-TW': '更新與 AI 帳號' }, slug: 'docs/fleet-operations' },
        { label: 'Connect Claude Code', translations: { 'zh-TW': '連接 Claude Code' }, slug: 'docs/claude-credentials' },
        { label: 'Connect Muse', translations: { 'zh-TW': '連接 Muse' }, slug: 'docs/personal-assistant' },
        { label: 'Office', translations: { 'zh-TW': '辦公室' }, slug: 'docs/office' },
        { label: 'Set up and join a Hub (preview)', translations: { 'zh-TW': '設定與加入 Hub（預覽版）' }, slug: 'docs/hub-join' },
        { label: 'Share an agent (preview)', translations: { 'zh-TW': '分享 Agent（預覽版）' }, slug: 'docs/hub-sharing' },
        { label: 'Hub rooms and 1:1 chats (preview)', translations: { 'zh-TW': 'Hub 房間與一對一聊天（預覽版）' }, slug: 'docs/hub-rooms' },
        { label: 'Your own AI app in Hub rooms (preview)', translations: { 'zh-TW': '在 Hub 房間使用自己的 AI App（預覽版）' }, slug: 'docs/hub-ai-apps' },
        { label: 'Orca or herdr agent in a Hub room (preview)', translations: { 'zh-TW': '把 Orca 或 herdr Agent 接到 Hub 房間（預覽版）' }, slug: 'docs/hub-orca-bridge' },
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
