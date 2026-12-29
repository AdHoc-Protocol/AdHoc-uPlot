// State timeline and heatmap: each series of values is a lane of the plot, painted in blocks along x. A sample
// covers the interval up to the next one (align 1) or the one since the previous (align -1); null / NaN / series.gapValue leave a hole,
// undefined (alignment holes) doesn't interrupt. With more samples than pixel columns a column shows the min or max
// of its samples, at a cost per column rather than per sample.

import { abs, clamp, floor, max, min, round } from '../math';
import { mmIndex } from '../minMaxIndex';
import { bucketEnd, ext, extrema } from './dense';
import { type Arr, Chunks, Geom, rectH, rectV, seriesY } from './utils';
import type { Gapped } from '../column';
import type { uPlot } from '../uPlot';

// Points of the lane being built: x in px and value (NaN: hole), in logical order; shared by all builds
let ptPx: Float64Array<ArrayBuffer>  = new Float64Array( 1024 );
let ptVal: Float64Array<ArrayBuffer> = new Float64Array( 1024 );
let ptLen                            = 0;

// the block of point k, from laneBlock()
let blockFrom = 0;
let blockTo   = 0;

function addPoint( px: number, val: number ){
    if( ptLen == ptPx.length ){
        const pxs  = new Float64Array( 2 * ptLen );
        const vals = new Float64Array( 2 * ptLen );
        pxs.set( ptPx );
        vals.set( ptVal );
        ptPx  = pxs;
        ptVal = vals;
    }

    ptPx[ptLen]    = px;
    ptVal[ptLen++] = val;
}

// The pixel columns of a dense range: x px and last logical index of each. They depend on x alone, so the lanes of
// a heatmap share them.
let colPx: Float64Array<ArrayBuffer>  = new Float64Array( 1024 );
let colEnd: Int32Array<ArrayBuffer>   = new Int32Array( 1024 );
let colCount                          = 0;
let colSgn                            = 1;

// fills the columns when [idx0, idx1] holds more samples than the plot has px, else leaves none
function laneColumns( g: Geom, idx0: number, idx1: number ){
    const { dataX: xs, head, mask } = g;

    colCount = 0;

    if( idx1 - idx0 + 1 <= g.xDim ) return;

    colSgn = g.posX( xs[head + idx0 & mask] as number ) > g.posX( xs[head + idx1 & mask] as number ) ? -1 : 1;

    for( let i = idx0; i <= idx1; ){
        const col = round( g.posX( xs[head + i & mask] as number ) );
        const end = bucketEnd( g, i, idx1, colSgn, colSgn * col + 0.5 );

        if( colCount == colPx.length ){
            const pxs  = new Float64Array( 2 * colCount );
            const ends = new Int32Array( 2 * colCount );
            pxs.set( colPx );
            ends.set( colEnd );
            colPx  = pxs;
            colEnd = ends;
        }

        colPx[colCount]    = col;
        colEnd[colCount++] = end;
        i                  = end + 1;
    }
}

// the points of one lane, from the columns laneColumns() found for the same range
function lanePoints( g: Geom, ys: Arr, of: Gapped, idx0: number, idx1: number, align: number, pickMax: boolean ){
    const { dataX: xs, head, mask } = g;
    const gap = of.gapValue;

    ptLen = 0;

    if( colCount == 0 ){
        for( let i = idx0; i <= idx1; i++ ){
            const p = head + i & mask;
            const y = ys[p];

            if( y !== undefined ) addPoint( round( g.posX( xs[p] as number ) ), y === null || y === gap ? NaN : y );
        }

        return;
    }

    const ix = mmIndex( ys, idx1 - idx0 + 1, false, of );

    let prevCol = NaN;

    for( let n = 0, i = idx0; n < colCount; n++ ){
        const col = colPx[n];
        const end = colEnd[n];

        extrema( ys, ix, head, mask, i, end, gap );

        const has = ext[0] <= ext[1];

        if( has || ext[2] != 0 ){
            const val = has ? ext[pickMax ? 1 : 0] : NaN;

            // what holds beyond the column is its last value (align 1) or its first (align -1), not the pick
            if( align == -1 && abs( col - prevCol ) > 1 ) addPoint( col - colSgn, edgeValue( ys, gap, head, mask, i, end, 1 ) );

            addPoint( col, val );

            if( align == 1 && ( n + 1 == colCount || abs( colPx[n + 1] - col ) > 1 ) )
                addPoint( col + colSgn, edgeValue( ys, gap, head, mask, end, i, -1 ) );

            prevCol = col;
        }

        i = end + 1;
    }
}

