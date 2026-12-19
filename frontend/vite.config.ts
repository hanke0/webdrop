import type { EventEmitter } from 'node:events'
import type { ClientRequest, IncomingMessage } from 'node:http'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import generateFile from 'vite-plugin-generate-file'
import tailwindcss from '@tailwindcss/vite'

/** Rust backend for the dev proxy: `WEBDROP_BACKEND_URL`, else `127.0.0.1:$PORT` (default 10234). */
function backendUrl(): string {
  const explicit = process.env.WEBDROP_BACKEND_URL?.trim()
  if (explicit) {
    return explicit
  }
  const port = process.env.PORT?.trim()
  return `http://127.0.0.1:${port && /^\d+$/.test(port) ? port : '10234'}`
}

/** So the backend sees each browser's IP (subnet room), not 127.0.0.1 from the proxy hop. */
function forwardClientIp(proxy: EventEmitter) {
  proxy.on('proxyReq', (proxyReq: ClientRequest, req: IncomingMessage) => {
    const ip = req.socket?.remoteAddress
    if (ip) {
      proxyReq.setHeader('X-Forwarded-For', ip)
    }
  })
}

const manifest = {
  short_name: 'WebDrop',
  name: 'Web Drop',
  icons: [
    {
      src: 'favicon.ico',
      sizes: '64x64 32x32 24x24 16x16',
      type: 'image/x-icon',
    },
    {
      src: 'logo192.png',
      type: 'image/png',
      sizes: '192x192',
    },
    {
      src: 'logo512.png',
      type: 'image/png',
      sizes: '512x512',
    },
  ],
  start_url: '/',
  display: 'minimal-ui',
}

export default defineConfig({
  base: '/',
  server: {
    proxy: {
      '/api': {
        target: backendUrl(),
        changeOrigin: true,
        ws: true,
        configure: forwardClientIp,
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    generateFile({ output: './manifest.json', data: manifest }),
  ],
})
