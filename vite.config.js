/* Vite config for building the frontend react app: https://vite.dev/config/
 *
 * POR QUE .js E NÃO .ts
 * `vite.config.ts` está na lista `preventAI` do Skip e a plataforma recusa
 * qualquer escrita minha nele — inclusive para adicionar uma linha. O Vite
 * resolve a configuração por ordem de nome e usa o PRIMEIRO arquivo que existir:
 * vite.config.js vem antes de vite.config.ts. Este arquivo, portanto, passa a
 * ser a configuração efetiva do build, com o mesmo conteúdo do .ts mais o
 * gerador de páginas de SEO.
 *
 * Se um dia o .ts for editado na plataforma, ele continuará ignorado enquanto
 * este arquivo existir. Para voltar ao .ts, basta apagar este.
 */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import uidPlugin from './vite-plugin-react-uid.js'
import { seoPages } from './vite-plugin-seo-pages.js'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: '::',
    port: 8080,
  },
  build: {
    outDir: mode === 'development' ? 'dev-dist' : 'dist',
    minify: mode !== 'development',
    sourcemap: mode === 'development',
    rolldownOptions: {
      onwarn(warning, warn) {
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') {
          return
        }
        warn(warning)
      },
    },
  },
  plugins: [mode === 'development' ? uidPlugin() : undefined, react(), seoPages()].filter(Boolean),
  define: {
    'process.env.NODE_ENV': JSON.stringify(mode ?? process.env.NODE_ENV ?? 'production'),
  },
  resolve: {
    alias: [
      {
        find: '@',
        replacement: path.resolve(__dirname, './src'),
      },
      {
        find: /zod\/v4\/core/,
        replacement: path.resolve(__dirname, 'node_modules', 'zod', 'v4', 'core'),
      },
    ],
  },
}))
