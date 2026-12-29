import { describe, expect, test } from 'vitest';
import { mmIndex, mmOut, mmQuery, mmSlotsChanged, setIdxEager } from '../src/minMaxIndex';

// deterministic pseudo-random numbers (mulberry32)
function rng( seed: number ){
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul( seed ^ seed >>> 15, 1 | seed );
        t     = t + Math.imul( t ^ t >>> 7, 61 | t ) ^ t;
        return ( ( t ^ t >>> 14 ) >>> 0 ) / 4294967296;
    };
}

// values with runs of null / NaN gaps
function walk( len: number, seed: number ): ( number | null )[]{
    const r   = rng( seed );
    const out = new Array<number | null>( len );
    let v     = 0;

    for( let i = 0; i < len; i++ ){
        v     += r() - 0.5;
        out[i] = r() < 0.02 ? null : r() < 0.01 ? NaN : v;
    }

    return out;
}

// the reference: a plain scan of logical [i, j]
function brute( arr: ArrayLike<number | null>, head: number, mask: number, i: number, j: number ){
    let lo = Infinity, hi = -Infinity;

    for( let k = i; k <= j; k++ ){
        const v = arr[head + k & mask];

        if( v == null || v !== v ) continue;
        if( v < lo ) lo = v;
        if( v > hi ) hi = v;
    }

    return [ lo, hi ];
}

describe( 'block min/max index', () => {
    setIdxEager( true );

    test( 'matches a scan over random ranges of a plain array', () => {
        const arr = walk( 20000, 1 );
        const ix  = mmIndex( arr, arr.length )!;
        const r   = rng( 2 );

        for( let n = 0; n < 2000; n++ ){
            const a = Math.floor( r() * arr.length ), b = Math.floor( r() * arr.length );
            const i = Math.min( a, b ), j = Math.max( a, b );

            mmQuery( ix, arr, 0, 0xFFFFFFFF, i, j );
            expect( [ mmOut[0], mmOut[1] ] ).toEqual( brute( arr, 0, 0xFFFFFFFF, i, j ) );
        }
    } );

    test( 'matches a scan across a ring buffer\'s wrap', () => {
        const cap = 8192, mask = cap - 1, head = 6000;
        const arr = walk( cap, 3 );
        const ix  = mmIndex( arr, cap )!;
        const r   = rng( 4 );

        for( let n = 0; n < 2000; n++ ){
            const a = Math.floor( r() * cap ), b = Math.floor( r() * cap );
            const i = Math.min( a, b ), j = Math.max( a, b );

            mmQuery( ix, arr, head, mask, i, j );
            expect( [ mmOut[0], mmOut[1] ] ).toEqual( brute( arr, head, mask, i, j ) );
        }
    } );

    test( 'a slot patched with mmSlotsChanged is seen by the next query', () => {
        const arr = walk( 4096, 5 );
        const ix  = mmIndex( arr, arr.length )!;

        arr[1234] = 1e9;
        mmSlotsChanged( arr, 1234, 1234 );
        mmQuery( ix, arr, 0, 0xFFFFFFFF, 1000, 2000 );
        expect( mmOut[1] ).toBe( 1e9 );

        arr[1234] = null;
        mmSlotsChanged( arr, 1234, 1234 );
        mmQuery( ix, arr, 0, 0xFFFFFFFF, 1000, 2000 );
        expect( [ mmOut[0], mmOut[1] ] ).toEqual( brute( arr, 0, 0xFFFFFFFF, 1000, 2000 ) );
    } );
} );
