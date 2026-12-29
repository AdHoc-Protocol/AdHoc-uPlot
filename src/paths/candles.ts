// Candlesticks and OHLC bars, drawn by the close series from its own values and the open / high / low columns.
// Candles closer than 3 css px are merged per 3 px bucket (first open, highest high, lowest low, last close).

import { abs, clamp, floor, inf, max, min, round } from '../math';
import { mmIndex } from '../minMaxIndex';
import { bucketEnd, ext, extrema } from './dense';
import { type Arr, Chunks, Geom, rectH, rectV, seriesY } from './utils';
import type { uPlot } from '../uPlot';

// the candle being drawn (typed: a double in a module variable boxes on every write)
const bar   = new Float64Array( 4 );
const OPEN = 0, HIGH = 1, LOW = 2, CLOSE = 3;

// the first value from i towards j, undefined if there is none
function firstValue( ys: Arr, gap: number, head: number, mask: number, i: number, j: number, step: number ){
    for( ; ; i += step ){
        const y = ys[head + i & mask];

        if( y != null && y === y && y !== gap ) return y;
        if( i == j ) return undefined;
    }
}

/** Candlestick / OHLC builder for the close series; give the open, high and low series `paths: () => undefined`. */
export function candles( {
    ohlc,
    style = 'candle',
    up    = "#4ab650",
    down  = "#e54245",
    size  = [ 0.7, 20, 1 ],
}: uPlot.Series.CandlesPathBuilderOpts = {} ): uPlot.Series.PathBuilder{
    const g = new Geom();

    return ( u, seriesIdx, idx0, idx1 ) => {
        g.resolve( u, seriesIdx );

        const { head, mask, hz } = g;
        const xs                 = g.dataX;
        const span               = idx1 - idx0 + 1;

        if( span <= 0 ) return undefined;

        const [ oi, hi, li ] = ohlc ?? [ seriesIdx - 3, seriesIdx - 2, seriesIdx - 1 ];
        const os             = seriesY( u, oi );
        const hs             = seriesY( u, hi );
        const ls             = seriesY( u, li );
        const cs             = g.dataY;
        const og             = u.series[oi].gapValue;
        const hg             = u.series[hi].gapValue;
        const lg             = u.series[li].gapValue;
        const cg             = g.gap;

        const { pxRatio } = u;
        const rect        = hz ? rectH : rectV;
        const wick        = max( 1, round( g.series.width * pxRatio ) );
        const first       = g.posX( xs[head + idx0 & mask] as number );
        const lastPx      = g.posX( xs[head + idx1 & mask] as number );
        const sgn         = first > lastPx ? -1 : 1;

        const upPaths   = new Chunks();
        const downPaths = new Chunks();

        const draw = ( center: number, wid: number ) => {
            const path = ( bar[CLOSE] >= bar[OPEN] ? upPaths : downPaths ).next();
            const yh   = g.pxY( bar[HIGH] );
            const yl   = g.pxY( bar[LOW] );
            const yo   = g.pxY( bar[OPEN] );
            const yc   = g.pxY( bar[CLOSE] );
            const lft  = round( center - wid / 2 );
            const mid  = round( center - wick / 2 );

            rect( path, mid, min( yh, yl ), wick, max( 1, abs( yl - yh ) ) );

            if( style == 'candle' )
                rect( path, lft, min( yo, yc ), wid, max( 1, abs( yc - yo ) ) );
            else{
                // open ticks towards the past, close towards the future
                const half = max( 1, round( wid / 2 ) );

                rect( path, sgn == 1 ? mid - half : mid + wick, round( yo - wick / 2 ), half, wick );
                rect( path, sgn == 1 ? mid + wick : mid - half, round( yc - wick / 2 ), half, wick );
            }
        };

        const spacing = span > 1 ? abs( lastPx - first ) / ( span - 1 ) : g.xDim;

        if( spacing < 3 * pxRatio ){
            const bucket = max( 2, round( 3 * pxRatio ) );
            const hix    = mmIndex( hs, span, false, u.series[hi] );
            const lix    = mmIndex( ls, span, false, u.series[li] );

            for( let i = idx0; i <= idx1; ){
                const col = floor( ( g.posX( xs[head + i & mask] as number ) - g.xOff ) / bucket );
                const lft = g.xOff + col * bucket;
                const end = bucketEnd( g, i, idx1, sgn, sgn == 1 ? lft + bucket : -lft + 1e-6 );
                const o   = firstValue( os, og, head, mask, i, end, 1 );
                const c   = firstValue( cs, cg, head, mask, end, i, -1 );

                extrema( hs, hix, head, mask, i, end, hg );
                bar[HIGH] = ext[1];
                extrema( ls, lix, head, mask, i, end, lg );
                bar[LOW] = ext[0];

                if( o !== undefined && c !== undefined && bar[HIGH] > -inf && bar[LOW] < inf ){
                    bar[OPEN]  = o;
                    bar[CLOSE] = c;
                    draw( lft + bucket / 2, bucket - 1 );
                }

                i = end + 1;
            }
        }else{
            // body width from the narrowest step between neighbours
            let step = g.xDim;

            for( let i = idx0 + 1, prev = first; i <= idx1; i++ ){
                const px    = g.posX( xs[head + i & mask] as number );
                const delta = abs( px - prev );

                if( delta > 0 && delta < step ) step = delta;

                prev = px;
            }

            const wid = max( 1, round( clamp( step * size[0], ( size[2] ?? 1 ) * pxRatio, ( size[1] ?? inf ) * pxRatio ) ) );

            for( let i = idx0; i <= idx1; i++ ){
                const p = head + i & mask;
                const o = os[p];
                const h = hs[p];
                const l = ls[p];
                const c = cs[p];

                if( o == null || h == null || l == null || c == null || o + h + l + c !== o + h + l + c || o === og || h === hg || l === lg || c === cg ) continue;

                bar[OPEN]  = o;
                bar[HIGH]  = h;
                bar[LOW]   = l;
                bar[CLOSE] = c;
                draw( g.posX( xs[p] as number ), wid );
            }
        }

        return { fill: new Map( [ [ up, upPaths.paths ], [ down, downPaths.paths ] ] ), flags: 0, _width: 0 };
    };
}
