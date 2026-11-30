import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/lets-play-chess/',
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
})
