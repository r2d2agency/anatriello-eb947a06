import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig(() => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(),
    VitePWA({
      // autoUpdate: o service worker baixa a nova versão e assume sozinho.
      // Com "prompt" ele só ativava quando alguém chamasse updateSW() — e
      // ninguém chama (não há registro do virtual module). Resultado: o tablet
      // instalado continuava executando um bundle antigo para sempre, e correções
      // publicadas nunca chegavam ao dispositivo.
      registerType: "autoUpdate",
      includeAssets: ["favicon.ico", "apple-touch-icon.png", "masked-icon.svg"],
      workbox: {
        // Força limpeza de caches antigos ao publicar nova versão, evitando
        // que o tablet continue executando bundle/CSS desatualizados.
        // Links públicos (cliente sem login) sempre buscam a versão nova no servidor, nunca a cópia guardada
        navigateFallbackDenylist: [/^\/api\//, /^\/uploads\//, /^\/~oauth/, /^\/t\//, /^\/f\//, /^\/proposta\//, /^\/assinar\//, /^\/verificar\//],
        // Avisos de mensagem com o aplicativo fechado
        importScripts: ['/push-sw.js?version=2026-12-15'],
        cleanupOutdatedCaches: true,
        // 32 MB: cobre os modelos do face-api.js (SSD MobileNet + landmarks +
        // reconhecimento) caso entrem no precache, além dos assets do app.
        maximumFileSizeToCacheInBytes: 32 * 1024 * 1024,
        // version.json must always come from the server. Precaching it can make
        // an old service worker hide a newly published release indefinitely.
        globIgnores: ["**/version.json"],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname === "/version.json",
            handler: "NetworkOnly",
          },
          {
            urlPattern: /cdn\.jsdelivr\.net\/npm\/@vladmandic\/face-api\/model\//,
            handler: "CacheFirst",
            options: {
              cacheName: "face-models",
              expiration: { maxEntries: 50, maxAgeSeconds: 60 * 60 * 24 * 365 },
            },
          },
        ],
      },
      manifest: {
        name: "Anatriello Gestão",
        short_name: "Anatriello",
        description: "Plataforma corporativa Anatriello — gestão, RH e colaboradores.",
        theme_color: "#f59e0b",
        background_color: "#faf4e8",
        display: "standalone",
        icons: [
          { src: "/icons/pwa-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/pwa-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
}));
