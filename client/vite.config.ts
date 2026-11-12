import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: { port: 5174, proxy: { '/api': 'http://127.0.0.1:3101' } },
  // The page loads from the computer itself (or once over Tailscale, then from the phone's cache), so one large script is fine:
  // no need for Vite's warning about files over 500 kB.
  build: { chunkSizeWarningLimit: 2000 },
})
