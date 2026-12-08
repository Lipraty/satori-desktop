import { defineConfig } from 'vite'

// Forge's preload target emits one CJS bundle, which can run in a sandbox.
export default defineConfig({ build: { target: 'node24' } })
