// Headless browser checks: every demo loads without errors (smoke.html), the block min/max index renders identically
// to a scan (idx-check.html), sync groups follow gestures (sync-check.html), charts out of view skip frame draws
// (view-check.html), behaviour regressions pass (regress.html), lines drawn through WebGPU match canvas 2D (gpu-check.html), and with --baseline=<git ref> the A/B harness compares
// the canvases (and with --perf the timings) against that commit, served from a temporary git worktree on a free port.
//
//   node bench/run.mjs                      smoke + idx-check
//   node bench/run.mjs --baseline=HEAD~1    + visual A/B against a commit
//   node bench/run.mjs --baseline=main --perf
//
// Exits non-zero when any check fails.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root     = resolve( import.meta.dirname, '..' );
const args     = Object.fromEntries( process.argv.slice( 2 ).map( a => a.replace( /^--/, '' ).split( '=' ) ) );
const baseline = args.baseline;
const perf     = 'perf' in args;
const failures = [];

const servers = [];
let worktree, oldUrl;

async function serve( dir ){
    const server = await createServer( { root: dir, configFile: false, logLevel: 'error', server: { port: 0, fs: { allow: [ dir ] } } } );
    await server.listen();
    servers.push( server );
    return server.resolvedUrls.local[0].replace( /\/$/, '' );
}

// polls a page global until its `done` flag is set
async function waitFor( page, name, ms ){
    await page.waitForFunction( n => window[n]?.done, name, { timeout: ms, polling: 500 } );
    return page.evaluate( n => JSON.parse( JSON.stringify( window[n] ) ), name );
}

// real mouse gestures over chart a of sync-check.html: b and c (cursor.sync.x) follow, d (without it) doesn't, an app's
// setScale stays local, a double-click resets the group
async function syncChecks( page ){
    const problems = [];
    const ranges   = () => page.evaluate( () => window.__ranges() );
    const full     = await page.evaluate( () => window.__full );
    const settle   = () => page.waitForTimeout( 250 );
    const same     = ( p, q ) => Math.abs( p[0] - q[0] ) < 1e-6 && Math.abs( p[1] - q[1] ) < 1e-6;
    const box      = await page.locator( '#a .u-over' ).boundingBox();
    const cx       = box.x + box.width / 2, cy = box.y + box.height / 2;

    const expectFollow = ( what, r ) => {
        if( same( r.a, full ) ) problems.push( `${ what }: a's x didn't move` );
        if( !same( r.b, r.a ) || !same( r.c, r.a ) ) problems.push( `${ what }: b / c didn't follow a ( a ${ r.a } b ${ r.b } c ${ r.c } )` );
        if( !same( r.d, full ) ) problems.push( `${ what }: d (no sync.x) moved to ${ r.d }` );
    };

    await page.mouse.move( cx, cy );
    await page.mouse.wheel( 0, -600 );
    await settle();
    expectFollow( 'wheel zoom', await ranges() );

    await page.mouse.move( cx, cy );
    await page.mouse.down();
    await page.mouse.move( cx - 120, cy, { steps: 8 } );
    await page.mouse.up();
    await settle();
    expectFollow( 'drag pan', await ranges() );

    const before = ( await ranges() ).b;
    await page.evaluate( () => window.__charts.a.setScale( 'x', { min: window.__full[0], max: window.__full[0] + 3600 } ) );
    await settle();
    if( !same( ( await ranges() ).b, before ) ) problems.push( 'an app setScale on a moved b' );

    await page.mouse.dblclick( cx, cy );
    await settle();
    const reset = await ranges();
    for( const k of [ 'a', 'b', 'c', 'd' ] ) if( !same( reset[k], full ) ) problems.push( `double-click: ${ k } not reset ( ${ reset[k] } )` );

    return problems;
}

// view-check.html: charts below the fold or under display: none skip frame draws and catch up when shown; a chart
// whose root is outside the document always draws
async function viewChecks( page ){
    const problems = [];
    const draws    = () => page.evaluate( () => ( { ...window.__draws } ) );
    const touch    = () => page.evaluate( () => window.__touch() );
    const delta    = ( a, b ) => Object.fromEntries( Object.keys( a ).map( k => [ k, b[k] - a[k] ] ) );

    await touch();
    let d0 = await draws();
    await touch();
    let d = delta( d0, await draws() );
    if( d.top != 1 || d.detached != 1 ) problems.push( `visible / detached charts didn't draw once: ${ JSON.stringify( d ) }` );
    if( d.below != 0 || d.hidden != 0 ) problems.push( `charts out of view drew: ${ JSON.stringify( d ) }` );

    const shown = async ( what, fn, expect ) => {
        const before = await draws();
        await page.evaluate( fn );
        await page.waitForTimeout( 200 );
        const dd = delta( before, await draws() );
        if( Object.entries( expect ).some( ( [ k, n ] ) => dd[k] != n ) ) problems.push( `${ what }: ${ JSON.stringify( dd ) }, expected ${ JSON.stringify( expect ) }` );
    };

    await shown( 'display: none → shown', () => { document.getElementById( 'hidden' ).style.display = ''; }, { top: 0, hidden: 1, below: 0, detached: 0 } );
    await shown( 'scrolled into view', () => document.getElementById( 'below' ).scrollIntoView(), { top: 0, hidden: 0, below: 1, detached: 0 } );

    d0 = await draws();
    await touch();
    d = delta( d0, await draws() );
    if( d.below != 1 || d.detached != 1 || d.top != 0 || d.hidden != 0 ) problems.push( `after scrolling: ${ JSON.stringify( d ) }` );

    return problems;
}

