// Data scans over ring-mapped arrays (logical index i lives at physical slot `head + i & mask`), and join().

/**
 * A value counts as present unless it's null, undefined, NaN (Float64Array buffers mark gaps with NaN) or `gap`, the
 * series' gapValue (integer columns can't hold NaN). No gap value is NaN, which equals nothing.
 */
export const hasValue = ( v: number | null | undefined, gap: number = NaN ): v is number => v != null && v === v && v !== gap;

/** Binary search for the index of the value closest to `num` in an ascending (non-ring) array. */
export function closestIdx( num: number, arr: ArrayLike<number>, lo = 0, hi: number = arr.length - 1 ): number{
    while( 1 < hi - lo ){
        const mid = ( lo + hi ) >> 1;

        if( arr[mid] < num ) lo = mid;
        else                 hi = mid;
    }

    return num - arr[lo] <= arr[hi] - num ? lo : hi;
}

/** Result of `scanMinMax`: [min, max], [Infinity, -Infinity] when the range holds no value. */
export const minMaxOut: Float64Array<ArrayBuffer> = new Float64Array( 2 );

/**
 * min/max of the values in logical range [i0, i1] into `minMaxOut`.
 * `sorted` 1 / -1 (ascending / descending) reads only the edges; `log` ignores values <= 0; `gap` as in hasValue.
 */
export function scanMinMax( data: ArrayLike<number | null | undefined>, i0: number, i1: number, sorted: number, log: boolean, head: number, mask: number, gap: number = NaN ): void{
    let lo = Infinity;
    let hi = -Infinity;

    if( sorted != 0 ){
        let a = i0;
        let b = i1;

        while( a <= b && !isUsable( data[head + a & mask], log, gap ) ) a++;
        while( b >= a && !isUsable( data[head + b & mask], log, gap ) ) b--;

        const va = data[head + a & mask];
        const vb = data[head + b & mask];

        if( a <= b && isUsable( va, log, gap ) && isUsable( vb, log, gap ) ){
            lo = sorted == 1 ? va : vb;
            hi = sorted == 1 ? vb : va;
        }
    }else{
        // NaN never wins a comparison, so only null/undefined need an explicit skip
        for( let i = i0; i <= i1; i++ ){
            const v = data[head + i & mask];

            // (the gap value is checked only for a new extreme: a comparison per value cost ~19%)
            if( v != null && ( !log || v > 0 ) ){
                if( v < lo && v !== gap ) lo = v;
                if( v > hi && v !== gap ) hi = v;
            }
        }
    }

    minMaxOut[0] = lo;
    minMaxOut[1] = hi;
}

function isUsable( v: number | null | undefined, log: boolean, gap: number ): v is number{
    return hasValue( v, gap ) && ( !log || v > 0 );
}

// ---- join ----

// what join() does with a series' explicit nulls
const NULL_REMOVE = 0; // drop: the slot stays undefined (an alignment hole, bridged when drawing)
const NULL_RETAIN = 1; // keep: the slot holds null (a gap)
const NULL_EXPAND = 2; // keep, and turn adjacent alignment holes into gaps too

type Table = [ xs: number[], ...ys: ( number | null | undefined )[][] ];

/**
 * Outer-joins tables [[x, y1, y2...], ...] on their x values into one aligned table.
 * `nullModes[table][series]` picks NULL_REMOVE / NULL_RETAIN (default) / NULL_EXPAND per series.
 */
export function join( tables: Table[], nullModes?: number[][] ): Table{
    // shared x: concatenate the y columns
    if( allXSame( tables ) ){
        const table: Table = [ tables[0][0], ...tables.flatMap( t => t.slice( 1 ) ) ];

        return isSorted( table[0] ) ? table : sortCols( table );
    }

    tables = tables.map( t => isSorted( t[0] ) ? t : sortCols( t ) );

    // union of the sorted x columns, merged pairwise (O(n log k) for k tables)
    let cols = tables.map( t => t[0] );

    while( cols.length > 1 ){
        const next: number[][] = [];

        for( let i = 0; i < cols.length; i += 2 ) next.push( i + 1 < cols.length ? union( cols[i], cols[i + 1] ) : cols[i] );

        cols = next;
    }

    // union() also drops repeats within one column (a lone table gets it against nothing)
    const xs0         = tables.length > 1 ? cols[0] : union( cols[0], [] );
    const data: Table = [ xs0 ];
    const alignedLen  = xs0.length;

    for( let ti = 0; ti < tables.length; ti++ ){
        const t  = tables[ti];
        const xs = t[0];

        for( let si = 1; si < t.length; si++ ){
            const ys       = t[si];
            const yVals    = Array( alignedLen ).fill( undefined );
            const nullMode = nullModes ? nullModes[ti][si] : NULL_RETAIN;
            const nullIdxs = [];

            for( let i = 0, a = 0; i < ys.length; i++ ){
                const y = ys[i];

                while( xs0[a] < xs[i] ) a++;

                if( y === null ){
                    if( nullMode != NULL_REMOVE ){
                        yVals[a] = null;
                        if( nullMode == NULL_EXPAND ) nullIdxs.push( a );
                    }
                }else
                    yVals[a] = y;
            }

            expandNulls( yVals, nullIdxs, alignedLen );
            data.push( yVals );
        }
    }

    return data;
}

function isSorted( xs: number[] ){
    for( let i = 1; i < xs.length; i++ ) if( xs[i] < xs[i - 1] ) return false;

    return true;
}

// the values of two ascending arrays, ascending and without repeats
function union( a: number[], b: number[] ){
    const out: number[] = [];

    for( let i = 0, j = 0; i < a.length || j < b.length; ){
        const x = j == b.length || i < a.length && a[i] <= b[j] ? a[i++] : b[j++];

        if( out.length == 0 || x !== out[out.length - 1] ) out.push( x );
    }

    return out;
}

// spreads each null over the alignment holes on both sides of it
function expandNulls( yVals: ( number | null | undefined )[], nullIdxs: number[], alignedLen: number ){
    for( let i = 0, lastNullIdx = -1; i < nullIdxs.length; i++ ){
        const nullIdx = nullIdxs[i];

        if( nullIdx <= lastNullIdx ) continue;

        let xi = nullIdx - 1;
        while( 0 <= xi && yVals[xi] == null ) yVals[xi--] = null;

        xi = nullIdx + 1;
        while( xi < alignedLen && yVals[xi] == null ) yVals[lastNullIdx = xi++] = null;
    }
}

function sortCols( [ xs, ...ys ]: Table ): Table{
    const idxs = Array.from( xs, ( _, i ) => i );

    idxs.sort( ( a, b ) => xs[a] - xs[b] );

    return [ idxs.map( i => xs[i] ), ...ys.map( col => idxs.map( i => col[i] ) ) ];
}

function allXSame( tables: Table[] ){
    const xs0 = tables[0][0];

    for( let i = 1; i < tables.length; i++ ){
        const xs = tables[i][0];

        if( xs.length != xs0.length ) return false;

        if( xs != xs0 ) for( let j = 0; j < xs0.length; j++ ) if( xs[j] != xs0[j] ) return false;
    }

    return true;
}
