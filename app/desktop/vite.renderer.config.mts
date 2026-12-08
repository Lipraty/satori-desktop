import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [vue()],
  resolve: { dedupe: ['vue', 'cordis'] },
  optimizeDeps: {
    include: ['vue', 'cordis'],
    // Workspace components and SFCs must use the same framework instances.
    exclude: ['@satoriapp/core', '@satoriapp/electron/renderer', '@satoriapp/ui'],
  },
})
