import { type Arr, BAND_CLIP_FILL, CURVE, CURVE_SWAPPED, finishPaths, Geom, newLine, seriesGaps, setLineLength, trimmed, trimToValues } from './utils';
import { linear } from './linear';
import type { uPlot } from '../uPlot';

// whether the last knot pass met a gap value
let knotGap = false;

/**
 * Monotone cubic spline (Fritsch–Carlson) through every value: never overshoots between knots, so monotonic runs
 * stay monotonic. From 4 points per pixel column on, curves between neighbouring points are sub-pixel: the series
 * is drawn by linear()'s per-column decimation instead.
 */
export function spline( opts?: uPlot.Series.SplinePathBuilderOpts ): uPlot.Series.PathBuilder{
    const g     = new Geom();
    const dense = linear( opts );

    return ( u: uPlot, seriesIdx: number, idx0: number, idx1: number ) => {
        g.resolve( u, seriesIdx );

        if( !trimToValues( g, idx0, idx1 ) ) return { stroke: new Path2D(), flags: BAND_CLIP_FILL };

        idx0 = trimmed.idx0;
        idx1 = trimmed.idx1;

        const span = idx1 - idx0 + 1;

        if( span >= g.xDim * 4 ) return dense( u, seriesIdx, idx0, idx1 );

        const iFr  = g.dir == 1 ? idx0 : idx1;
        const iTo  = g.dir == 1 ? idx1 + 1 : idx0 - 1;
        const vs   = newLine( g.series, span );
        const n    = g.kx === g.kx && g.ky === g.ky ?
                     collect( vs, g, g.values( idx0, idx1 ), iFr, iTo ) :
                     collectSlow( g, vs, iFr, iTo );
        const gaps = seriesGaps( g, idx0, idx1, knotGap, opts?.alignGaps ?? g.series.alignGaps ?? 0 );
        const ox   = g.hz ? 0 : 1; // where x is in a vertex pair

        setLineLength( 2 * n );

        return finishPaths( u, seriesIdx, g, vs[ox], vs[1 - ox], vs[2 * n - 2 + ox], idx0, idx1, gaps, g.hz ? CURVE : CURVE_SWAPPED );
    };
}

// every value as a knot in px; module-level and argument-only so the loop stays in registers
function collect( vs: Float32Array, g: Geom, ys: Arr, iFr: number, iTo: number ){
    const { hz, dataX: xs, dir, head, mask, kx, bx, ky, by, pxRound } = g;
    const ox = hz ? 0 : 1; // where x goes in a vertex pair
    const oy = 1 - ox;

    let n   = 0;
    let gap = false;

    for( let i = iFr; i != iTo; i += dir ){
        const p = head + i & mask;
        const y = ys[p];

        if( y == null || y !== y ){
            if( y !== undefined ) gap = true;
        }else{
            vs[2 * n + ox] = pxRound( kx * ( xs[p] as number ) + bx );
            vs[2 * n + oy] = pxRound( ky * y + by );
            n++;
        }
    }

    knotGap = gap;
    return n;
}

// the same for non-affine scales (log, asinh, custom)
function collectSlow( g: Geom, vs: Float32Array, iFr: number, iTo: number ){
    const ys = g.values( Math.min( iFr, iTo + 1 ), Math.max( iFr, iTo - 1 ) );

    let n   = 0;
    let gap = false;

    for( let i = iFr; i != iTo; i += g.dir ){
        const p = g.head + i & g.mask;
        const y = ys[p];

        if( y == null || y !== y || y === g.gap ){
            if( y !== undefined ) gap = true;
        }else{
            vs[2 * n + ( g.hz ? 0 : 1 )] = g.pxX( g.dataX[p] as number );
            vs[2 * n + ( g.hz ? 1 : 0 )] = g.pxY( y );
            n++;
        }
    }

    knotGap = gap;
    return n;
}
