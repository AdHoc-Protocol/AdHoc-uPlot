// The hand-drawn diagrams of the README: node scripts/diagrams.mjs writes docs/img/*.svg.
// Static SVG, dark, with the font inside: it works as an <img>.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir  = path.dirname( fileURLToPath( import.meta.url ) );
const font = fs.readFileSync( path.join( dir, 'fonts/coming-soon-latin-400-normal.woff2' ) ).toString( 'base64' );

// a fixed seed: the same strokes on every run
let seed = 1;
const rnd = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647;
const jit = a => ( rnd() - 0.5 ) * 2 * a;
const f   = v => +v.toFixed( 1 );

const stroke = ( d, cls = '', extra = '' ) => `<path class="s ${cls}" d="${d}"${extra}/>`;

// one pencil line: two slightly bowed passes
function line( x1, y1, x2, y2, cls ){
    const one = () => {
        const mx = ( x1 + x2 ) / 2 + jit( 1.6 ), my = ( y1 + y2 ) / 2 + jit( 1.6 );
        return `M${f( x1 + jit( 1 ) )} ${f( y1 + jit( 1 ) )}Q${f( mx )} ${f( my )} ${f( x2 + jit( 1 ) )} ${f( y2 + jit( 1 ) )}`;
    };
    return stroke( one() + one(), cls );
}

// fill: 'paper' | 'hatch' | 'ok' | 'bad' | 'accent' | undefined
function rect( x, y, w, h, cls, fill ){
    let out = '';
    if( fill !== undefined ){
        out += `<rect class="f-${fill === 'paper' ? 'paper' : 'soft-' + fill}" x="${f( x )}" y="${f( y )}" width="${f( w )}" height="${f( h )}"/>`;
        if( fill !== 'paper' ){
            let d = '';
            for( let k = 7; k < w + h; k += 7 ){
                const x1 = x + Math.min( k, w ), y1 = y + Math.max( 0, k - w );
                const x2 = x + Math.max( 0, k - h ), y2 = y + Math.min( k, h );
                d += `M${f( x1 + jit( 1 ) )} ${f( y1 + jit( 1 ) )}L${f( x2 + jit( 1 ) )} ${f( y2 + jit( 1 ) )}`;
            }
            out += stroke( d, 'hatch-' + fill );
        }
    }
    return out + line( x, y, x + w, y, cls ) + line( x + w, y, x + w, y + h, cls ) + line( x + w, y + h, x, y + h, cls ) + line( x, y + h, x, y, cls );
}

function arrow( x1, y1, x2, y2, cls, head = 9 ){
    const a = Math.atan2( y2 - y1, x2 - x1 );
    const p = d => `${f( x2 - head * Math.cos( a + d ) )} ${f( y2 - head * Math.sin( a + d ) )}`;
    return line( x1, y1, x2, y2, cls ) + stroke( `M${p( 0.45 )}L${f( x2 )} ${f( y2 )}L${p( -0.45 )}`, cls );
}

// a slice of a ring between two radii
function sector( cx, cy, r0, r1, a0, a1, cls, fill ){
    const at = ( r, a ) => `${f( cx + r * Math.cos( a ) + jit( 0.7 ) )} ${f( cy + r * Math.sin( a ) + jit( 0.7 ) )}`;
    const d  = `M${at( r1, a0 )}A${r1} ${r1} 0 0 1 ${at( r1, a1 )}L${at( r0, a1 )}A${r0} ${r0} 0 0 0 ${at( r0, a0 )}Z`;
    return `<path class="f-${fill === 'paper' ? 'paper' : 'soft-' + fill}" d="${d}"/>` + stroke( d, cls );
}

const text = ( x, y, s, cls = '', size = 17, anchor = 'middle' ) =>
    `<text class="${cls}" x="${f( x )}" y="${f( y )}" font-size="${size}" text-anchor="${anchor}">${s}</text>`;

const badge = ( x, y, n, cls ) => `<circle class="f-${cls}" cx="${x}" cy="${y}" r="12"/>` + `<text class="on" x="${x}" y="${y + 5}" font-size="15" text-anchor="middle">${n}</text>`;

// a small noisy chart line in a frame
function chart( x, y, w, h, cls, n = 22 ){
    let d = '';
    for( let i = 0; i < n; i++ ){
        const px = x + 8 + i * ( w - 16 ) / ( n - 1 );
        const py = y + h / 2 + Math.sin( i / 2.6 ) * h * 0.22 + jit( h * 0.12 );
        d += ( i == 0 ? 'M' : 'L' ) + f( px ) + ' ' + f( py );
    }
    return rect( x, y, w, h, 'ink', 'paper' ) + stroke( d, 'thick ' + cls );
}

