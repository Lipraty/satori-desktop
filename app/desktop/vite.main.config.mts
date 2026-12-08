import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    target: 'node24',
    lib: { entry: 'src/main.ts', formats: ['es'], fileName: () => 'main.mjs' },
  },
})
