import { describe, expect, test } from 'vitest';
import { logAxisSplits } from '../src/axis';
import type { uPlot } from '../src/uPlot';

const chart = { axes: [ { scale: 'x' } ], scales: { x: { log: 10 } } } as unknown as uPlot;

describe( 'log splits', () => {
    test( 'a range that starts at 0 gives none instead of never ending', () => {
        expect( logAxisSplits( chart, 0, 0, 1000 ) ).toEqual( [] );
        expect( logAxisSplits( chart, 0, 1, 10 ) ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ] );
    } );
} );
