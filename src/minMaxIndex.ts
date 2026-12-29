/**
 * Block min/max index over a data array: range min / max / has-gap in O(log n) instead of O(n).
 *
 * The array is split into blocks of BLOCK physical slots under an iterative segment tree holding each node's min,
 * max and whether it holds a gap (null, NaN or the gap value the index was built for; undefined is an alignment hole
 * and is skipped). Superblocks of SUPER
 * slots carry a gap flag too, so gap searches skip clean stretches quickly. Queries scan the partial blocks at the
 * ends and combine whole blocks from the tree.
 *
 * Indexes live per array object (WeakMap). Upkeep is explicit: uPlot marks an array's index dirty when the client
 * may have rewritten it (setData / redraw) and patches the slots of the new rows of a ring.
 *
 * A build costs a full pass (~5 ns / value, about twice a plain scan, since per-block extremes defeat branch
 * prediction), so an index is only built for an array asked for in two different commits with no rewrite in
 * between. Data replaced every frame then never pays for it; static or streamed data gets it from its second frame.
 * A caller that would otherwise scan the whole range twice in this commit (y auto-ranging, then the pixel columns)
 * builds it at once (`now`): the build costs less than the two scans it replaces.
 *
 * A ring column's index is patched, not rebuilt, as rows arrive (mmStreamed), so it pays for itself over the frames:
 * it is built for windows down to 1/16 of the buffer, any other array's from half of it.
 */

import { CHUNK, chunkOf, type Gapped, NO_GAP, seeColumn } from './column';
import { max, min } from './math';

const SHIFT       = 5;
const BLOCK       = 1 << SHIFT;
const SUPER_SHIFT = 10;
const SUPER       = 1 << SUPER_SHIFT;

type Floats = Float32Array | Float64Array;

/** Whether 4 bytes hold every value of `arr`'s type exactly (8 would be four times a 2-byte column). */
export function isNarrow( arr: Arr ): boolean{
    return arr instanceof Float32Array || arr instanceof Int16Array || arr instanceof Uint16Array ||
           arr instanceof Int8Array || arr instanceof Uint8Array || arr instanceof Uint8ClampedArray;
}

/** A float array for copies or extremes of `arr`'s values, no wider than they need. */
export function floatsFor( arr: Arr, len: number ): Floats{
    return isNarrow( arr ) ? new Float32Array( len ) : new Float64Array( len );
}

export interface MinMaxIndex{
    /** array length the index covers */
    len: number;
    /** the value that marks a gap besides null / NaN; NaN: none */
    gap: number;
    /** block count = leaf offset; node i combines nodes 2i and 2i+1 (the iterative tree works for any m) */
    m: number;
    mn: Floats;
    mx: Floats;
    gp: Uint8Array;
    /** per-superblock gap flag */
    sgp: Uint8Array;
    /** needs a rebuild before use */
    dirty: boolean;
    /** commit in which the stale index was first asked for since the last rewrite, -1 if not since */
    asked: number;
}

type Arr = ArrayLike<number | null | undefined>;

const indexes  = new WeakMap<object, MinMaxIndex>();
const streamed = new WeakSet<object>();
const EMPTY_F = new Float64Array( 0 );
const EMPTY_U = new Uint8Array( 0 );

let commitNo = 0;
let eager    = false;

/** Bench hook: build on the first ask (identity checks render each scene once). */
export function setIdxEager( v: boolean ): void{ eager = v; }

/** Starts a new commit (see the build rule above). */
export function mmNextCommit(): void{ commitNo++; }

/** Query result: [min, max, gap]. min = Infinity / max = -Infinity when the range holds no value. */
export const mmOut: Float64Array<ArrayBuffer> = new Float64Array( 3 );

/** The client may have rewritten any slot of `arr`. */
export function mmInvalidate( arr: object ): void{
    const ix = indexes.get( arr );

    if( ix === undefined ) return;

    ix.dirty = true;
    ix.asked = -1;
}

/** `arr` is a ring column: its index will be patched as rows arrive. */
export function mmStreamed( arr: object ): void{ streamed.add( arr ); }

/** Physical slots [p0, p1] of `arr` were written: re-derives their blocks and the paths up the tree, each once. */
export function mmSlotsChanged( arr: Arr, p0: number, p1: number ): void{
    const ix = indexes.get( arr );

    if( ix === undefined || ix.dirty || p1 >= ix.len ) return;

    const b0 = p0 >> SHIFT;
    const b1 = p1 >> SHIFT;

    for( let b = b0; b <= b1; b++ ) leaf( ix, arr, b );

    // descending: with m not a power of two, a level's lower node can be the parent of a higher one
    for( let l = ix.m + b0 >> 1, r = ix.m + b1 >> 1; r > 0; l >>= 1, r >>= 1 )
        for( let node = r; node >= l && node > 0; node-- ) join( ix, node );

    for( let s = p0 >> SUPER_SHIFT; s <= p1 >> SUPER_SHIFT; s++ ) superFlag( ix, s );
}

