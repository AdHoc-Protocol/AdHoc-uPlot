import { hasValue } from '../data';
import { BAND_CLIP_FILL, colGap, colIdx, colIn, colMax, colMin, colOut, columns, colX, finishPaths, Geom, newLine, seriesGaps, trimmed, trimToValues } from './utils';
import type { uPlot } from '../uPlot';

/**
 * Stepped (staircase) lines for digital-style signals.
 *   align   1: hold each value until the next x (step after), -1: step before
 *   ascDesc: draw the risers / fallers at gap boundaries
 *   extend:  run the first / last step out to the plot edge
 *
 * Dense snapped lines (pxAlign 1) go column by column: everything inside one pixel column is vertical at that x, so
 * an interior column reduces to entry, min, max and exit - same pixels, ≤ 5 vertices per column however dense the
 * data. The end columns keep every point: there the line ends in a cap, not a join, so the point order shows.
 */
export function stepped( opts?: uPlot.Series.SteppedPathBuilderOpts ): uPlot.Series.PathBuilder{
    const align   = opts?.align ?? 1;
    const ascDesc = opts?.ascDesc ?? false;
    const extend  = opts?.extend ?? false;
    const g       = new Geom();

    return ( u: uPlot, seriesIdx: number, idx0: number, idx1: number ) => {
        g.resolve( u, seriesIdx );

        if( !trimToValues( g, idx0, idx1 ) ) return { stroke: new Path2D(), flags: BAND_CLIP_FILL };

        idx0 = trimmed.idx0;
        idx1 = trimmed.idx1;

        const p0     = g.head + ( g.dir == 1 ? idx0 : idx1 ) & g.mask;
        const firstX = g.pxX( g.dataX[p0] as number );
        const firstY = g.pxY( g.dataY[p0] as number );
        const extFr  = extend && align == -1;
        const extTo  = extend && align == 1;

        newLine( g.series );

        if( extFr ) g.vertex( g.xOff, firstY );

        g.vertex( firstX, firstY );

        const lastX  = g.series.pxAlign == 1 && idx1 - idx0 >= g.xDim * 2 ?
                       stepColumns( g, idx0, idx1, align, firstX, firstY ) :
                       stepPoints( g, idx0, idx1, align, firstX, firstY );
        const frX    = extFr ? g.xOff : firstX;
        const toX    = extTo ? g.xOff + g.xDim : lastX;
        const gaps   = seriesGaps( g, idx0, idx1, lastGap, opts?.alignGaps ?? g.series.alignGaps ?? 0 );

        if( extTo ) g.vertex( toX, lastY );

        if( gaps !== undefined ){
            // widen / narrow the clips by half a stroke so risers at gap edges show (ascDesc) or don't
            const half  = g.series.width * u.pxRatio / 2;
            const frOff = ascDesc || align == 1 ? half : -half;
            const toOff = ascDesc || align == -1 ? -half : half;

            for( const gap of gaps ){
                gap[0] += frOff;
                gap[1] += toOff;
            }
        }

        return finishPaths( u, seriesIdx, g, frX, firstY, toX, idx0, idx1, gaps );
    };
}

// end state of the last step pass: last y px and whether a gap was met
let lastY   = 0;
let lastGap = false;

// one step per value of logical range [idx0, idx1] from (prevX, prevY); returns the last x px
function stepPoints( g: Geom, idx0: number, idx1: number, align: number, prevX: number, prevY: number ){
    const { dataX, head, mask, dir, gap: gv } = g;
    const dataY                             = g.values( idx0, idx1 );

    let gap = false;

    for( let i = dir == 1 ? idx0 : idx1; i >= idx0 && i <= idx1; i += dir ){
        const p = head + i & mask;
        const v = dataY[p];

        if( !hasValue( v, gv ) ){
            if( v !== undefined ) gap = true;
            continue;
        }

        const x = g.pxX( dataX[p] as number );
        const y = g.pxY( v );

        // a flat run needs no riser vertex
        if( y != prevY ) align == 1 ? g.vertex( x, prevY ) : g.vertex( prevX, y );

        g.vertex( x, y );

        prevY = y;
        prevX = x;
    }

    lastY   = prevY;
    lastGap = gap;

    return prevX;
}

// one step per interior pixel column: riser into the column's entry value, then its min / max excursions, then its
// exit. The first and last columns step through every point. Starts at the range's first point (prevX, prevY).
function stepColumns( g: Geom, idx0: number, idx1: number, align: number, prevX: number, prevY: number ){
    const n   = columns( g, idx0, idx1 );
    const dir = g.dir;
    const gap = colGap;

    // first column, point by point
    const end0 = n > 1 ? colIdx[1] - dir : ( dir == 1 ? idx1 : idx0 );

    prevX = stepPoints( g, dir == 1 ? idx0 : end0, dir == 1 ? end0 : idx1, align, prevX, prevY );
    prevY = lastY;

    if( n > 1 ){
        for( let c = 1; c < n - 1; c++ ){
            const x    = colX[c];
            const inY  = g.pxY( colIn[c] );
            const outY = g.pxY( colOut[c] );

            if( inY != prevY ) align == 1 ? g.vertex( x, prevY ) : g.vertex( prevX, inY );

            g.vertex( x, inY );

            if( colMin[c] != colMax[c] ){
                const minY = g.pxY( colMin[c] );
                const maxY = g.pxY( colMax[c] );

                if( minY != inY && minY != outY ) g.vertex( x, minY );
                if( maxY != inY && maxY != outY ) g.vertex( x, maxY );

                g.vertex( x, outY );
            }

            prevY = outY;
            prevX = x;
        }

        // last column, point by point
        const fr = colIdx[n - 1];

        prevX = stepPoints( g, dir == 1 ? fr : idx0, dir == 1 ? idx1 : fr, align, prevX, prevY );
    }

    // the columns pass covered the whole range; the point passes only its ends
    lastGap = gap;

    return prevX;
}
