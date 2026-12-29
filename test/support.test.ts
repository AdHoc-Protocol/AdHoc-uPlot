import { describe, expect, test } from 'vitest';
import { asinhAxisSplits, log10AxisValsFilt, logAxisSplits, numAxisSplits } from '../src/axis';
import { join } from '../src/data';
import { fmtDate, floorSOP, PERIOD_DAY, PERIOD_YEAR, tzDate } from '../src/date';
import { guessDec } from '../src/math';
import { timeKitMs, timeKitS } from '../src/time';
import type { uPlot } from '../src/uPlot';

const full = fmtDate( '{YYYY}-{MM}-{DD} {HH}:{mm}' );

describe( 'join: merge of the x values', () => {
    test( 'unsorted and repeated x values: sorted union, the last value of a repeat wins', () => {
        expect( join( [ [ [ 3, 1, 3 ], [ 30, 10, 31 ] ], [ [ 2 ], [ 20 ] ] ] ) ).toEqual( [ [ 1, 2, 3 ], [ 10, undefined, 31 ], [ undefined, 20, undefined ] ] );
    } );

    test( 'many tables, against a brute force', () => {
        const tables = Array.from( { length: 7 }, ( _, t ): [ number[], number[] ] => {
            const xs = Array.from( { length: 200 }, ( _, i ) => i * ( t + 1 ) + t );
            return [ xs, xs.map( x => x * 10 + t ) ];
        } );
        const out = join( tables );
        const xs  = [ ...new Set( tables.flatMap( t => t[0] ) ) ].sort( ( a, b ) => a - b );

        expect( out[0] ).toEqual( xs );
        for( let t = 0; t < tables.length; t++ )
            expect( out[t + 1] ).toEqual( xs.map( x => tables[t][0].includes( x ) ? x * 10 + t : undefined ) );
    } );

    test( 'a table holding every x is copied, honoring its null mode', () => {
        const ys  = [ 1, null, 3 ];
        const out = join( [ [ [ 1, 2, 3 ], ys ], [ [ 2 ], [ 5 ] ] ] );

        expect( out[1] ).toEqual( ys );
        expect( out[1] ).not.toBe( ys );
        expect( join( [ [ [ 1, 2, 3 ], ys ], [ [ 2 ], [ 5 ] ] ], [ [ 0, 0 ], [ 0, 0 ] ] )[1] ).toEqual( [ 1, undefined, 3 ] );
    } );

    test( 'NULL_EXPAND turns the alignment holes beside a null into gaps', () => {
        const out = join( [ [ [ 1, 3, 5 ], [ 1, null, 5 ] ], [ [ 2, 4 ], [ 2, 4 ] ] ], [ [ 0, 2 ], [ 0, 1 ] ] );

        expect( out[1] ).toEqual( [ 1, null, null, null, 5 ] );
    } );

    test( 'a shared x that is unsorted only between a few points still sorts', () => {
        const xs = Array.from( { length: 1000 }, ( _, i ) => i );
        [ xs[501], xs[502] ] = [ xs[502], xs[501] ];

        const out = join( [ [ xs, xs.slice() ], [ xs, xs.slice() ] ] );

        expect( out[0] ).toEqual( Array.from( { length: 1000 }, ( _, i ) => i ) );
        expect( out[1] ).toEqual( out[0] );
    } );
} );

describe( 'numeric splits', () => {
    test( 'decimals of increments in exponent form', () => {
        expect( guessDec( 0.25 ) ).toBe( 2 );
        expect( guessDec( 1e-7 ) ).toBe( 7 );
        expect( guessDec( 1.5e-7 ) ).toBe( 8 );
        expect( guessDec( 2e21 ) ).toBe( 0 );
    } );

    test( 'increments unknown to fixedDec (from an incrs callback) keep their decimals', () => {
        const u = {} as uPlot;

        expect( numAxisSplits( u, 0, 0, 1.4, 0.35, 0 ) ).toEqual( [ 0, 0.35, 0.7, 1.05, 1.4 ] );
        expect( numAxisSplits( u, 0, 0, 3e-7, 1e-7, 0 ) ).toEqual( [ 0, 1e-7, 2e-7, 3e-7 ] );
    } );

    test( 'log and asinh splits, and the thinned labels', () => {
        const u = { axes: [ { scale: 'y', _space: 30 } ], scales: { y: { log: 10, asinh: 1, distr: 'log' } }, valToPos: ( v: number ) => -Math.log10( v ) * 60 } as unknown as uPlot;

        const splits = logAxisSplits( u, 0, 1, 100 );

        expect( splits ).toEqual( [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100 ] );
        expect( log10AxisValsFilt( u, splits, 0 ).filter( v => v !== undefined ) ).toEqual( [ 1, 10, 100 ] );
        expect( asinhAxisSplits( u, 0, -10, 10 ) ).toEqual( [ -10, -9, -8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 ] );
    } );
} );

