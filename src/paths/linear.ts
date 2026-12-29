import { retArg0 } from '../utils';
import { type Arr, BAND_CLIP_FILL, colGap, colIn, colMax, colMin, colOut, columns, colX, finishPaths, Geom, newLine, seriesGaps, setLineLength, trimmed, trimToValues } from './utils';
import type { uPlot } from '../uPlot';

// whether the last per-point pass met a gap value
let ptGap = false;

// Vertices closer than this on average (canvas px) keep their x. Snapped, they would stand now one px apart and now
// two: a line that zigzags between them, as through the (min, max) pairs of a band, shows evenly spaced slits.
const MIN_SNAP_STEP = 4;

/**
 * Straight lines. From 4 points per pixel column on, points are bucketed into columns and each column emits only
 * the values where the line enters and leaves it plus its min & max (M4): the same pixels at ≤ 4 vertices per column.
 */
export function linear( opts?: uPlot.Series.LinearPathBuilderOpts ): uPlot.Series.PathBuilder{
    const g = new Geom();

    return ( u: uPlot, seriesIdx: number, idx0: number, idx1: number ) => {
        g.resolve( u, seriesIdx );

        if( !trimToValues( g, idx0, idx1 ) ) return { stroke: new Path2D(), flags: BAND_CLIP_FILL };

        idx0 = trimmed.idx0;
        idx1 = trimmed.idx1;

        const span     = idx1 - idx0 + 1;
        const byColumn = span >= g.xDim * 4;

        const pFr    = g.head + ( g.dir == 1 ? idx0 : idx1 ) & g.mask;
        const pTo    = g.head + ( g.dir == 1 ? idx1 : idx0 ) & g.mask;
        const step   = Math.abs( g.posX( g.dataX[pTo] as number ) - g.posX( g.dataX[pFr] as number ) );
        const xRound = byColumn || step >= MIN_SNAP_STEP * ( span - 1 ) ? g.pxRound : retArg0;

        // columns are not kept on ordinal x: its values are rewritten in place as the head moves, shifting every sample
        if( byColumn ) emitColumns( g, columns( g, idx0, idx1, g.scaleX.distr != 'ordinal' ) );
        else emitPoints( g, idx0, idx1, xRound );

        const sawGap = byColumn ? colGap : ptGap;
        const gaps   = seriesGaps( g, idx0, idx1, sawGap, opts?.alignGaps ?? g.series.alignGaps ?? 0 );

        const frX    = xRound( g.posX( g.dataX[pFr] as number ) );
        const toX    = xRound( g.posX( g.dataX[pTo] as number ) );

        return finishPaths( u, seriesIdx, g, frX, g.pxY( g.dataY[pFr] as number ), toX, idx0, idx1, gaps );
    };
}

// per column: entry value, then its min and max unless they're the entry or exit, then the exit value
function emitColumns( g: Geom, n: number ){
    if( g.ky === g.ky ){
        emitAffine( newLine( g.series, 4 * n ), n, g );
        return;
    }

    newLine( g.series, 4 * n );

    for( let c = 0; c < n; c++ ){
        const x    = colX[c];
        const inY  = colIn[c];
        const outY = colOut[c];
        const minY = colMin[c];
        const maxY = colMax[c];

        g.vertex( x, g.pxY( inY ) );

        if( minY == maxY ) continue;

        if( inY != minY && outY != minY ) g.vertex( x, g.pxY( minY ) );
        if( inY != maxY && outY != maxY ) g.vertex( x, g.pxY( maxY ) );

        g.vertex( x, g.pxY( outY ) );
    }
}

// the common case, with y = pxRound(ky * v + by) inline
function emitAffine( vs: Float32Array, n: number, g: Geom ){
    const { hz, ky, by, pxRound } = g;
    const cx = colX, ci = colIn, co = colOut, cn = colMin, cm = colMax;
    const ox = hz ? 0 : 1; // where x goes in a vertex pair
    const oy = 1 - ox;

    let k = 0;

    for( let c = 0; c < n; c++ ){
        const x    = cx[c];
        const inY  = ci[c];
        const outY = co[c];
        const minY = cn[c];
        const maxY = cm[c];

        vs[k + ox] = x;
        vs[k + oy] = pxRound( ky * inY + by );
        k += 2;

        if( minY == maxY ) continue;

        if( inY != minY && outY != minY ){
            vs[k + ox] = x;
            vs[k + oy] = pxRound( ky * minY + by );
            k += 2;
        }

        if( inY != maxY && outY != maxY ){
            vs[k + ox] = x;
            vs[k + oy] = pxRound( ky * maxY + by );
            k += 2;
        }

        vs[k + ox] = x;
        vs[k + oy] = pxRound( ky * outY + by );
        k += 2;
    }

    setLineLength( k );
}

// a vertex per value
function emitPoints( g: Geom, idx0: number, idx1: number, xRound: ( v: number ) => number ){
    const iFr = g.dir == 1 ? idx0 : idx1;
    const iTo = g.dir == 1 ? idx1 + 1 : idx0 - 1;
    const vs  = newLine( g.series, idx1 - idx0 + 1 );

    if( g.kx === g.kx && g.ky === g.ky ) setLineLength( collect( vs, g, g.values( idx0, idx1 ), iFr, iTo, xRound ) );
    else collectSlow( g, iFr, iTo, xRound );
}

// every value as a vertex, y snapped by pxRound and x by xRound; returns the length written to `vs`. Module-level and argument-only so the
// loop stays in registers.
function collect( vs: Float32Array, g: Geom, ys: Arr, iFr: number, iTo: number, xRound: ( v: number ) => number ){
    const { hz, dataX: xs, dir, head, mask, kx, bx, ky, by, pxRound } = g;
    const ox = hz ? 0 : 1; // where x goes in a vertex pair
    const oy = 1 - ox;

    let k   = 0;
    let gap = false;

    for( let i = iFr; i != iTo; i += dir ){
        const p = head + i & mask;
        const y = ys[p];

        if( y == null || y !== y ){
            if( y !== undefined ) gap = true;
        }else{
            vs[k + ox] = xRound( kx * ( xs[p] as number ) + bx );
            vs[k + oy] = pxRound( ky * y + by );
            k += 2;
        }
    }

    ptGap = gap;
    return k;
}

// the same for non-affine scales (log, asinh, custom)
function collectSlow( g: Geom, iFr: number, iTo: number, xRound: ( v: number ) => number ){
    const ys = g.values( Math.min( iFr, iTo + 1 ), Math.max( iFr, iTo - 1 ) );

    let gap = false;

    for( let i = iFr; i != iTo; i += g.dir ){
        const p = g.head + i & g.mask;
        const y = ys[p];

        if( y == null || y !== y || y === g.gap ){
            if( y !== undefined ) gap = true;
        }else
            g.vertex( xRound( g.posX( g.dataX[p] as number ) ), g.pxY( y ) );
    }

    ptGap = gap;
}
