// in-page code, identical for both libraries
let seed = 12345;
const rnd = () => { let t = seed = seed + 0x6D2B79F5 | 0; t = Math.imul( t ^ t >>> 15, t | 1 ); t ^= t + Math.imul( t ^ t >>> 7, t | 61 ); return ( ( t ^ t >>> 14 ) >>> 0 ) / 4294967296; };
const T0 = 1700000000, COLORS = [ '#d33', '#27c', '#2a2' ];
window.draws = 0;
const frame = () => new Promise( r => requestAnimationFrame( () => r() ) );
// waits for the pixels of every canvas of a chart: lines drawn through WebGPU are on a canvas of their own
const probe = document.createElement( 'canvas' ).getContext( '2d' );
const flush = u => { for( const c of u.root.querySelectorAll( 'canvas' ) ) if( c.width > 0 ) probe.drawImage( c, 0, 0, 1, 1 ); probe.getImageData( 0, 0, 1, 1 ); };
function gen( n, ns, plain ){
    const d = [ plain ? new Array( n ) : new Float64Array( n ) ];
    for( let i = 0; i < n; i++ ) d[0][i] = T0 + i;
    for( let s = 0; s < ns; s++ ){
        const a = plain ? new Array( n ) : new Float64Array( n );
        let v = 100 + s * 60;
        for( let i = 0; i < n; i++ ){ v += rnd() - 0.5; a[i] = v + rnd() * 4; }
        d.push( a );
    }
    return d;
}
function opts( ns, w = 1200, h = 600 ){
    const ax = { stroke: '#222', grid: { stroke: '#ddd', width: 1 }, ticks: { stroke: '#ccc', width: 1 } };
    const series = [ {} ];
    for( let s = 0; s < ns; s++ ) series.push( { label: 's' + s, stroke: COLORS[s], width: 1, points: { show: false } } );
    return { width: w, height: h, series, axes: [ { ...ax }, { ...ax } ], hooks: { drawClear: [ () => { window.draws++; } ] } };
}
// a library that asks for the GPU after its first frame gets it before anything is timed
const settle = () => new Promise( r => setTimeout( r, 500 ) );
const med = a => { const s = [ ...a ].sort( ( p, q ) => p - q ); return s[s.length >> 1]; };

/* first render: constructor until pixels are read back */
async function firstRender( n ){
    const data = gen( n, 1 );
    await frame(); await frame();
    const t0 = performance.now();
    const u = new uPlot( opts( 1 ), data, document.body );
    await null;
    await null;
    const t1 = performance.now();
    flush( u );
    const t2 = performance.now();
    if( window.draws < 1 ) throw new Error( 'not drawn' );
    window.u = u;
    return { main: t1 - t0, total: t2 - t0 };
}

/* interactive ops: one synchronous commit+draw per unthrottled frame */
async function frames( u, count, op ){
    let i = 0, js = [];
    const warm = 6;
    let start = 0;
    const d0 = window.draws;
    await new Promise( done => {
        const step = async () => {
            if( i === warm ) start = performance.now();
            if( i === warm + count ){ flush( u ); done(); return; }
            const a = performance.now();
            u.batch( () => op( i ) );
            await null;
            if( i >= warm ) js.push( performance.now() - a );
            i++;
            requestAnimationFrame( step );
        };
        requestAnimationFrame( step );
    } );
    const wall = ( performance.now() - start ) / count;
    if( window.draws - d0 < count ) throw new Error( 'frames not drawn ' + ( window.draws - d0 ) );
    return { js: med( js ), jsMean: js.reduce( ( a, b ) => a + b, 0 ) / js.length, wall };
}

async function interact( n, count ){
    const data = gen( n, 1 );
    const u = new uPlot( opts( 1 ), data, document.body );
    for( let i = 0; i < 4; i++ ) await frame();
    await settle();
    const span = n - 1, out = {};
    const set = ( a, b ) => u.setScale( 'x', { min: T0 + a, max: T0 + b } );
    // zoom: window shrinks/grows between 100% and 50% of data
    out.zoom = await frames( u, count, i => { const k = 0.25 * ( ( i % 20 ) / 20 ); set( span * k, span * ( 1 - k ) ); } );
    // pan: window of 50% of the data slides
    out.pan = await frames( u, count, i => { const a = span * 0.5 * ( ( i % 40 ) / 40 ); set( a, a + span * 0.5 ); } );
    // pan zoomed in: 1% window
    out.pan1 = await frames( u, count, i => { const a = span * 0.4 + ( i % 40 ) * span * 0.0005; set( a, a + span * 0.01 ); } );
    set( 0, span );
    // redraw() with unchanged view = what you call after editing data in place
    out.redraw = await frames( u, count, () => u.redraw() );
    window.u = u;
    return out;
}

