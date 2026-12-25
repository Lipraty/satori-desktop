import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'node24',
    rolldownOptions: { platform: 'node' },
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: () => 'main.mjs' },
  },
})
