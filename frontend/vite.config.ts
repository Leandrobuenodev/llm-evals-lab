import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const proxy = {
  '/api': {
    target: process.env.LAB_API_URL || 'http://127.0.0.1:8001',
    rewrite: (path: string) => path.replace(/^\/api(?=\/)/, ''),
  },
}

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5174, strictPort: true, proxy },
  preview: { host: '127.0.0.1', proxy },
})