function report( name, problems ){
    console.log( `${ problems.length ? 'FAIL' : 'ok  ' } ${ name }` );
    for( const p of problems ) console.log( '     ' + p );
    if( problems.length ) failures.push( name );
}

let browser;

try{
    const url = await serve( root );

    if( baseline !== undefined ){
        worktree = mkdtempSync( join( tmpdir(), 'uplot-baseline-' ) );
        execFileSync( 'git', [ 'worktree', 'add', '--detach', worktree, baseline ], { cwd: root, stdio: 'ignore' } );
        oldUrl = await serve( worktree );
    }

    browser    = await chromium.launch();
    const page = await browser.newPage( { viewport: { width: 1400, height: 1000 } } );
    page.on( 'pageerror', e => console.log( '     page error: ' + e.message ) );

    await page.goto( url + '/bench/smoke.html?wait=1000' );
    const smoke = await waitFor( page, '__smoke', 180_000 );
    report( `smoke: ${ Object.keys( smoke.results ).length } demos`, Object.entries( smoke.results )
        .filter( ( [ , r ] ) => r.errors.length || !r.charts )
        .map( ( [ demo, r ] ) => `${ demo }: ${ r.charts } charts ${ r.errors.slice( 0, 2 ).join( ' | ' ) }` ) );

    await page.goto( url + '/bench/idx-check.html' );
    const idx = await waitFor( page, '__idx', 120_000 );
    report( `idx-check: ${ Object.keys( idx.identity ).length } scenes`, Object.entries( idx.identity )
        .filter( ( [ , r ] ) => r.diff || !r.ySame )
        .map( ( [ scene, r ] ) => `${ scene }: ${ r.diff } px differ, y ${ r.ySame ? 'same' : 'differs' }` ) );

    await page.goto( url + '/bench/sync-check.html' );
    await page.waitForFunction( () => window.__ready );
    report( 'sync: x pan / zoom across a group', await syncChecks( page ) );

    await page.goto( url + '/bench/view-check.html' );
    await page.waitForFunction( () => window.__ready );
    report( 'view: frame draws only in view', await viewChecks( page ) );

    // a page loaded at 1x follows a later device pixel ratio change (zoom, another screen)
    const cdp = await page.context().newCDPSession( page );
    await cdp.send( 'Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 2, mobile: false } );
    const dpr = await page.waitForFunction( () => window.__charts.top.pxRatio == 2, null, { timeout: 5000 } ).then( () => [], () => [ 'charts stayed at 1x' ] );
    report( 'dpr: charts follow a change from 1x', dpr );
    await cdp.send( 'Emulation.clearDeviceMetricsOverride' );
    await cdp.detach();

    await page.goto( url + '/bench/regress.html' );
    const regress = await waitFor( page, '__regress', 60_000 );
    report( `regress: ${ regress.count } cases`, regress.failures );

    // WebGPU needs a real GPU: the installed Chrome (the bundled headless shell has none), and it skips without one
    const gpuBrowser = await chromium.launch( { channel: 'chrome', args: [ '--enable-gpu' ] } ).catch( () => undefined );
    let gpu          = { skipped: true, count: 0, failures: [] };

    if( gpuBrowser !== undefined )
        try{
            const gpuPage = await gpuBrowser.newPage( { viewport: { width: 1400, height: 1000 } } );
            await gpuPage.goto( url + '/bench/gpu-check.html' );
            gpu = await waitFor( gpuPage, '__gpu', 60_000 );
        }finally{
            await gpuBrowser.close();
        }

    report( gpu.skipped ? 'gpu: skipped, no Chrome with a GPU' : `gpu: ${ gpu.count } cases`, gpu.failures );

    if( baseline !== undefined ){
        await page.goto( `${ url }/bench/harness.html?old=${ oldUrl }${ perf ? '' : '&perf=0' }` );
        const res = await waitFor( page, '__results', 600_000 );
        if( !res.baseline ) report( `baseline ${ baseline }`, [ `not loaded from ${ oldUrl }` ] );

        report( `visual A/B vs ${ baseline }: ${ Object.keys( res.vis ).length } scenes`, Object.entries( res.vis )
            .filter( ( [ , r ] ) => r.err || !( r.same || r.aaOnly ) || !r.legendSame )
            .map( ( [ scene, r ] ) => `${ scene }: ${ r.err ?? `${ r.diffPx } px (max delta ${ r.maxDelta }), legend ${ r.legendSame ? 'same' : 'differs' }` }` ) );

        if( perf ){
            console.log( '     perf NEW/OLD (ms/op):' );
            for( const [ k, r ] of Object.entries( res.perf ) ) console.log( `       ${ k.padEnd( 14 ) } ${ String( r.NEW ).padStart( 8 ) } ${ String( r.OLD ).padStart( 8 ) }  ×${ r.ratio }` );
        }
    }
}catch( e ){
    report( 'runner', [ e.message ] );
}finally{
    await browser?.close();
    for( const s of servers ) await s.close();

    if( worktree !== undefined ){
        try{ execFileSync( 'git', [ 'worktree', 'remove', '--force', worktree ], { cwd: root, stdio: 'ignore' } ); }
        catch{ rmSync( worktree, { recursive: true, force: true } ); }
    }
}

console.log( failures.length ? `\n${ failures.length } check(s) failed` : '\nall checks passed' );
process.exit( failures.length ? 1 : 0 );
