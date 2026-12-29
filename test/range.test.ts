import { describe, expect, test } from 'vitest';
import { rangeLog, rangeNum } from '../src/range';

describe( 'rangeNum', () => {
    test( 'pads the data span and contains the data', () => {
        const [ lo, hi ] = rangeNum( 13, 87, 0.1 );

        expect( lo ).toBeLessThan( 13 );
        expect( hi ).toBeGreaterThan( 87 );
    } );

    test( 'a soft 0 keeps a positive range from dipping below zero', () => {
        expect( rangeNum( 0, 100, 0.1, true )[0] ).toBe( 0 );
        expect( rangeNum( 5, 100, 0.1, true )[0] ).toBe( 0 );
    } );

    test( 'hard limits clamp the padded range', () => {
        const [ lo, hi ] = rangeNum( 10, 90, { min: { pad: 0.5, hard: 0 }, max: { pad: 0.5, hard: 100 } } );

        expect( [ lo, hi ] ).toEqual( [ 0, 100 ] );
    } );

    test( 'flat data still gets a non-empty range', () => {
        const [ lo, hi ] = rangeNum( 42, 42, 0.1 );

        expect( lo ).toBeLessThan( 42 );
        expect( hi ).toBeGreaterThan( 42 );
    } );
} );

describe( 'rangeLog', () => {
    test( 'full magnitudes snap to powers of the base', () => {
        expect( rangeLog( 3, 450, 10, true ) ).toEqual( [ 1, 1000 ] );
        expect( rangeLog( 3, 450, 2, true ) ).toEqual( [ 2, 512 ] );
    } );
} );
