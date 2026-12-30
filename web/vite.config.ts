import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'logo.svg', 'pwa-192x192.svg', 'pwa-512x512.svg', 'maskable-icon-512x512.svg'],
      manifest: {
        name: '阅读',
        short_name: '阅读',
        description: 'Legado 现代化 Web 阅读器与服务端',
        theme_color: '#121820',
        background_color: '#121820',
        display: 'standalone',
        orientation: 'any',
        scope: '/',
        start_url: '/',
        icons: [
          {
            src: '/pwa-192x192.svg',
            sizes: '192x192',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/pwa-512x512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/maskable-icon-512x512.svg',
            sizes: '512x512',
            type: 'image/svg+xml',
            purpose: 'maskable',
          },
          {
            src: '/logo.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
          {
            src: '/favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any',
          },
        ],
        shortcuts: [
          {
            name: '我的书架',
            short_name: '书架',
            url: '/',
            icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
          },
          {
            name: '书源管理',
            short_name: '书源',
            url: '/#sources',
            icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
          },
          {
            name: '替换净化',
            short_name: '净化',
            url: '/#rules',
            icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }],
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff,woff2,ttf}'],
        // 完整字库按阅读器选项加载，不随应用壳预下载。
        globIgnores: ['**/node_modules/**/*', 'fonts/**'],
        navigateFallback: '/index.html',
        // ⚠️ `/simple/`（墨水屏版）与 `/kindle` 是**独立的静态多页应用**，绝不能被 SPA 的 navigateFallback 接管：
        // 否则这台浏览器只要访问过一次桌面版（SW 装好并控制页面），带 `simple` 的地址就会被回退成
        // 缓存里的桌面 index.html —— 用户看到的就是「URL 是 simple、界面却是电脑版」（实测复现）。
        // 运行期还有一层自救守卫（针对已被旧 SW 劫持的浏览器）：`web/src/simpleEntry.ts`。
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/simple(\/|$)/,
          /^\/kindle(\/|$)/,
          /^\/fonts\//,
        ],
        runtimeCaching: [
          {
            // ⚠️ 必须用**函数**匹配 `url.pathname`，不能用 `/^\/api\//` 这种 RegExp：
            // Workbox 的 RegExp 是拿**完整 URL**（`http://host/api/...`）去 match 的，
            // 带 `^/` 锚点的模式**永远匹配不上** ⇒ 规则形同虚设。
            // 实测（真实源 + 真实浏览器）：三条运行时规则全都一条缓存都没写进去，
            // 而 sw.js 里规则明明在 —— 这正是 AGENTS.md 的"死配置"家族：不报错、不命中、没人发现。
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/tts/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/video/'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/search/stream'),
            handler: 'NetworkOnly',
          },
          {
            // 封面接口的真实路径是 /api/covers/<sha256>（见 Routes.kt 的 route("/api") + get("/covers/{key}")）。
            // 此处原先写的是 /api/book/cover —— **该路由不存在**，属于永不命中的死配置，
            // 导致封面既没被缓存、也没被显式排除，语义完全落空（SESSION-027 一并修正）。
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/covers/'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'legado-covers',
              expiration: {
                maxEntries: 300,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: ({ url }: { url: URL }) =>
              url.pathname.startsWith('/api/shelf') || url.pathname.startsWith('/api/book/toc'),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'legado-meta-api',
              networkTimeoutSeconds: 3,
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 7 * 24 * 60 * 60,
              },
            },
          },
          {
            /**
             * 漫画图片（方案 E · P3）。
             *
             * ⚠️ **必须与 `Routes.kt` 里真实注册的直出路由逐字对齐**：真实路径是
             * `route("/api")` + `get("/images/{key}")` ⇒ `/api/images/<sha256>`。
             * 方案 E 原稿写的是 `/api/books/images/...`（那是还没落地的"定位 URL"形态），
             * 照着抄会得到一条**永不命中的死配置**——封面就栽过一次（SESSION-027）。
             *
             * 用 `CacheFirst` 是安全的：图片按内容寻址（key = 字节哈希），内容变了 key 必变，
             * 而且服务端已经声明 `immutable` 长缓存。
             */
            urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/images/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'legado-manga',
              expiration: {
                maxEntries: 3000,
                maxAgeSeconds: 180 * 24 * 60 * 60,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            /**
             * 有声书音频直出（方案 G2 · P3）。
             *
             * ⚠️ **必须与 `Routes.kt` 里真实注册的路由逐字对齐**：真实路径是
             * `route("/api")` + `get("/audio/{key}")`，key 是 64 位小写 hex（sha256）。
             * 写成 `/api/books/audio/...`（那是**清单**接口，是 POST）就会得到一条永不命中的死配置。
             *
             * ⚠️ 这里**刻意用精确正则**而不是 `startsWith('/api/audio/')`：
             * `/api/audio/cache/stats`（GET，缓存统计）与 `/api/audio/cache/...`（pin/清理）
             * 都以同一前缀开头 —— 用前缀匹配会把**统计接口**也塞进 CacheFirst，
             * 于是缓存水位永远停在第一次的结果（点"清理"后界面纹丝不动）。
             * 只认 64 位 hex 的那一刻就是音频字节本身。
             *
             * `CacheFirst` 对音频是安全的：key 是 URL 派生的稳定哈希，同一 key 的内容在我们
             * 这一层不会变，且服务端已声明 `immutable`。**这也是"断网可听已缓存章"的落点**。
             */
            urlPattern: ({ url }: { url: URL }) => /^\/api\/audio\/[0-9a-f]{64}$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'legado-audio',
              // 音频是 10~60 MiB/章的大字节 ⇒ 条数与总时长都要收紧，避免把用户磁盘吃光
              expiration: {
                maxEntries: 400,
                maxAgeSeconds: 90 * 24 * 60 * 60,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:8080' } },
})

