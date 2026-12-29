// Renders the README images from scripts/screenshots.html into docs/img: node scripts/screenshots.mjs [scene...]
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root   = fileURLToPath( new URL( '..', import.meta.url ) );
const scenes = process.argv.length > 2 ? process.argv.slice( 2 ) : [ 'dashboard', 'million', 'themes', 'lanes' ];

mkdirSync( root + 'docs/img', { recursive: true } );

const server  = await createServer( { root, server: { port: 0 }, logLevel: 'error' } );
await server.listen();
const browser = await chromium.launch();

for( const scene of scenes ){
    const page = await browser.newPage( { viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1.5, locale: 'en-US' } );
    page.on( 'pageerror', e => { throw e; } );
    await page.goto( `${ server.resolvedUrls.local[0] }scripts/screenshots.html?scene=${ scene }` );
    await page.waitForFunction( () => window.ready, undefined, { timeout: 60_000 } );
    await page.locator( '#shot' ).screenshot( { path: `${ root }docs/img/${ scene }.png` } );
    await page.close();
    console.log( 'docs/img/' + scene + '.png' );
}

await browser.close();
await server.close();