/**
 * The index for `arr`, or undefined if there's none worth using for a query over `span` values: a stale index is
 * rebuilt only when the query covers enough of the array and the build rule above (or `now`) allows it.
 * `of.gapValue` is the value that marks a gap in this array besides null / NaN.
 */
export function mmIndex( arr: Arr, span: number, now = false, of: Gapped = NO_GAP ): MinMaxIndex | undefined{
    const len = arr.length;
    const gap = of.gapValue;

    let ix = indexes.get( arr );

    if( ix !== undefined && !ix.dirty && ix.len == len && Object.is( ix.gap, gap ) ) return ix;

    if( span * ( streamed.has( arr ) ? 16 : 2 ) < len ) return undefined;

    if( ix === undefined ){
        ix = { len: 0, gap, m: 0, mn: EMPTY_F, mx: EMPTY_F, gp: EMPTY_U, sgp: EMPTY_U, dirty: true, asked: -1 };
        indexes.set( arr, ix );
    }

    if( !eager && !now && ( ix.asked == -1 || ix.asked == commitNo ) ){
        ix.asked = commitNo;
        return undefined;
    }

    if( ix.len != len ){
        const m = max( 1, ( len + BLOCK - 1 ) >> SHIFT );

        ix.len = len;
        ix.m   = m;
        ix.mn  = floatsFor( arr, 2 * m );
        ix.mx  = floatsFor( arr, 2 * m );
        ix.gp  = new Uint8Array( 2 * m );
        ix.sgp = new Uint8Array( ( len >> SUPER_SHIFT ) + 1 );
    }

    ix.gap = gap;

    // with a gap value the leaves go through scan(): testing for it in the build loop costs arrays without one ~13%
    if( gap === gap ) for( let b = 0; b < ix.m; b++ ) leaf( ix, arr, b );
    else if( !seeColumn( arr ) ) buildLeaves( arr, 0, len, 0, ix.m, ix.m, ix.mn, ix.mx, ix.gp );
    else buildChunked( arr as Float32Array, ix );

    for( let node = ix.m - 1; node > 0; node-- ) join( ix, node );
    for( let s = 0; s < ix.sgp.length; s++ ) superFlag( ix, s );

    ix.dirty = false;
    ix.asked = -1;

    return ix;
}

/** min / max / gap of logical range [i, j] (i <= j) of a ring-mapped array into `mmOut`. */
export function mmQuery( ix: MinMaxIndex, arr: Arr, head: number, mask: number, i: number, j: number ): void{
    clearOut();

    const p0 = head + i & mask;
    const p1 = head + j & mask;

    if( p0 <= p1 )
        query( ix, arr, p0, p1 );
    else{
        // wraps the ring's physical end
        query( ix, arr, p0, ix.len - 1 );
        query( ix, arr, 0, p1 );
    }
}

/**
 * The first logical index from `i` walking in `dir` (up to `stop`, exclusive) whose value is a gap, else `stop`.
 * Gap-free superblocks and blocks that end before `stop` are skipped whole.
 */
export function mmNextGap( ix: MinMaxIndex, arr: Arr, head: number, mask: number, i: number, stop: number, dir: number ): number{
    const edge = dir == 1 ? 0 : BLOCK - 1;
    const gv   = ix.gap;

    for( ; i != stop; i += dir ){
        const p = head + i & mask;

        if( ( p & BLOCK - 1 ) == edge ){
            const run = cleanRun( ix, p, dir );
            const far = i + ( run - 1 ) * dir;

            if( run > 0 && ( dir == 1 ? far < stop : far > stop ) ){
                i = far;
                continue;
            }
        }

        const v = arr[p];

        if( v === null || v !== v || v === gv ) return i;
    }

    return stop;
}

/**
 * Length of the gap-free run that starts at physical slot `p` walking in `dir`: the aligned superblock or block that
 * `p` opens (p on its first slot for dir 1, its last for -1) when it lies wholly inside the array, else 0.
 * Blocks never straddle a ring's end, so the run is contiguous in logical order too.
 */
function cleanRun( ix: MinMaxIndex, p: number, dir: number ): number{
    if( opensRun( p, SUPER_SHIFT, dir, ix.len ) && ix.sgp[p >> SUPER_SHIFT] == 0 ) return SUPER;
    if( opensRun( p, SHIFT, dir, ix.len ) && ix.gp[ix.m + ( p >> SHIFT )] == 0 ) return BLOCK;

    return 0;
}

// whether `p` is the entry slot (walking in `dir`) of an aligned run of 1 << shift slots that ends inside [0, len)
function opensRun( p: number, shift: number, dir: number, len: number ){
    const last = ( 1 << shift ) - 1;

    return ( p & last ) == ( dir == 1 ? 0 : last ) && ( ( p >> shift ) + 1 << shift ) <= len;
}

// a typed column that isn't Float64 is built from a Float64 copy (see column.ts) taken a chunk at a time, so no
// copy as long as the column is left behind
let scratch: Float64Array | undefined;

