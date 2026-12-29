import { describe, expect, test } from 'vitest';
import { findIncr, numAxisVals, numIncrs } from '../src/axis';
import { isolatedIdxs } from '../src/paths/isolated';
import { NO_GAP } from '../src/column';
import type { uPlot } from '../src/uPlot';

describe( 'tiny ranges', () => {
    test( 'ticks around 1e-20', () => {
        const [ incr ] = findIncr( 1e-20, 3e-20, numIncrs, 300, 30, [ 0, 0 ] );

        expect( incr ).toBeGreaterThan( 0 );
        expect( incr ).toBeLessThanOrEqual( 5e-21 );
    } );

    test( 'their labels stay distinct', () => {
        const u = undefined as unknown as uPlot;

        expect( numAxisVals( u, [ 0, 1e-20, 1.5e-20, undefined ], 0, 30, 5e-21 ) ).toEqual( [ '0', '1e-20', '1.5e-20', '' ] );
        expect( new Set( numAxisVals( u, [ 1.0001, 1.0002, 1.0003 ], 0, 30, 1e-4 ) ).size ).toBe( 3 );
    } );
} );

describe( 'isolatedIdxs: values alone between gaps', () => {
    const all = ( ys: ( number | null | undefined )[], head = 0 ) => isolatedIdxs( ys, head, ys.length - 1, ys.length, 0, ys.length - 1, true, NO_GAP );

    test( 'between nulls / NaN and at the ends, alignment holes aside', () => {
        expect( all( [ 1, null, 2, 3, null, 4, NaN, 5 ] ) ).toEqual( [ 0, 5, 7 ] );
        expect( all( [ null, undefined, 1, undefined, null, 2, 2, null ] ) ).toEqual( [ 2 ] );
        expect( all( [ 1, 2, 3, 4 ] ) ).toBeUndefined();
    } );

    test( 'on a wrapped ring', () => {
        // logical order from slot 3: 9, null, 7, 8
        expect( all( [ null, 7, 8, 9 ], 3 ) ).toEqual( [ 0 ] );
    } );

    test( 'without a gap only a lone value counts', () => {
        expect( isolatedIdxs( [ null, 5, null, null ], 0, 3, 4, 0, 3, false, NO_GAP ) ).toEqual( [ 1 ] );
        expect( isolatedIdxs( [ 1, 2, 3, 4 ], 0, 3, 4, 0, 3, false, NO_GAP ) ).toBeUndefined();
    } );
} );