// the first value from i towards j, NaN for a null
function edgeValue( ys: Arr, gap: number, head: number, mask: number, i: number, j: number, step: number ){
    while( i != j && ys[head + i & mask] === undefined ) i += step;

    const y = ys[head + i & mask];

    return y == null || y === gap ? NaN : y;
}

// px range of point k's block; `extend` runs the outermost one (the last, or the first with align -1) to edge px
function laneBlock( k: number, align: number, extend: boolean, edge: number ){
    const px = ptPx[k];

    if( align == 1 ){
        blockFrom = px;
        blockTo   = k + 1 < ptLen ? ptPx[k + 1] : extend ? edge : px;
    }else{
        blockFrom = k > 0 ? ptPx[k - 1] : extend ? edge : ptLen > 1 ? 2 * px - ptPx[1] : px;
        blockTo   = px;
    }
}

// the plot's x end towards which blocks extend
function farEdge( g: Geom, align: number ){
    return ( g.dir == 1 ) == ( align == 1 ) ? g.xOff + g.xDim : g.xOff;
}

const STATE_COLORS = [ "#e54245", "#4ab650", "#f5a623", "#3b82f6", "#a855f7", "#14b8a6", "#ec4899", "#8b8b8b" ];

/**
 * State timeline: runs of equal values as colored blocks, e.g. link up / down, one lane per series. Set the series'
 * `points: { show: false }`; a series `stroke` outlines the blocks.
 */
export function timeline( {
    colors = STATE_COLORS,
    size   = 0.9,
    align  = 1,
    dense  = 'min',
    extend = false,
    lane,
}: uPlot.Series.TimelinePathBuilderOpts = {} ): uPlot.Series.PathBuilder{
    const g       = new Geom();
    const colorOf = typeof colors == 'function' ? colors : ( v: number ) => colors[( floor( v ) % colors.length + colors.length ) % colors.length];
    const pickMax = dense == 'max';

    return ( u, seriesIdx, idx0, idx1 ) => {
        g.resolve( u, seriesIdx );

        const [ at, count ] = lane !== undefined ? lane( u, seriesIdx ) : [ seriesIdx - 1, u.series.length - 1 ];
        const laneDim       = g.yDim / count;
        const pad           = laneDim * ( 1 - size ) / 2;
        const top           = round( g.yOff + laneDim * at + pad );
        const hgt           = max( 1, round( g.yOff + laneDim * ( at + 1 ) - pad ) - top );
        const rect          = g.hz ? rectH : rectV;
        const lo            = g.xOff - 2;
        const hi            = g.xOff + g.xDim + 2;
        const edge          = farEdge( g, align );

        const byColor = new Map<CanvasRenderingContext2D['fillStyle'], Path2D[]>();
        const chunks  = new Map<CanvasRenderingContext2D['fillStyle'], Chunks>();
        const outline = g.series.stroke( u, seriesIdx ) !== undefined && g.series.width > 0 ? new Chunks() : undefined;

        laneColumns( g, idx0, idx1 );
        lanePoints( g, g.dataY, g, idx0, idx1, align, pickMax );

        // the run being merged from touching blocks of one value
        let val  = NaN;
        let from = 0;
        let to   = 0;

        for( let k = 0; k <= ptLen; k++ ){
            const v = k < ptLen ? ptVal[k] : NaN;

            if( k < ptLen ){
                laneBlock( k, align, extend, edge );

                if( v === val && blockFrom == to ){
                    to = blockTo;
                    continue;
                }
            }

            const color = val === val ? colorOf( val ) : undefined;

            if( color !== undefined ){
                let ch = chunks.get( color );

                if( ch === undefined ){
                    chunks.set( color, ch = new Chunks() );
                    byColor.set( color, ch.paths );
                }

                // a run shorter than a px stays visible, inside the plot
                const a   = min( from, to );
                const b   = max( from, to );
                const lft = clamp( a, lo, a == b ? g.xOff + g.xDim - 1 : hi );
                const wid = max( 1, clamp( b, lo, hi ) - lft );

                rect( ch.next(), lft, top, wid, hgt );

                if( outline !== undefined ) rect( outline.next(), lft, top, wid, hgt );
            }

            val  = v;
            from = blockFrom;
            to   = blockTo;
        }

        return outline !== undefined ? { stroke: outline.paths, fill: byColor, flags: 0 } : { fill: byColor, flags: 0, _width: 0 };
    };
}

