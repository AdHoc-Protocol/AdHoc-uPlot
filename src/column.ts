/**
 * Value columns as the per-point loops read them: always Float64 (plain arrays as they are). A loop that has seen one
 * typed array kind is about twice as fast as one that has seen two, and past four kinds V8 makes its element read
 * generic for good, for every chart of the page (measured: a redraw of 200k points, 8 → 43 ms with eight column types).
 * So a window of any other type is copied into a shared Float64 buffer at the same physical slots - a native copy.
 * A column with a gap value gets NaN in its place: testing for it in the loops costs every series 6-19%.
 */

import { min } from './math';

type Arr = ArrayLike<number | null | undefined>;

/**
 * What says a column's gap value (NaN: none): a series, or NO_GAP. Passed in place of the number, which, fractional
 * as NaN is, would be boxed anew by every call that isn't inlined.
 */
export type Gapped = { readonly gapValue: number };

export const NO_GAP: Gapped = { gapValue: NaN };

type Typed = Float64Array | Float32Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Int8Array | Uint8Array | Uint8ClampedArray;

// a loop may read several columns at once (band edges, OHLC): each takes its own slot
const copies: Float64Array[]                  = [];
const plains: ( number | null | undefined )[][] = [];

// Copies go in aligned chunks of the source, through views made once per array: a view of the exact window would be a
// new object in every build
export const CHUNK = 1024;
const views = new WeakMap<Typed, Typed[]>();

/** The view of the CHUNK slots of `src` from `at` (a multiple of CHUNK) on. */
export function chunkOf( src: Typed, at: number ): Typed{
    let list = views.get( src );

    if( list === undefined ) views.set( src, list = [] );

    return list[at / CHUNK] ??= src.subarray( at, at + CHUNK );
}

// copies the chunks of `src` that cover slots [from, to) to the same slots of `out`
function copyChunks( src: Typed, out: Float64Array, from: number, to: number ): void{
    for( let at = from - from % CHUNK; at < to; at += CHUNK ) out.set( chunkOf( src, at ), at );
}

// typed array classes the loops have been asked for
const kinds = new Set<object>();

/**
 * Whether columns of three or more typed array types are in use: the block index reads raw columns, and past two types
 * that costs it enough that a scan of the Float64 copy wins up to a higher density.
 */
export function mixedColumns(): boolean{ return kinds.size > 2; }

/** Notes the type of column `ys`; true where the loops want a Float64 copy of it instead. */
export function seeColumn( ys: Arr ): boolean{
    if( !ArrayBuffer.isView( ys ) ) return false;

    kinds.add( ys.constructor );

    return !( ys instanceof Float64Array );
}

/** Frees the copy buffers: they are as long as the longest column read so far. */
export function releaseColumns(): void{ copies.length = plains.length = 0; }

/**
 * `ys` (ring buffers: logical i at physical slot (head + i) & mask) for reading logical range [idx0, idx1] at the same
 * slots, with no gap value in it. Valid until the next call for this `slot`.
 */
export function column( ys: Arr, of: Gapped, head: number, mask: number, idx0: number, idx1: number, slot = 0 ): Arr{
    const gap = of.gapValue;

    if( !ArrayBuffer.isView( ys ) ){
        if( gap !== gap ) return ys;

        const out = plains[slot] ??= [];

        for( let i = idx0; i <= idx1; i++ ){
            const p = head + i & mask;
            const v = ys[p];
            out[p]  = v === gap ? null : v;
        }

        return out;
    }

    const src = ys as Typed;

    kinds.add( src.constructor );

    if( gap !== gap && src instanceof Float64Array ) return src;

    const len = src.length;
    const n   = idx1 - idx0 + 1;

    let out = copies[slot];

    if( out === undefined || out.length < len ) copies[slot] = out = new Float64Array( len );

    if( n <= 0 ) return out;

    const p0  = head + idx0 & mask;
    const end = p0 + n;

    if( n < 64 )
        for( let i = idx0; i <= idx1; i++ ){
            const p = head + i & mask;
            out[p]  = src[p];
        }
    else if( 2 * n >= len )
        out.set( src );
    else{
        copyChunks( src, out, p0, min( end, len ) );

        if( end > len ) copyChunks( src, out, 0, end - len );
    }

    if( gap === gap )
        for( let i = idx0; i <= idx1; i++ ){
            const p = head + i & mask;

            if( out[p] === gap ) out[p] = NaN;
        }

    return out;
}