/* streaming a sliding window: n points x 3 series, one new point per tick */
function makeStream( variant, n ){
    const src = gen( n, 3 );
    let t = n, v = [ src[1][n - 1], src[2][n - 1], src[3][n - 1] ];
    const nextY = k => ( v[k] += rnd() - 0.5 ) + rnd() * 4;
    let u, tick;
    if( variant === 'fork-Ring' ){
        const ring = new uPlot.Ring( n );
        const cols = [ ring.column( Float64Array ), ring.column( Float64Array ), ring.column( Float64Array ) ];
        for( let i = 0; i < n - 1; i++ ){ const s = ring.next; cols[0][s] = src[1][i]; cols[1][s] = src[2][i]; cols[2][s] = src[3][i]; ring.append( src[0][i] ); }
        const data = [ ring.x, ...cols ], o = { ring, fit: false };
        u = new uPlot( opts( 3 ), undefined, document.body );
        u.setData( data, { ring } );
        tick = () => { const s = ring.next; cols[0][s] = nextY( 0 ); cols[1][s] = nextY( 1 ); cols[2][s] = nextY( 2 ); ring.append( T0 + t++ );
            u.setData( data, o ); };
    }
    else if( variant === 'up-sliceConcat' ){ // as the streaming demos of uPlot do
        let d = src.map( a => Array.from( a ) );
        u = new uPlot( opts( 3 ), d, document.body );
        tick = () => { d = [ d[0].slice( 1 ).concat( T0 + t++ ), ...[ 0, 1, 2 ].map( k => d[k + 1].slice( 1 ).concat( nextY( k ) ) ) ]; u.setData( d ); };
    }
    else if( variant === 'up-pushShift' ){
        const d = src.map( a => Array.from( a ) );
        u = new uPlot( opts( 3 ), d, document.body );
        tick = () => { d[0].push( T0 + t++ ); d[0].shift(); for( let k = 0; k < 3; k++ ){ d[k + 1].push( nextY( k ) ); d[k + 1].shift(); } u.setData( d ); };
    }
    else if( variant === 'up-copyWithin' ){
        const d = src;
        u = new uPlot( opts( 3 ), d, document.body );
        tick = () => { for( let k = 0; k < 4; k++ ) d[k].copyWithin( 0, 1 ); d[0][n - 1] = T0 + t++; for( let k = 0; k < 3; k++ ) d[k + 1][n - 1] = nextY( k ); u.setData( d ); };
    }
    else if( variant === 'up-subarray' ){
        const big = src.map( a => { const b = new Float64Array( n * 2 ); b.set( a ); return b; } );
        let start = 0;
        u = new uPlot( opts( 3 ), big.map( b => b.subarray( 0, n ) ), document.body );
        tick = () => {
            if( start === n ){ for( let k = 0; k < 4; k++ ) big[k].copyWithin( 0, n ); start = 0; }
            const e = start + n;
            big[0][e] = T0 + t++; for( let k = 0; k < 3; k++ ) big[k + 1][e] = nextY( k );
            start++;
            u.setData( [ big[0].subarray( start, start + n ), big[1].subarray( start, start + n ), big[2].subarray( start, start + n ), big[3].subarray( start, start + n ) ] );
        };
    }
    window.u = u; window.tick = tick;
    return { u, tick };
}
let S;
async function streamSetup( variant, n ){
    S = makeStream( variant, n );
    for( let i = 0; i < 4; i++ ) await frame();
    await settle();
    for( let i = 0; i < 100; i++ ){ S.u.batch( S.tick ); if( i % 10 === 0 ) await frame(); }
}
/* runs `count` ticks, one per unthrottled frame; no allocations of its own besides rAF */
function streamRun( count ){
    const { u, tick } = S;
    let i = 0, sum = 0, start = 0;
    const js = new Float64Array( count ), d0 = window.draws;
    return new Promise( done => {
        const step = async () => {
            if( i === count ){
                flush( u );
                const wall = ( performance.now() - start ) / count;
                if( window.draws - d0 < count ) throw new Error( 'ticks not drawn' );
                done( { js: med( js ), jsMean: sum / count, wall } );
                return;
            }
            if( i === 0 ) start = performance.now();
            const a = performance.now();
            u.batch( tick );
            await null;
            const d = performance.now() - a;
            js[i] = d; sum += d; i++;
            requestAnimationFrame( step );
        };
        requestAnimationFrame( step );
    } );
}

