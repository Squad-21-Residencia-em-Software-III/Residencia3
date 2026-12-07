/// <reference types="vitest/config" />

import { build, defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

const ARQUIVO_TEMA_INICIAL = 'assets/tema-inicial.js'

function temaAntesDaPintura(): Plugin {
  async function compilar() {
    const resultado = await build({
      configFile: false,
      publicDir: false,
      logLevel: 'warn',
      build: {
        write: false,
        lib: { entry: 'src/tema-inicial.ts', name: 'TemaInicial', formats: ['iife'] },
      },
    })
    const bundle = Array.isArray(resultado) ? resultado[0] : resultado
    if (!('output' in bundle) || bundle.output[0]?.type !== 'chunk') {
      throw new Error('Falha ao compilar a inicialização do tema')
    }
    return bundle.output[0].code
  }

  return {
    name: 'tema-antes-da-pintura',
    configureServer(server) {
      server.middlewares.use('/' + ARQUIVO_TEMA_INICIAL, async (_req, res, next) => {
        try {
          const codigo = await compilar()
          res.setHeader('Content-Type', 'text/javascript')
          res.end(codigo)
        } catch (erro) {
          next(erro)
        }
      })
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: ARQUIVO_TEMA_INICIAL, source: await compilar() })
    },
    transformIndexHtml: {
      order: 'post',
      handler: () => [{
        tag: 'script',
        attrs: { src: '/' + ARQUIVO_TEMA_INICIAL, blocking: 'render' },
        injectTo: 'head',
      }],
    },
  }
}

export default defineConfig({
  plugins: [
    temaAntesDaPintura(),
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'prompt',
      includeAssets: [
        'assets/FSPH_PIN.png',
        'assets/apple-touch-icon.png',
        'assets/icon.png',
        'assets/pwa-badge-72x72.png',
      ],
      manifest: {
        name: 'Gestão da Frota - FSPH',
        short_name: 'Frota FSPH',
        description: 'Sistema de Gestão de Frota e Transportes da Fundação Parreira Horta',
        theme_color: '#1554b8',
        background_color: '#f4f6f8',
        display: 'standalone',
        lang: 'pt-BR',
        start_url: '/',
        scope: '/',
        icons: [
          {
            src: '/assets/pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/assets/pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/assets/pwa-512x512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,ico,woff2}'],
      },
    }),
  ],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})
