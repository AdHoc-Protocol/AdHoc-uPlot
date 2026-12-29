import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// ES for bundlers and `require()` (Node 22.12+); `--mode iife`: a fully minified IIFE (global `uPlot`) for <script>
// tags, from its own entry
export default defineConfig(({ mode }) => ({
    build: {
        lib: {
            entry: resolve(import.meta.dirname, mode === 'iife' ? 'src/iife.ts' : 'src/index.ts'),
            name: 'uPlot',
            formats: [mode === 'iife' ? 'iife' : 'es'],
            fileName: (format) => format === 'es' ? 'adhoc-uplot.es.js' : 'adhoc-uplot.iife.min.js'
        },
        outDir: 'dist',
        emptyOutDir: false,
        sourcemap: true
    },
    server: {
        host: true,
        port: 5173,
        fs: {
            allow: ['.']
        }
    },
    test: {
        // the default `forks` pool loads vitest twice when the cwd's drive letter is lower case (d:\...):
        // "Cannot read properties of undefined (reading 'config')"
        pool: 'vmForks'
    }
}));
