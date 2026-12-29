import { describe, expect, test } from 'vitest';
import { closestIdx, join, minMaxOut, scanMinMax } from '../src/data';

const RING = 0xFFFFFFFF;

describe( 'join', () => {
    test( 'tables sharing x concatenate their y columns', () => {
        expect( join( [ [ [ 1, 2, 3 ], [ 10, 20, 30 ] ], [ [ 1, 2, 3 ], [ 5, null, 7 ] ] ] ) ).toEqual( [ [ 1, 2, 3 ], [ 10, 20, 30 ], [ 5, null, 7 ] ] );
    } );

    test( 'a shared unsorted x is sorted together with its columns', () => {
        expect( join( [ [ [ 3, 1, 2 ], [ 30, 10, 20 ] ], [ [ 3, 1, 2 ], [ 7, 5, 6 ] ] ] ) ).toEqual( [ [ 1, 2, 3 ], [ 10, 20, 30 ], [ 5, 6, 7 ] ] );
    } );

    test( 'different x values outer-join, missing points are undefined (alignment holes)', () => {
        expect( join( [ [ [ 1, 3 ], [ 10, 30 ] ], [ [ 2, 3 ], [ 200, 300 ] ] ] ) ).toEqual( [ [ 1, 2, 3 ], [ 10, undefined, 30 ], [ undefined, 200, 300 ] ] );
    } );

    test( 'unsorted tables and repeated x values join the same way; a later repeat wins', () => {
        expect( join( [ [ [ 5, 1, 5 ], [ 50, 10, 51 ] ], [ [ 3, 3 ], [ 1, 2 ] ], [ [ 1 ], [ null ] ] ] ) ).toEqual( [ [ 1, 3, 5 ], [ 10, undefined, 51 ], [ undefined, 2, undefined ], [ null, undefined, undefined ] ] );
    } );

    test( 'null gaps survive the outer join', () => {
        expect( join( [ [ [ 1, 2 ], [ null, 20 ] ], [ [ 2, 3 ], [ 200, 300 ] ] ] ) ).toEqual( [ [ 1, 2, 3 ], [ null, 20, undefined ], [ undefined, 200, 300 ] ] );
    } );
} );

describe( 'scanMinMax', () => {
    const scan = ( data: ( number | null | undefined )[], sorted = 0, log = false, head = 0, mask = RING, i0 = 0, i1 = data.length - 1 ) => {
        scanMinMax( data, i0, i1, sorted, log, head, mask );
        return [ minMaxOut[0], minMaxOut[1] ];
    };

    test( 'skips null, undefined and NaN', () => expect( scan( [ 5, null, NaN, -3, undefined, 8 ] ) ).toEqual( [ -3, 8 ] ) );
    test( 'no values: [Infinity, -Infinity]', () => expect( scan( [ null, undefined, NaN ] ) ).toEqual( [ Infinity, -Infinity ] ) );
    test( 'sorted data reads its first and last values past the gaps', () => expect( scan( [ null, 2, 4, 9, null ], 1 ) ).toEqual( [ 2, 9 ] ) );
    test( 'descending sorted data', () => expect( scan( [ 9, 4, 2 ], -1 ) ).toEqual( [ 2, 9 ] ) );
    test( 'log scales ignore values <= 0', () => expect( scan( [ -5, 0, 3, 7 ], 0, true ) ).toEqual( [ 3, 7 ] ) );

    test( 'a ring buffer reads logical indices from its head', () => {
        // physical [ 40, 50, 60, 70, 10, 20, 30, 0 ]: head 4, logical 0..5 = 10 20 30 0 40 50
        expect( scan( [ 40, 50, 60, 70, 10, 20, 30, 0 ], 0, false, 4, 7, 0, 5 ) ).toEqual( [ 0, 50 ] );
    } );
} );

describe( 'closestIdx', () => {
    test( 'the nearest value, ties to the lower index', () => {
        expect( closestIdx( 4, [ 1, 3, 5, 7 ] ) ).toBe( 1 );
        expect( closestIdx( 4.1, [ 1, 3, 5, 7 ] ) ).toBe( 2 );
        expect( closestIdx( -10, [ 1, 3, 5, 7 ] ) ).toBe( 0 );
        expect( closestIdx( 99, [ 1, 3, 5, 7 ] ) ).toBe( 3 );
    } );
} );
