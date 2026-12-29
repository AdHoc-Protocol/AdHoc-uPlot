// Helpers of the block renderers (lanes, candles) for data denser than the pixels: find where a pixel bucket ends
// without visiting its samples, and take its extremes (from the block min/max index when there is one).

import { inf } from '../math';
import { type MinMaxIndex, mmOut, mmQuery } from '../minMaxIndex';
import type { Arr, Geom } from './utils';

/** Output of extrema(): min, max (inf / -inf without values) and whether there's a null / NaN / gap value. */
export const ext: Float64Array<ArrayBuffer> = new Float64Array( 3 );

export function extrema( ys: Arr, ix: MinMaxIndex | undefined, head: number, mask: number, i0: number, i1: number, gapValue: number ): void{
    if( ix !== undefined ){
        mmQuery( ix, ys, head, mask, i0, i1 );
        ext[0] = mmOut[0];
        ext[1] = mmOut[1];
        ext[2] = +mmOut[2];
        return;
    }

    // accumulated in the typed output: a double in a local boxes on every write
    let gap = 0;

    ext[0] = inf;
    ext[1] = -inf;

    for( let i = i0; i <= i1; i++ ){
        const y = ys[head + i & mask];

        if( y === undefined ) continue;

        if( y === null || y !== y || y === gapValue ) gap = 1;
        else{
            if( y < ext[0] ) ext[0] = y;
            if( y > ext[1] ) ext[1] = y;
        }
    }

    ext[2] = gap;
}

/**
 * The last logical index in [i, iTo] with `sgn * x px < lim`, which i must satisfy; `sgn` is the direction of px
 * along the data. Gallops, so a bucket costs the log of its length.
 */
export function bucketEnd( g: Geom, i: number, iTo: number, sgn: number, lim: number ): number{
    const { dataX: xs, head, mask } = g;

    let lo = i;
    let hi = iTo + 1;

    for( let step = 1; lo + step <= iTo; step *= 2 ){
        if( sgn * g.posX( xs[head + lo + step & mask] as number ) >= lim ){
            hi = lo + step;
            break;
        }

        lo += step;
    }

    while( hi - lo > 1 ){
        const mid = ( lo + hi ) >> 1;

        if( sgn * g.posX( xs[head + mid & mask] as number ) >= lim ) hi = mid;
        else lo = mid;
    }

    return lo;
}