function buildChunked( src: Float32Array, ix: MinMaxIndex ){
    const buf = scratch ??= new Float64Array( CHUNK );

    for( let b0 = 0; b0 < ix.m; b0 += CHUNK >> SHIFT ){
        const from = b0 << SHIFT;

        buf.set( chunkOf( src, from ) );
        buildLeaves( buf, from, ix.len, b0, min( ix.m, b0 + ( CHUNK >> SHIFT ) ), ix.m, ix.mn, ix.mx, ix.gp );
    }
}

// leaves [b0, b1) from `arr`, which holds the column from slot `base` on (an empty column keeps one leaf); argument-only
// so the loop state stays in registers. A loop per block builds ~1.5× faster than one flat loop testing for block ends.
function buildLeaves( arr: Arr, base: number, len: number, b0: number, b1: number, m: number, mnA: Floats, mxA: Floats, gpA: Uint8Array ){
    for( let b = b0; b < b1; b++ ){
        const end = min( len, b + 1 << SHIFT ) - base;

        let mn  = Infinity;
        let mx  = -Infinity;
        let gap = 0;

        for( let p = ( b << SHIFT ) - base; p < end; p++ ){
            const v = arr[p];

            if( v == null || v !== v ){
                if( v !== undefined ) gap = 1;
            }else{
                if( v < mn ) mn = v;
                if( v > mx ) mx = v;
            }
        }

        mnA[m + b] = mn;
        mxA[m + b] = mx;
        gpA[m + b] = gap;
    }
}

function leaf( ix: MinMaxIndex, arr: Arr, b: number ){
    clearOut();
    scan( arr, ix.gap, b << SHIFT, min( ( b + 1 ) << SHIFT, ix.len ) - 1 );

    ix.mn[ix.m + b] = mmOut[0];
    ix.mx[ix.m + b] = mmOut[1];
    ix.gp[ix.m + b] = mmOut[2];
}

function join( ix: MinMaxIndex, node: number ){
    const l = node << 1;
    const r = l + 1;

    ix.mn[node] = ix.mn[l] < ix.mn[r] ? ix.mn[l] : ix.mn[r];
    ix.mx[node] = ix.mx[l] > ix.mx[r] ? ix.mx[l] : ix.mx[r];
    ix.gp[node] = ix.gp[l] | ix.gp[r];
}

function superFlag( ix: MinMaxIndex, s: number ){
    const b0 = s << SUPER_SHIFT - SHIFT;
    const b1 = min( ix.m, b0 + ( SUPER >> SHIFT ) );

    let gap = 0;

    for( let b = b0; b < b1; b++ ) gap |= ix.gp[ix.m + b];

    ix.sgp[s] = gap;
}

function clearOut(){
    mmOut[0] = Infinity;
    mmOut[1] = -Infinity;
    mmOut[2] = 0;
}

// physical inclusive range [p0, p1], accumulated into mmOut
function query( ix: MinMaxIndex, arr: Arr, p0: number, p1: number ){
    const b0 = p0 >> SHIFT;
    const b1 = p1 >> SHIFT;

    if( b1 - b0 < 2 ){
        scan( arr, ix.gap, p0, p1 );
        return;
    }

    scan( arr, ix.gap, p0, ( ( b0 + 1 ) << SHIFT ) - 1 );
    scan( arr, ix.gap, b1 << SHIFT, p1 );

    const mnA = ix.mn;
    const mxA = ix.mx;
    const gpA = ix.gp;

    let mn  = mmOut[0];
    let mx  = mmOut[1];
    let gap = mmOut[2];

    // whole blocks b0+1 .. b1-1 as the half-open node range [l, r)
    let l = ix.m + b0 + 1;
    let r = ix.m + b1;

    while( l < r ){
        if( l & 1 ){
            if( mnA[l] < mn ) mn = mnA[l];
            if( mxA[l] > mx ) mx = mxA[l];
            gap |= gpA[l];
            l++;
        }

        if( r & 1 ){
            r--;
            if( mnA[r] < mn ) mn = mnA[r];
            if( mxA[r] > mx ) mx = mxA[r];
            gap |= gpA[r];
        }

        l >>= 1;
        r >>= 1;
    }

    mmOut[0] = mn;
    mmOut[1] = mx;
    mmOut[2] = gap;
}

// physical inclusive range [p0, p1], accumulated into mmOut
function scan( arr: Arr, gv: number, p0: number, p1: number ){
    let mn  = mmOut[0];
    let mx  = mmOut[1];
    let gap = mmOut[2];

    for( let p = p0; p <= p1; p++ ){
        const v = arr[p];

        if( v == null || v !== v || v === gv ){
            if( v !== undefined ) gap = 1;
        }else{
            if( v < mn ) mn = v;
            if( v > mx ) mx = v;
        }
    }

    mmOut[0] = mn;
    mmOut[1] = mx;
    mmOut[2] = gap;
}
