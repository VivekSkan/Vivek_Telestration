import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// GitHub Pages serves a project site from /<repo-name>/.
// If your repo has a different name, set BASE_PATH (e.g. BASE_PATH=/my-repo/ npm run build).
const base = process.env.BASE_PATH ?? '/Vivek_Telestrations/';

export default defineConfig({
  base: '/Vivek_Telestrations/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.png', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'Vivek_Telestrations',
        short_name: 'Telestrations',
        description: 'Pass-and-play draw-and-guess party game. Works offline.',
        theme_color: '#064ac4',
        background_color: '#064ac4',
        display: 'standalone',
        orientation: 'any',
        start_url: base,
        scope: base,
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
        navigateFallback: `${base}index.html`,
      },
    }),
  ],
  test: { environment: 'node' },
});
