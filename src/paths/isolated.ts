// Samples with a gap on both sides: a line between gaps has no length, so without a marker they are invisible.

import type { Gapped } from '../column';
import { mmIndex, mmNextGap } from '../minMaxIndex';
import type { Arr } from './utils';

const isValue = ( v: number | null | undefined, gap: number ) => v != null && v === v && v !== gap;

/**
 * Logical indices in [idx0, idx1] of values whose neighbours (alignment holes aside) are null / NaN / `of.gapValue` or missing;
 * undefined if there are none. With `gapped` false the data is known to hold no gap inside, and only a lone value
 * qualifies.
 */
export function isolatedIdxs( ys: Arr, head: number, mask: number, count: number, idx0: number, idx1: number, gapped: boolean, of: Gapped ): number[] | undefined{
    const gap = of.gapValue;

    if( !gapped ){
        while( idx0 <= idx1 && !isValue( ys[head + idx0 & mask], gap ) ) idx0++;
        while( idx1 > idx0 && !isValue( ys[head + idx1 & mask], gap ) ) idx1--;

        return idx0 == idx1 ? [ idx0 ] : undefined;
    }

    const ix   = mmIndex( ys, idx1 - idx0 + 1, false, of );
    const stop = idx1 + 1;

    let found: number[] | undefined;

    for( let i = idx0; i < stop; ){
        if( !isValue( ys[head + i & mask], gap ) ){
            i++;
            continue;
        }

        let prev = i - 1;
        let next = i + 1;

        while( prev >= 0 && ys[head + prev & mask] === undefined ) prev--;
        while( next < count && ys[head + next & mask] === undefined ) next++;

        const alone = next >= count || !isValue( ys[head + next & mask], gap );

        if( alone && ( prev < 0 || !isValue( ys[head + prev & mask], gap ) ) ) ( found ??= [] ).push( i );

        if( alone || next >= stop ) i = next;
        else if( ix !== undefined ) i = mmNextGap( ix, ys, head, mask, next, stop, 1 );
        else{
            for( i = next; i < stop; i++ ){
                const v = ys[head + i & mask];

                if( v === null || v !== v || v === gap ) break;
            }
        }
    }

    return found;
}