/* the data movement of one tick alone, without a chart: median of batches, ms per tick */
function moveCost( variant, n ){
    const src = gen( n, 3 );
    let d = variant === 'sliceConcat' || variant === 'pushShift' ? src.map( a => Array.from( a ) ) : src, head = 0;
    const move = variant === 'sliceConcat' ? () => { d = d.map( a => a.slice( 1 ).concat( 1 ) ); }
        : variant === 'pushShift' ? () => { for( let k = 0; k < 4; k++ ){ d[k].push( 1 ); d[k].shift(); } }
        : variant === 'copyWithin' ? () => { for( let k = 0; k < 4; k++ ){ d[k].copyWithin( 0, 1 ); d[k][n - 1] = 1; } }
        : () => { for( let k = 0; k < 4; k++ ) d[k][head] = 1; head = head + 1 & n - 1; };
    const reps = variant === 'ring' ? 100000 : 200, out = [];
    for( let b = 0; b < 9; b++ ){
        const a = performance.now();
        for( let i = 0; i < reps; i++ ) move();
        out.push( ( performance.now() - a ) / reps );
    }
    window.d = d;
    return med( out );
}

/* a live dashboard: `charts` small charts of 3 series, one new point each a tick. uPlot gets views of twice as long
   typed arrays (its best way for a large window), this library a ring */
function dashSetup( charts, n ){
    document.body.style.cssText = 'display:flex;flex-wrap:wrap;margin:0';
    const fork  = typeof uPlot.Ring === 'function';
    const ticks = [], us = [];
    for( let c = 0; c < charts; c++ ){
        const src = gen( n, 3 );
        let t = n, v = [ src[1][n - 1], src[2][n - 1], src[3][n - 1] ];
        const nextY = k => ( v[k] += rnd() - 0.5 ) + rnd() * 4;
        const o = opts( 3, 300, 150 );
        o.legend = { show: false };
        if( fork ){
            const ring = new uPlot.Ring( n + 1 );
            const cols = [ ring.column( Float64Array ), ring.column( Float64Array ), ring.column( Float64Array ) ];
            for( let i = 0; i < n; i++ ){ const s = ring.next; cols[0][s] = src[1][i]; cols[1][s] = src[2][i]; cols[2][s] = src[3][i]; ring.append( src[0][i] ); }
            const data = [ ring.x, ...cols ], how = { ring, fit: false };
            const u = new uPlot( o, undefined, document.body );
            u.setData( data, { ring } );
            us.push( u );
            ticks.push( () => { const s = ring.next; cols[0][s] = nextY( 0 ); cols[1][s] = nextY( 1 ); cols[2][s] = nextY( 2 ); ring.append( T0 + t++ ); u.setData( data, how ); } );
        }else{
            const big = src.map( a => { const b = new Float64Array( n * 2 ); b.set( a ); return b; } );
            let start = 0;
            const u = new uPlot( o, big.map( b => b.subarray( 0, n ) ), document.body );
            us.push( u );
            ticks.push( () => {
                if( start === n ){ for( let k = 0; k < 4; k++ ) big[k].copyWithin( 0, n ); start = 0; }
                const e = start + n;
                big[0][e] = T0 + t++; for( let k = 0; k < 3; k++ ) big[k + 1][e] = nextY( k );
                start++;
                u.setData( [ big[0].subarray( start, start + n ), big[1].subarray( start, start + n ), big[2].subarray( start, start + n ), big[3].subarray( start, start + n ) ] );
            } );
        }
    }
    window.dash = { us, tick(){ for( let i = 0; i < us.length; i++ ) us[i].batch( ticks[i] ); } };
    return settle();
}
function dashRun( count ){
    let i = 0;
    const d0 = window.draws, js = new Float64Array( count );
    return new Promise( done => {
        const step = async () => {
            if( i === count ){
                window.dash.us.forEach( flush );
                if( window.draws - d0 < count * window.dash.us.length ) throw new Error( 'ticks not drawn ' + ( window.draws - d0 ) );
                done( med( Array.from( js ) ) );
                return;
            }
            const a = performance.now();
            window.dash.tick();
            await null;
            js[i++] = performance.now() - a;
            requestAnimationFrame( step );
        };
        requestAnimationFrame( step );
    } );
}

/* memory */
function memData( kind, n, ns ){ window.data = gen( n, ns, kind === 'plain' ); }
async function memChart( ns ){ window.u = new uPlot( opts( ns ), window.data, document.body ); for( let i = 0; i < 4; i++ ) await frame(); await settle(); }
async function memUse(){
    const u = window.u, n = window.data[0].length - 1;
    for( let i = 0; i < 8; i++ ){ u.batch( () => u.setScale( 'x', { min: T0 + ( i % 2 ) * n * 0.1, max: T0 + n } ) ); await frame(); }
}
function manyData( charts ){ window.many = []; for( let c = 0; c < charts; c++ ) window.many.push( gen( 1000, 3 ) ); }
async function manyCharts(){
    document.body.style.cssText = 'display:flex;flex-wrap:wrap;margin:0';
    window.charts = window.many.map( d => new uPlot( opts( 3, 300, 150 ), d, document.body ) );
    for( let i = 0; i < 4; i++ ) await frame();
}
