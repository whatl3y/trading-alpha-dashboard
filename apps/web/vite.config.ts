import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const api = 'http://127.0.0.1:' + (process.env.API_PORT || '4100')

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/v1': api },
  },
  preview: {
    proxy: { '/v1': api },
  },
})