describe( 'year splits', () => {
    const YEAR  = 86400 * 365;
    const years = ( from: Date, to: Date, n: number, ms: number ) => {
        const kit    = ms == 1 ? timeKitMs : timeKitS;
        const splits = kit.splitsFor( ts => new Date( ts / ms ) )( {} as uPlot, 0, from.getTime() * ms, to.getTime() * ms, n * YEAR * 1e3 * ms, 100, false, [] );

        return ( splits as number[] ).map( ts => full( new Date( ts / ms ) ).slice( 0, 10 ) );
    };

    test( 'every year of the range gets its tick', () => {
        expect( years( new Date( 2000, 0, 1 ), new Date( 2004, 0, 1 ), 1, 1e-3 ) ).toEqual( [ '2000-01-01', '2001-01-01', '2002-01-01', '2003-01-01', '2004-01-01' ] );
        expect( years( new Date( 2003, 5, 1 ), new Date( 2006, 0, 1 ), 1, 1 ) ).toEqual( [ '2004-01-01', '2005-01-01', '2006-01-01' ] );
    } );

    test( 'ticks are multiples of the increment, wherever the view starts', () => {
        expect( years( new Date( 2003, 5, 1 ), new Date( 2021, 0, 1 ), 5, 1e-3 ) ).toEqual( [ '2005-01-01', '2010-01-01', '2015-01-01', '2020-01-01' ] );
        expect( years( new Date( 1999, 0, 1 ), new Date( 2105, 0, 1 ), 25, 1e-3 ) ).toEqual( [ '2000-01-01', '2025-01-01', '2050-01-01', '2075-01-01', '2100-01-01' ] );
    } );
} );

describe( 'fmtDate', () => {
    test( 'unknown tokens and lone braces stay as written', () => {
        expect( fmtDate( '{nope} { {YYYY} {constructor}' )( new Date( 2026, 0, 1 ) ) ).toBe( '{nope} { 2026 {constructor}' );
    } );
} );

describe( 'zoned dates', () => {
    const at = ( iso: string, tz: string ) => full( tzDate( Date.parse( iso ), tz ) );

    test( 'the offset follows a DST change within a day', () => {
        expect( at( '2025-03-09T06:59:59Z', 'America/New_York' ) ).toBe( '2025-03-09 01:59' );
        expect( at( '2025-03-09T07:00:00Z', 'America/New_York' ) ).toBe( '2025-03-09 03:00' );
        expect( at( '2025-03-09T12:00:00Z', 'America/New_York' ) ).toBe( '2025-03-09 08:00' );
        expect( at( '2025-03-08T12:00:00Z', 'America/New_York' ) ).toBe( '2025-03-08 07:00' );
    } );

    test( 'getters and offset of a half-hour zone', () => {
        const d = tzDate( Date.parse( '2025-06-01T00:00:00.123Z' ), 'Asia/Kolkata' );

        expect( [ d.getHours(), d.getMinutes(), d.getMilliseconds(), d.getDay(), d.getTimezoneOffset() ] ).toEqual( [ 5, 30, 123, 0, -330 ] );
    } );

    test( 'a day starts at midnight across a half-hour DST shift', () => {
        const day = ( iso: string, tz: string, per = PERIOD_DAY ) => full( floorSOP( tzDate( Date.parse( iso ), tz ), per ) );

        expect( day( '2025-04-06T05:00:00Z', 'Australia/Lord_Howe' ) ).toBe( '2025-04-06 00:00' );
        expect( day( '2025-07-01T05:00:00Z', 'Australia/Lord_Howe', PERIOD_YEAR ) ).toBe( '2025-01-01 00:00' );
        expect( day( '2016-11-21T14:00:00Z', 'America/Caracas', PERIOD_YEAR ) ).toBe( '2016-01-01 00:00' );
    } );

    test( 'a skipped midnight starts the day at its first instant', () => {
        expect( full( floorSOP( tzDate( Date.parse( '1986-07-03T05:00:00Z' ), 'Asia/Kathmandu' ), PERIOD_YEAR ) ) ).toBe( '1986-01-01 00:15' );
    } );
} );
