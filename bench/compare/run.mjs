// Speed and memory of this library against the original uPlot (the `uplot` dev dependency), in Google Chrome.
// npm run build && node bench/compare/run.mjs [first,interact,stream,dash,memory,many] [--reps=5]
// The full run takes tens of minutes. Results go to bench/compare/results-*.json.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import { chromium } from 'playwright';

const dir  = path.dirname( fileURLToPath( import.meta.url ) );
const only = ( process.argv.slice( 2 ).find( a => !a.startsWith( '--' ) ) ?? 'first,interact,stream,dash,memory,many' ).split( ',' );
const REPS = +( process.argv.find( a => a.startsWith( '--reps=' ) )?.slice( 7 ) ?? 5 );
const LIBS = {
    upstream: [ '../../node_modules/uplot/dist/uPlot.iife.min.js', '../../node_modules/uplot/dist/uPlot.min.css' ],
    fork    : [ '../../dist/adhoc-uplot.iife.min.js', '../../dist/adhoc-uplot.css' ],
};
const server = http.createServer( ( q, r ) => {
    const lib = LIBS[q.url.slice( 1 )]; if( !lib ){ r.writeHead( 404 ); return r.end(); }
    r.writeHead( 200, { 'content-type': 'text/html', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' } );
    const read = f => fs.readFileSync( path.join( dir, f ), 'utf8' ).replace( /\/\/# sourceMappingURL=.*/g, '' ).replace( /<\/script/g, '<\\/script' );
    r.end( `<!doctype html><meta charset=utf-8><style>body{margin:0;background:#fff;color:#222;font-family:sans-serif}${read( lib[1] )}</style><body><script>${read( lib[0] )}</script><script>${read( 'lib.js' )}</script>` );
} );
await new Promise( r => server.listen( 0, r ) );
const base = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch( { channel: 'chrome', headless: true, args: [
    '--enable-gpu', ...( process.platform == 'win32' ? [ '--use-angle=d3d11' ] : [] ), '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit',
] } );
const bcdp = await browser.newBrowserCDPSession();
const info = await bcdp.send( 'SystemInfo.getInfo' );
console.log( 'chromium', browser.version(), '| gpu', info.gpu.devices[0].deviceString, '|', info.gpu.auxAttributes?.glRenderer, '| 2d_canvas:', info.gpu.featureStatus['2d_canvas'], '| raster:', info.gpu.featureStatus.rasterization, '| reps', REPS );

async function open( lib, h = 720, dpr = 1 ){
    const ctx  = await browser.newContext( { viewport: { width: 1280, height: h }, deviceScaleFactor: dpr } );
    const page = await ctx.newPage();
    page.on( 'pageerror', e => console.log( 'PAGE ERROR', lib, e.message ) );
    await page.goto( base + lib );
    const cdp = await ctx.newCDPSession( page );
    return { ctx, page, cdp };
}
const med = a => { const s = [ ...a ].sort( ( p, q ) => p - q ); return s[s.length >> 1]; };
const medObj = arr => typeof arr[0] === 'number' ? med( arr ) : Object.fromEntries( Object.keys( arr[0] ).map( k => [ k, medObj( arr.map( o => o[k] ) ) ] ) );
// interleaved A/B: rep 1 of every variant, then rep 2 ...
async function measure( names, reps, fn ){
    const acc = Object.fromEntries( names.map( n => [ n, [] ] ) );
    for( let r = 0; r < reps; r++ )
        for( const n of names ) acc[n].push( await fn( n ) );
    return Object.fromEntries( names.map( n => [ n, medObj( acc[n] ) ] ) );
}
const f = x => Math.abs( x ) >= 100 ? x.toFixed( 0 ) : Math.abs( x ) >= 10 ? x.toFixed( 1 ) : x.toFixed( 2 );
const results = {};
const save = ( k, v ) => { results[k] = v; fs.writeFileSync( path.join( dir, `results-${only.join( '-' )}.json` ), JSON.stringify( results, null, 1 ) ); console.log( k, JSON.stringify( v, ( _, x ) => typeof x === 'number' ? +f( x ) : x ) ); };

if( only.includes( 'first' ) )
    for( const n of [ 10_000, 166_000, 1_000_000, 10_000_000 ] )
        save( `first ${n}`, await measure( [ 'upstream', 'fork' ], REPS, async lib => {
            const p = await open( lib );
            const r = await p.page.evaluate( n => firstRender( n ), n );
            await p.ctx.close();
            return r;
        } ) );

if( only.includes( 'interact' ) )
    for( const [ n, count ] of [ [ 166_000, 100 ], [ 1_000_000, 100 ], [ 10_000_000, 40 ] ] )
        save( `interact ${n}`, await measure( [ 'upstream', 'fork' ], REPS, async lib => {
            const p = await open( lib );
            const r = await p.page.evaluate( ( [ n, c ] ) => interact( n, c ), [ n, count ] );
            await p.ctx.close();
            return r;
        } ) );

const STREAMS = [ 'up-sliceConcat', 'up-pushShift', 'up-copyWithin', 'up-subarray', 'fork-Ring' ];
const libOf = v => v.startsWith( 'up' ) ? 'upstream' : 'fork';
if( only.includes( 'stream' ) )
    for( const n of [ 8192, 131072 ] ){
        const count = n > 10000 ? 300 : 1000;
        save( `stream ${n} time`, await measure( STREAMS, REPS, async v => {
            const p = await open( libOf( v ) );
            await p.page.evaluate( ( [ v, n ] ) => streamSetup( v, n ), [ v, n ] );
            const r = await p.page.evaluate( c => streamRun( c ), count );
            await p.ctx.close();
            return r;
        } ) );
        save( `stream ${n} data movement, us`, await measure( [ 'sliceConcat', 'pushShift', 'copyWithin', 'ring' ], REPS, async v => {
            const p = await open( 'fork' );
            const r = await p.page.evaluate( ( [ v, n ] ) => moveCost( v, n ) * 1000, [ v, n ] );
            await p.ctx.close();
            return r;
        } ) );
        save( `stream ${n} alloc+gc`, await measure( STREAMS, Math.min( REPS, 3 ), async v => {
            const p = await open( libOf( v ) );
            await p.page.evaluate( ( [ v, n ] ) => streamSetup( v, n ), [ v, n ] );
            await p.page.evaluate( () => streamRun( 300 ) );
            // allocations: sampling heap profiler that keeps collected objects
            await p.cdp.send( 'HeapProfiler.enable' );
            await p.cdp.send( 'HeapProfiler.collectGarbage' );
            await p.cdp.send( 'HeapProfiler.startSampling', { samplingInterval: 512, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true } );
            await p.page.evaluate( c => streamRun( c ), 1000 );
            const { profile } = await p.cdp.send( 'HeapProfiler.stopSampling' );
            let bytes = 0;
            const walk = node => { bytes += node.selfSize; node.children.forEach( walk ); };
            walk( profile.head );
            // GC pauses: separate pass under tracing
            await browser.startTracing( p.page, { categories: [ 'devtools.timeline' ] } );
            await p.page.evaluate( c => streamRun( c ), 2000 );
            const ev = JSON.parse( ( await browser.stopTracing() ).toString() ).traceEvents;
            const gc = ev.filter( e => ( e.name === 'MinorGC' || e.name === 'MajorGC' ) && e.ph === 'X' );
            const gcB = ev.filter( e => ( e.name === 'MinorGC' || e.name === 'MajorGC' ) && ( e.ph === 'B' || e.ph === 'E' ) ).sort( ( a, b ) => a.ts - b.ts );
            let us = gc.reduce( ( a, e ) => a + e.dur, 0 ), num = gc.length, open_ = {};
            for( const e of gcB ){ const k = e.pid + ':' + e.tid + e.name; if( e.ph === 'B' ) open_[k] = e.ts; else if( open_[k] ){ us += e.ts - open_[k]; num++; delete open_[k]; } }
            await p.ctx.close();
            return { kbPerTick: bytes / 1024 / 1000, gcUsPerTick: us / 2000, gcPer1000: num / 2 };
        } ) );
    }

// CPU time of all the browser's processes, seconds
const cpuTime = async () => ( await bcdp.send( 'SystemInfo.getProcessInfo' ) ).processInfo.reduce( ( a, p ) => a + p.cpuTime, 0 );

if( only.includes( 'dash' ) )
    for( const dpr of [ 1, 2 ] )
        for( const n of [ 511, 8191 ] )
            save( `dash 32 charts x ${ n } dpr${ dpr }`, await measure( [ 'upstream', 'fork' ], REPS, async lib => {
                const p = await open( lib, 1500, dpr );
                await p.page.evaluate( n => dashSetup( 32, n ), n );
                await p.page.evaluate( () => dashRun( 120 ) );
                const a  = await cpuTime();
                const js = await p.page.evaluate( () => dashRun( 240 ) );
                const cpu = ( await cpuTime() - a ) * 1000 / 240;
                await p.ctx.close();
                return { js, cpu };
            } ) );

async function usage( p ){
    for( let i = 0; i < 4; i++ ) await p.cdp.send( 'HeapProfiler.collectGarbage' );
    const u = await p.cdp.send( 'Runtime.getHeapUsage' );
    return { heap: u.usedSize, buffers: u.backingStorageSize ?? 0, blink: u.embedderHeapUsedSize ?? 0 };
}
async function privateBytes( pids ){
    if( process.platform != 'win32' ) return NaN;
    return +execFileSync( 'powershell', [ '-NoProfile', '-Command', `(Get-Process -Id ${pids.join( ',' )} -ErrorAction SilentlyContinue | Measure-Object PrivateMemorySize64 -Sum).Sum` ] ).toString().trim();
}
const pidsOf       = async type => ( await bcdp.send( 'SystemInfo.getProcessInfo' ) ).processInfo.filter( p => p.type === type ).map( p => p.id );
const rendererPids = () => pidsOf( 'renderer' );
const diff = ( a, b ) => Object.fromEntries( Object.keys( a ).map( k => [ k + 'MB', ( b[k] - a[k] ) / 1048576 ] ) );

if( only.includes( 'memory' ) )
    for( const kind of [ 'typed', 'plain' ] )
        for( const [ n, ns ] of [ [ 8192, 3 ], [ 166_000, 3 ], [ 1_000_000, 3 ], [ 10_000_000, 1 ] ] ){
            if( kind === 'plain' && n > 1_000_000 ) continue;
            save( `memory ${kind} ${n}x${ns}`, await measure( [ 'upstream', 'fork' ], Math.min( REPS, 3 ), async lib => {
                const p = await open( lib );
                const empty = await usage( p );
                await p.page.evaluate( ( [ k, n, ns ] ) => memData( k, n, ns ), [ kind, n, ns ] );
                const data = await usage( p );
                const pids = await rendererPids(), pv0 = await privateBytes( pids );
                const gpus = await pidsOf( 'GPU' ), gv0 = await privateBytes( gpus );
                await p.page.evaluate( ns => memChart( ns ), ns );
                const made = await usage( p ), pv1 = await privateBytes( pids );
                await p.page.evaluate( () => memUse() );
                const used = await usage( p ), pv2 = await privateBytes( pids );
                const gv2 = await privateBytes( gpus );
                await p.ctx.close();
                return { data: diff( empty, data ), chart: diff( data, made ), afterZooms: diff( data, used ), procMB: { chart: ( pv1 - pv0 ) / 1048576, afterZooms: ( pv2 - pv0 ) / 1048576, gpu: ( gv2 - gv0 ) / 1048576 } };
            } ) );
        }

if( only.includes( 'many' ) )
    save( 'many 20 charts', await measure( [ 'upstream', 'fork' ], REPS, async lib => {
        const p = await open( lib, 1500 );
        await p.page.evaluate( () => manyData( 20 ) );
        const data = await usage( p );
        const pids = await rendererPids(), pv0 = await privateBytes( pids );
        const ms = await p.page.evaluate( async () => { const t = performance.now(); const pr = manyCharts(); await null; window.charts.forEach( flush ); const d = performance.now() - t; await pr; if( window.draws < 20 ) throw new Error( 'draws ' + window.draws ); return d; } );
        const made = await usage( p ), pv1 = await privateBytes( pids );
        const nodes = await p.page.evaluate( () => document.getElementsByTagName( '*' ).length );
        await p.ctx.close();
        return { ms, ...diff( data, made ), procMB: ( pv1 - pv0 ) / 1048576, nodes };
    } ) );

await browser.close();
server.close();
