import { defineConfig } from 'vite'

// JSX needs no plugin: the bundler reads this and there is no hot reload to support.
export default defineConfig({ esbuild: false, oxc: { jsx: { runtime: 'automatic' } }, build: { target: 'es2022', chunkSizeWarningLimit: 6000 } })