// cold to hot
const HEAT_COLORS = Array.from( { length: 16 }, ( _, i ) => `hsl(${ 240 - i * 16 } 80% 50%)` );

/** The offscreen picture of one heatmap series: a px per pixel column (along x) and lane. */
interface Picture{
    can: OffscreenCanvas;
    ctx: OffscreenCanvasRenderingContext2D;
    img: ImageData;
    px: Uint32Array;
}

function newPicture( w: number, h: number ): Picture | undefined{
    const can = new OffscreenCanvas( w, h );
    const ctx = can.getContext( "2d" );

    if( ctx === null ) return undefined;

    const img = ctx.createImageData( w, h );

    return { can, ctx, img, px: new Uint32Array( img.data.buffer ) };
}

// CSS colors as the RGBA words of ImageData
function colorWords( colors: readonly string[] ){
    const ctx = new OffscreenCanvas( 1, 1 ).getContext( "2d", { willReadFrequently: true } );

    return Uint32Array.from( colors, color => {
        if( ctx === null ) return 0;

        ctx.clearRect( 0, 0, 1, 1 );
        ctx.fillStyle = color;
        ctx.fillRect( 0, 0, 1, 1 );

        return new Uint32Array( ctx.getImageData( 0, 0, 1, 1 ).data.buffer )[0];
    } );
}

/**
 * Heatmap (e.g. cores × time): attached to one series, it paints that series and the following ones (or `rows`) as
 * lanes, each value colored by its place in `range`. The lanes are one picture blitted over the plot, so its cost
 * doesn't depend on the number of cells. Give the other rows `paths: () => undefined` and all `points: { show: false }`.
 */
export function heatmap( {
    range,
    colors = HEAT_COLORS,
    align  = -1,
    dense  = 'max',
    extend = false,
    rows,
}: uPlot.Series.HeatmapPathBuilderOpts ): uPlot.Series.PathBuilder{
    const g        = new Geom();
    const pictures = new WeakMap<uPlot.Series.Resolved, Picture>();
    const pickMax  = dense == 'max';

    let words: Uint32Array | undefined;

    return ( u, seriesIdx, idx0, idx1 ) => {
        g.resolve( u, seriesIdx );

        words ??= colorWords( colors );

        const lanes = rows?.length ?? u.series.length - seriesIdx;
        const cols  = round( g.xDim );

        if( cols <= 0 || lanes <= 0 ) return undefined;

        const w = g.hz ? cols : lanes;
        const h = g.hz ? lanes : cols;

        let pic = pictures.get( g.series );

        if( pic === undefined || pic.can.width != w || pic.can.height != h ){
            pic = newPicture( w, h );

            if( pic === undefined ) return undefined;

            pictures.set( g.series, pic );
        }

        const { px }   = pic;
        const [ lo ]   = range;
        const perValue = words.length / ( range[1] - lo );
        const last     = words.length - 1;
        const edge     = farEdge( g, align );

        px.fill( 0 );
        laneColumns( g, idx0, idx1 );

        for( let r = 0; r < lanes; r++ ){
            const row = rows?.[r] ?? seriesIdx + r;

            lanePoints( g, seriesY( u, row ), u.series[row], idx0, idx1, align, pickMax );

            for( let k = 0; k < ptLen; k++ ){
                const v = ptVal[k];

                if( v !== v ) continue;

                laneBlock( k, align, extend, edge );

                const a    = round( min( blockFrom, blockTo ) - g.xOff );
                const from = clamp( a, 0, cols );
                const to   = clamp( max( round( max( blockFrom, blockTo ) - g.xOff ), a + 1 ), 0, cols );
                const word = words[clamp( floor( ( v - lo ) * perValue ), 0, last )];

                if( g.hz )
                    // (not px.fill: a word over the small-integer range would box on every call)
                    for( let k = r * cols + from, end = r * cols + to; k < end; k++ ) px[k] = word;
                else
                    for( let c = from; c < to; c++ ) px[c * lanes + r] = word;
            }
        }

        pic.ctx.putImageData( pic.img, 0, 0 );

        const { left, top, width, height } = u.bbox;

        return { image: { source: pic.can, left, top, width, height }, flags: 0 };
    };
}
