import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  // Load .env variables so we can use them inside the config itself
  const env = loadEnv(mode, process.cwd(), '');

  // Proxy target: VITE_API_URL (without /api) or fallback to localhost:5000
  const backendTarget = env.VITE_API_URL || 'http://localhost:5000';

  return {
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icons/icon-192.png',
          'icons/icon-512.png',
          'icons/icon-512-maskable.png',
          'profile-stamp.png',
        ],
        manifest: {
          name: 'Stock Management System',
          short_name: 'StockYard',
          description: 'Profile Solutions stock, store, and job-order management',
          theme_color: '#1f5c52',
          background_color: '#f5f2eb',
          display: 'standalone',
          orientation: 'any',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: 'icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'icons/icon-512-maskable.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          // Precache the app shell; leave API traffic uncached (cross-origin Render backend)
          navigateFallback: '/index.html',
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
          runtimeCaching: [
            {
              // Google Fonts stylesheets
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-stylesheets',
                expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 },
              },
            },
            {
              // Google Fonts webfonts
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-webfonts',
                expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
    ],

    // ── Dev server ───────────────────────────────────────────────────────────
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: backendTarget,
          // changeOrigin: true,
          secure: false,
          configure: (proxy) => {
            proxy.on('error', (err) => {
              console.log('[proxy error]', err.message);
            });
          },
        },
      },
    },

    // ── Production build ─────────────────────────────────────────────────────
    build: {
      outDir: 'dist',
      sourcemap: false,        // disable sourcemaps in production for security
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          // Split vendor bundle so the app chunk stays small
          manualChunks: {
            react:  ['react', 'react-dom', 'react-router-dom'],
            xlsx:   ['xlsx'],
            axios:  ['axios'],
          },
        },
      },
    },

    // ── Preview server (vite preview after build) ────────────────────────────
    preview: {
      port: 4173,
      proxy: {
        '/api': {
          target: backendTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
  };
});
