// Builds the demos into site/ as static pages: node scripts/site.mjs
// .github/workflows/pages.yml publishes that directory to GitHub Pages.
import { cpSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'vite';

const root  = resolve( import.meta.dirname, '..' );
const out   = join( root, 'site' );
const pages = [ 'index.html', 'bench/uPlot.html', ...readdirSync( join( root, 'demos' ) ).filter( f => f.endsWith( '.html' ) ).map( f => `demos/${ f }` ) ];

// relative base: the site is served from a sub-path
await build( { root, configFile: false, base: './', logLevel: 'warn', build: { outDir: out, emptyOutDir: true, target: 'esnext', rolldownOptions: { input: pages.map( p => join( root, p ) ) } } } );

// read by fetch(), so the bundler doesn't see them
for( const f of [ 'demos/data', 'bench/data.json' ] ) cpSync( join( root, f ), join( out, f ), { recursive: true } );
