import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'node24',
    rolldownOptions: { platform: 'node' },
    lib: { entry: 'src/main.mjs', formats: ['es'], fileName: () => 'main.mjs' },
  },
})