function svg( name, w, h, title, body ){
    const out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
<title>${title}</title>
<style>
@font-face { font-family: "Sketch"; src: url(data:font/woff2;base64,${font}) format("woff2"); }
svg { --ink: #c9d0dc; --paper: #171b22; --dot: #262c36; --muted: #98a0ae; --ok: #5cc27e; --bad: #ef6a5f; --accent: #6b9bf2; --edge: #343b47; }
text { font-family: "Sketch", "Segoe Print", "Bradley Hand", cursive; fill: var(--ink); }
text.muted { fill: var(--muted); } text.ok { fill: var(--ok); } text.bad { fill: var(--bad); } text.accent { fill: var(--accent); } text.on { fill: var(--paper); }
.s { fill: none; stroke: var(--ink); stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.thick { stroke-width: 2.2; } .ok { stroke: var(--ok); } .bad { stroke: var(--bad); } .accent { stroke: var(--accent); } .muted { stroke: var(--muted); }
text.ok, text.bad, text.accent, text.muted { stroke: none; }
.hatch-hatch, .hatch-ok, .hatch-bad, .hatch-accent { stroke-width: 1; opacity: .4; }
.hatch-hatch { stroke: var(--muted); } .hatch-ok { stroke: var(--ok); } .hatch-bad { stroke: var(--bad); } .hatch-accent { stroke: var(--accent); }
.f-paper { fill: var(--paper); } .f-ok { fill: var(--ok); } .f-bad { fill: var(--bad); } .f-accent { fill: var(--accent); }
.f-soft-hatch { fill: var(--muted); fill-opacity: .08; } .f-soft-ok { fill: var(--ok); fill-opacity: .12; } .f-soft-bad { fill: var(--bad); fill-opacity: .12; } .f-soft-accent { fill: var(--accent); fill-opacity: .25; }
.march { stroke-dasharray: 7 6; animation: march .8s linear infinite; }
.pulse { animation: pulse 1.6s ease-in-out infinite; }
@keyframes march { to { stroke-dashoffset: -13; } }
@keyframes pulse { 50% { opacity: .35; } }
@media (prefers-reduced-motion: reduce) { .march, .pulse { animation: none; } }
</style>
<defs><pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="10" cy="10" r="1.1" fill="var(--dot)"/></pattern></defs>
<rect class="f-paper" x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" stroke="var(--edge)"/>
<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="14" fill="url(#dots)"/>
${body}
</svg>
`;
    fs.writeFileSync( path.join( dir, '../docs/img', name ), out );
}

// ---- a new value arrives: uPlot and AdHoc-uPlot ----
{
    seed = 11;
    let s = '';
    const vals = [ 12, 15, 14, 19, 22, 21, 18, 25 ];
    const cell = ( x, y, v, cls, fill ) => rect( x, y, 40, 34, cls, fill ) + text( x + 20, y + 23, v, '', 16 );

    s += text( 500, 38, 'A new value arrives. What does the chart need?', '', 24 );

    s += rect( 18, 58, 964, 270, 'bad' );
    s += text( 34, 86, 'uPlot: a new window for each value', 'bad', 20, 'start' );
    s += badge( 46, 112, 1, 'bad' ) + text( 66, 118, 'copy all values into a new array', '', 16, 'start' );
    vals.forEach( ( v, i ) => s += cell( 40 + i * 44, 138, v, 'muted', 'hatch' ) );
    vals.slice( 1 ).forEach( ( _, i ) => s += arrow( 40 + ( i + 1 ) * 44 + 14, 175, 40 + i * 44 + 26, 218, 'bad march', 7 ) );
    [ ...vals.slice( 1 ), 27 ].forEach( ( v, i ) => s += cell( 40 + i * 44, 222, v, i == 7 ? 'thick accent' : 'ink', i == 7 ? 'accent' : 'paper' ) );
    s += text( 40 + 7 * 44 + 20, 278, 'new', 'accent', 15 );
    s += text( 40, 304, 'the real window: 131 072 values in each series', 'muted', 14, 'start' );

    s += badge( 434, 112, 2, 'bad' ) + text( 454, 118, 'throw the old one away', '', 16, 'start' );
    s += rect( 500, 160, 62, 76, 'bad', 'bad' ) + line( 492, 158, 570, 158, 'thick bad' ) + rect( 516, 146, 30, 12, 'bad' );
    for( const x of [ 516, 531, 546 ] ) s += line( x, 172, x, 224, 'bad' );
    s += text( 531, 262, 'up to 13 MB', 'bad', 17 ) + text( 531, 284, 'of garbage', 'bad', 17 );
    s += arrow( 404, 186, 488, 190, 'bad march' );

    s += badge( 676, 112, 3, 'bad' ) + text( 696, 118, 'read the whole window again', '', 16, 'start' );
    s += chart( 690, 140, 270, 108, 'bad' );
    s += stroke( 'M694 262Q694 272 704 272L812 272L825 282L838 272L946 272Q956 272 956 262', 'bad' );
    s += text( 825, 304, 'every value, on every tick', 'bad', 16 );

    s += rect( 18, 344, 964, 300, 'ok' );
    s += text( 34, 372, 'AdHoc-uPlot: one write into a ring', 'ok', 20, 'start' );
    s += badge( 46, 398, 1, 'ok' ) + text( 66, 404, 'write into the free slot', '', 16, 'start' );
    const cx = 204, cy = 528, n = 16, step = Math.PI * 2 / n;
    for( let i = 0; i < n; i++ ){
        const a = -Math.PI / 2 + i * step, free = i == 0;
        s += sector( cx, cy, 56, 92, a + 0.015, a + step - 0.015, free ? 'thick accent' : 'ok', free ? 'accent' : 'ok' );
    }
    s += text( cx, cy - 2, 'ring', '', 20 ) + text( cx, cy + 20, 'nothing moves', 'muted', 14 );
    s += rect( 40, 424, 50, 34, 'thick accent', 'accent' ) + text( 65, 447, '27', '', 17 ) + text( 65, 478, 'new', 'accent', 15 );
    s += `<g class="pulse">${arrow( 94, 432, 196, 440, 'thick accent' )}</g>`;
    s += arrow( 334, 452, 262, 453, 'ink', 8 ) + text( 340, 448, 'head', '', 15, 'start' );
    s += text( 340, 468, 'oldest value', 'muted', 13, 'start' );

    s += badge( 434, 398, 2, 'ok' ) + text( 454, 404, 'update one small block', '', 16, 'start' );
    for( let i = 0; i < 4; i++ ){
        const hot = i == 1;
        s += rect( 440 + i * 56, 520, 50, 44, hot ? 'thick accent' : 'muted', hot ? 'accent' : 'hatch' );
        s += text( 465 + i * 56, 586, 'min max', hot ? 'accent' : 'muted', 11 );
    }
    s += rect( 496, 446, 106, 34, 'ink', 'paper' ) + text( 549, 468, 'index', '', 15 );
    for( let i = 0; i < 4; i++ ) s += line( 549, 482, 465 + i * 56, 518, i == 1 ? 'thick accent' : 'muted' );
    s += text( 549, 618, 'no garbage: 2 KB per value', 'ok', 17 );
    s += arrow( 372, 530, 430, 538, 'ok march' );

    s += badge( 676, 398, 3, 'ok' ) + text( 696, 404, 'draw: ask the index', '', 16, 'start' );
    s += chart( 690, 436, 270, 108, 'ok' );
    s += text( 825, 574, 'one min and max', 'ok', 16 ) + text( 825, 596, 'for each pixel column', 'ok', 16 );
    s += arrow( 664, 538, 686, 516, 'ok march', 7 );

    svg( 'live-data.svg', 1000, 662, 'uPlot copies the window for each new value. AdHoc-uPlot writes one slot of a ring.', s );
}

// ---- where the time and the memory of one tick go ----
{
    seed = 23;
    let s = '';
    const x0 = 270, ms = 96;
    const bar = ( y, from, len, cls ) => rect( x0 + from * ms, y, len * ms, 34, cls, cls );
    const row = ( y, name, sub ) => text( 250, y + 18, name, '', 17, 'end' ) + text( 250, y + 36, sub, 'muted', 13, 'end' );

    s += text( 500, 38, 'Where the gain comes from: one new value, window of 131 072', '', 23 );
    s += text( 34, 74, 'CPU time', '', 19, 'start' );
    s += row( 90, 'uPlot', 'as in its demo' ) + bar( 90, 0, 1.7, 'accent' ) + bar( 90, 1.7, 4.5, 'bad' );
    s += text( x0 + 0.85 * ms, 112, 'copy 1.7', '', 15 ) + text( x0 + 3.95 * ms, 112, 'read all, build the line 4.5', '', 15 );
    s += text( x0 + 6.2 * ms + 14, 113, '6.2 ms', 'bad', 19, 'start' );
    s += row( 146, 'uPlot', 'its best way' ) + bar( 146, 0, 4.6, 'bad' );
    s += text( x0 + 2.3 * ms, 168, 'no copy, but still reads all', '', 15 ) + text( x0 + 4.6 * ms + 14, 169, '4.6 ms', 'bad', 19, 'start' );
    s += row( 202, 'AdHoc-uPlot', 'ring' ) + bar( 202, 0, 0.39, 'ok' );
    s += text( x0 + 0.195 * ms, 224, 'draw', '', 15 ) + text( x0 + 0.39 * ms + 14, 225, '0.39 ms', 'ok', 19, 'start' );
    s += text( x0 + 0.39 * ms + 106, 225, '12 to 16 times faster', 'ok', 17, 'start' );

    const mb = 44;
    s += text( 34, 290, 'Memory allocated, then collected as garbage', '', 19, 'start' );
    s += row( 306, 'uPlot', 'as in its demo' ) + rect( x0, 306, 13 * mb, 34, 'bad', 'bad' ) + text( x0 + 13 * mb + 14, 329, '13 MB', 'bad', 19, 'start' );
    s += row( 362, 'uPlot', 'its best way' ) + rect( x0, 362, 5.2 * mb, 34, 'bad', 'bad' ) + text( x0 + 5.2 * mb + 14, 385, '5.2 MB', 'bad', 19, 'start' );
    s += row( 418, 'AdHoc-uPlot', 'ring' ) + rect( x0, 418, 3, 34, 'thick ok', 'ok' ) + text( x0 + 17, 441, '2 KB', 'ok', 19, 'start' );
    s += text( x0 + 84, 441, '2500 times less than the best way', 'ok', 17, 'start' );

    svg( 'gain.svg', 1000, 480, 'One new value: 6.2 ms and 13 MB with uPlot, 0.39 ms and 2 KB with AdHoc-uPlot', s );
}

// ---- what is read for one pixel column ----
{
    seed = 37;
    let s = '';
    const dots = ( x, y, w, h, lit ) => {
        let out = '';
        for( let i = 0; i < 64; i++ ){
            const px = x + i * w / 63, py = y + h / 2 + Math.sin( i / 5 ) * h * 0.25 + jit( h * 0.25 );
            const on = lit( i );
            out += `<circle class="f-${on ? on : 'paper'}" cx="${f( px )}" cy="${f( py )}" r="${on ? 3.4 : 2.6}" stroke="var(--${on ? on : 'muted'})"/>`;
        }
        return out;
    };

    s += text( 500, 38, '10 million points on 1200 pixels: what is read for one pixel column?', '', 23 );
    s += text( 500, 64, 'one column holds about 8 300 points; it needs only their lowest and highest value', 'muted', 15 );

    s += rect( 18, 82, 964, 130, 'bad' );
    s += text( 34, 110, 'uPlot reads every point', 'bad', 20, 'start' );
    s += dots( 40, 124, 700, 70, () => 'bad' );
    s += text( 862, 146, '8 300 reads', 'bad', 22 ) + text( 862, 174, 'x 1200 columns', 'muted', 15 ) + text( 862, 198, 'zoom: 72 ms', 'bad', 18 );

    s += rect( 18, 228, 964, 300, 'ok' );
    s += text( 34, 256, 'AdHoc-uPlot asks an index of minimums and maximums', 'ok', 20, 'start' );
    const X = 40, W = 700, node = ( x, y, w, hot ) => rect( x, y, w, 30, hot ? 'thick accent' : 'muted', hot ? 'accent' : 'hatch' ) + text( x + w / 2, y + 20, w > 60 ? 'min max' : '', hot ? '' : 'muted', 12 );
    const lv = [ [ 2, 278 ], [ 4, 326 ], [ 8, 374 ], [ 16, 422 ] ];
    const hot = [ [], [ 1, 2 ], [ 1, 6 ], [ 1, 14 ] ];
    lv.forEach( ( [ count, y ], l ) => {
        const w = W / count;
        for( let i = 0; i < count; i++ ){
            s += node( X + i * w + 2, y, w - 4, hot[l].includes( i ) );
            if( l > 0 ) s += line( X + i * w + w / 2, y - 1, X + Math.floor( i / 2 ) * w * 2 + w, y - 17, 'muted' );
        }
    } );
    s += dots( 40, 464, 700, 46, i => i < 4 || i >= 60 ? 'accent' : '' );
    s += text( 862, 290, 'blue = read', 'accent', 15 );
    s += text( 862, 344, 'about 50 reads', 'ok', 22 ) + text( 862, 372, 'a few stored pairs', 'muted', 15 ) + text( 862, 394, 'and the two ends', 'muted', 15 ) + text( 862, 440, 'zoom: 1.4 ms', 'ok', 18 ) + text( 862, 468, '50 times faster', 'ok', 18 );

    s += text( 500, 554, 'A new value changes one block and its parents. The index costs about 1 MB for each million points.', 'muted', 15 );

    svg( 'index.svg', 1000, 574, 'For one pixel column uPlot reads about 8300 points, AdHoc-uPlot about 50 values of an index', s );
}
