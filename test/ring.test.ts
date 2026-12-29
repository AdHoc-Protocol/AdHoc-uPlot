import { describe, expect, it } from 'vitest';
import { Ring } from '../src/ring';

const rows = ( r: Ring, col: ArrayLike<number> ): number[][] =>
    Array.from( { length: r.count }, ( _, i ) => [ r.x[r.head + i & r.mask]!, col[r.head + i & r.mask]! ] );

const history = ( r: Ring, col: Uint16Array, times: number[] ): number => {
    r.reserve( times.length );
    times.forEach( ( t, i ) => { const at = r.at( i ); col[at] = t * 10; r.x[at] = t; } );
    return r.prepend();
};

const live = ( r: Ring, col: Uint16Array, t: number ): void => {
    col[r.next] = t * 10;
    r.append( t );
};

describe( 'Ring', () => {
    it( 'appends and drops the oldest row when full', () => {
        const r = new Ring( 4 ), col = r.column( Uint16Array );
        for( let t = 1; t <= 5; t++ ) live( r, col, t );
        expect( rows( r, col ) ).toEqual( [ [ 3, 30 ], [ 4, 40 ], [ 5, 50 ] ] );
    } );

    it( 'puts history in front of the live rows', () => {
        const r = new Ring( 8 ), col = r.column( Uint16Array );
        live( r, col, 10 );
        expect( history( r, col, [ 7, 8, 9 ] ) ).toBe( 3 );
        expect( rows( r, col ) ).toEqual( [ [ 7, 70 ], [ 8, 80 ], [ 9, 90 ], [ 10, 100 ] ] );
    } );

    it( 'leaves out overlapping and out of order history rows', () => {
        const r = new Ring( 8 ), col = r.column( Uint16Array );
        live( r, col, 10 );
        expect( history( r, col, [ 5, 9, 6, 8, 10 ] ) ).toBe( 3 );
        expect( rows( r, col ) ).toEqual( [ [ 5, 50 ], [ 6, 60 ], [ 8, 80 ], [ 10, 100 ] ] );
    } );

    it( 'keeps the newest history when there is no room for all', () => {
        const r = new Ring( 4 ), col = r.column( Uint16Array );
        live( r, col, 10 );
        r.reserve( 5 );
        expect( [ r.at( 0 ), r.at( 2 ) ] ).toEqual( [ -1, -1 ] );
        expect( history( r, col, [ 1, 2, 3, 4, 5 ] ) ).toBe( 2 );
        expect( rows( r, col ) ).toEqual( [ [ 4, 40 ], [ 5, 50 ], [ 10, 100 ] ] );
    } );

    it( 'gives live rows the room of history still being filled', () => {
        const r = new Ring( 4 ), col = r.column( Uint16Array );
        live( r, col, 10 );
        r.reserve( 2 );
        for( let i = 0; i < 2; i++ ){ const at = r.at( i ); col[at] = ( 8 + i ) * 10; r.x[at] = 8 + i; }
        live( r, col, 11 );
        expect( r.at( 0 ) ).toBe( -1 );
        expect( r.prepend() ).toBe( 1 );
        expect( rows( r, col ) ).toEqual( [ [ 9, 90 ], [ 10, 100 ], [ 11, 110 ] ] );
    } );

    it( 'counts the published rows and the rewrites, for a chart to tell what is new', () => {
        const r = new Ring( 8 ), col = r.column( Uint16Array );
        live( r, col, 10 );
        history( r, col, [ 8, 9, 11 ] );
        expect( [ r.appended, r.prepended, r.revision ] ).toEqual( [ 1, 2, 0 ] );
        r.changed();
        r.clear();
        expect( r.revision ).toBe( 2 );
    } );
} );
