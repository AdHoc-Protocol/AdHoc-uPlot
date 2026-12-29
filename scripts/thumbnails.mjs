// Takes the card pictures of demos/index.html into demos/thumbs/: node scripts/thumbnails.mjs [name...]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root  = resolve( import.meta.dirname, '..' );
const out   = join( root, 'demos', 'thumbs' );
const only  = process.argv.slice( 2 );
const links = [ ...readFileSync( join( root, 'demos', 'index.html' ), 'utf8' ).matchAll( /<a[^>]* href="((?:\.\.\/bench\/)?[\w-]+\.html)"/g ) ].map( m => m[1] );
const demos = [ ...new Set( links ) ].filter( d => !only.length || only.includes( basename( d, '.html' ) ) );

// streams that need a while before they show something
const SLOW = /stream|dashboard/;
const W = 640, H = 400;

mkdirSync( out, { recursive: true } );
const server = await createServer( { root, configFile: false, logLevel: 'error', server: { port: 0 } } );
await server.listen();
const browser = await chromium.launch();

for( const demo of demos ){
    const name = basename( demo, '.html' );
    // a page of its own: some demos navigate by themselves
    const page = await browser.newPage( { viewport: { width: 1200, height: 900 } } );
    await page.goto( new URL( demo, server.resolvedUrls.local[0] + 'demos/' ).href );
    // this one draws two minutes and gets a point a second
    await page.waitForTimeout( name === 'pixel-align' ? 60_000 : SLOW.test( name ) ? 6000 : 1500 );
    // the picture starts at the first chart and takes as much of its width as a card shows
    const box = await page.evaluate( () => {
        const el = [ ...document.querySelectorAll( '.uplot, canvas' ) ].find( e => e.getBoundingClientRect().width > 0 );
        // a chart may sit in a box that scrolls
        el?.scrollIntoView( { block: 'nearest' } );
        const r  = el?.getBoundingClientRect();
        return r && { x: r.left + scrollX, y: r.top + scrollY, width: r.width };
    } );
    const width = name === 'dashboard' ? 1200 : Math.min( 1000, Math.max( W, box?.width ?? W ) );
    const clip  = name === 'dashboard' || !box ? { x: 0, y: 0, width, height: width * H / W } : { x: Math.max( 0, box.x ), y: Math.max( 0, box.y ), width, height: width * H / W };
    const png   = await page.screenshot( { clip, fullPage: true } );
    // scaled down in the page: no image library is needed.
    const jpg = await page.evaluate( async ( [ src, w, h ] ) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement( 'canvas' );
        c.width  = w;
        c.height = h;
        const g = c.getContext( '2d' );
        g.imageSmoothingQuality = 'high';
        g.drawImage( img, 0, 0, w, h );
        return c.toDataURL( 'image/jpeg', .86 ).split( ',' )[1];
    }, [ 'data:image/png;base64,' + png.toString( 'base64' ), W, H ] );
    writeFileSync( join( out, name + '.jpg' ), Buffer.from( jpg, 'base64' ) );
    await page.close();
    console.log( name );
}

await browser.close();
await server.close();
