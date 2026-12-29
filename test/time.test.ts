import { describe, expect, test } from 'vitest';
import { fmtDate, tzDate } from '../src/date';
import { memoVals } from '../src/axis';
import { compileStamps, timeAxisVals, timeKitMs, TIME_SERIES_TPL } from '../src/time';
import type { uPlot } from '../src/uPlot';

const DAY = 86400000;

describe( 'tzDate', () => {
    test( 'zones west of UTC have a positive getTimezoneOffset (Intl prints U+2212 for the minus)', () => {
        expect( tzDate( Date.UTC( 2026, 0, 15, 12 ), 'America/New_York' ).getTimezoneOffset() ).toBe( 300 );
        expect( tzDate( Date.UTC( 2026, 0, 15, 12 ), 'Asia/Kolkata' ).getTimezoneOffset() ).toBe( -330 );
    } );

    test( 'local mean time before 1883 (GMT−04:56:02) reads the right wall clock', () => {
        const d = tzDate( Date.UTC( 1850, 0, 1, 12 ), 'America/New_York' );

        expect( [ d.getHours(), d.getMinutes(), d.getSeconds() ] ).toEqual( [ 7, 3, 58 ] );
    } );

    test( 'the wall clock follows daylight saving time', () => {
        expect( tzDate( Date.UTC( 2026, 0, 15, 12 ), 'Europe/Berlin' ).getHours() ).toBe( 13 );
        expect( tzDate( Date.UTC( 2026, 6, 15, 12 ), 'Europe/Berlin' ).getHours() ).toBe( 14 );
    } );
} );

describe( 'fmtDate', () => {
    test( 'templates format the parts of a date', () => {
        const d = new Date( 2026, 0, 5, 9, 7, 3 );

        expect( fmtDate( '{YYYY}-{MM}-{DD} {HH}:{mm}:{ss}' )( d ) ).toBe( '2026-01-05 09:07:03' );
        expect( fmtDate( TIME_SERIES_TPL )( d ) ).toBe( '2026-01-05 9:07am' );
    } );
} );

describe( 'time axis splits', () => {
    // São Paulo started DST on 2018-11-04: its midnight never happened (00:00 → 01:00)
    const sp     = ( ts: number ) => tzDate( ts, 'America/Sao_Paulo' );
    const splits = timeKitMs.splitsFor( sp );
    const u      = undefined as unknown as uPlot;

    test( 'day splits terminate and stay one per day where DST skips midnight', () => {
        const out = splits( u, 0, Date.UTC( 2018, 10, 1 ), Date.UTC( 2018, 10, 8 ), DAY, 50, false, [] );

        expect( out.length ).toBeGreaterThanOrEqual( 6 );
        expect( out.length ).toBeLessThanOrEqual( 8 );

        for( let i = 1; i < out.length; i++ ) expect( out[i] ).toBeGreaterThan( out[i - 1] );

        // each split starts its local day: 00:00, or 01:00 on the day midnight was skipped
        for( const ts of out ) expect( [ 0, 1 ] ).toContain( sp( ts ).getHours() );
    } );

    test( 'hour splits across the skipped hour stay increasing', () => {
        const out = splits( u, 0, Date.UTC( 2018, 10, 3, 20 ), Date.UTC( 2018, 10, 4, 8 ), 3600000, 50, false, [] );

        expect( out.length ).toBeGreaterThan( 8 );

        for( let i = 1; i < out.length; i++ ) expect( out[i] ).toBeGreaterThan( out[i - 1] );
    } );
} );

describe( 'cached tick labels', () => {
    // a pan across São Paulo's DST start (2018-11-04) at several zooms: the caches carry state from frame to frame
    const sp     = ( ts: number ) => tzDate( ts, 'America/Sao_Paulo' );
    const stamps = compileStamps( timeKitMs.stamps, fmtDate );
    const u      = undefined as unknown as uPlot;
    const T0     = Date.UTC( 2018, 10, 1 );

    test( 'splits and labels match cold formatters frame by frame', () => {
        for( const incr of [ 15e3, 5 * 60e3, 3600e3, DAY ] ){
            const warmSplits = timeKitMs.splitsFor( sp );
            const warmVals   = memoVals( timeAxisVals( sp, stamps ) );
            const kept: uPlot.Axis.StaticValues = [];

            for( let frame = 0; frame < 400; frame++ ){
                const min  = T0 + frame * incr / 7;
                const max  = min + 20 * incr;
                const cold = timeKitMs.splitsFor( sp )( u, 0, min, max, incr, 50, false, [] );
                const warm = warmSplits( u, 0, min, max, incr, 50, false, [] );

                expect( warm ).toEqual( cold );
                expect( warmVals( u, warm, 0, 50, incr, kept ) ).toEqual( timeAxisVals( sp, stamps )( u, cold, 0, 50, incr, [] ) );
            }
        }
    } );

    test( 'the labels refill the array passed in, shorter tick sets too', () => {
        const vals = memoVals( timeAxisVals( sp, stamps ) );
        const out: uPlot.Axis.StaticValues = [];

        expect( vals( u, [ T0, T0 + 60e3 ], 0, 50, 60e3, out ) ).toBe( out );
        expect( vals( u, [ T0 ], 0, 50, 60e3, out ) ).toHaveLength( 1 );
        // each buffer keeps its own: a repeat leaves it, another one is filled
        expect( vals( u, [ T0 ], 0, 50, 60e3, [] ) ).toEqual( out );
    } );
} );

describe( 'day splits across shifts that are not one hour', () => {
    const u = undefined as unknown as uPlot;

    // [zone, first midnight, last midnight, expected local hh:mm per day]
    const cases: [ string, string, string, string[] ][] = [
        [ 'Australia/Lord_Howe', '2024-04-06T00:00:00+11:00', '2024-04-09T00:00:00+10:30', [ '06 00:00', '07 00:00', '08 00:00', '09 00:00' ] ],
        [ 'Australia/Lord_Howe', '2024-10-05T00:00:00+10:30', '2024-10-08T00:00:00+11:00', [ '05 00:00', '06 00:00', '07 00:00', '08 00:00' ] ],
        [ 'Asia/Kathmandu', '1985-12-30T00:00:00+05:30', '1986-01-03T00:00:00+05:45', [ '30 00:00', '31 00:00', '01 00:15', '02 00:00', '03 00:00' ] ],
        [ 'Antarctica/Troll', '2024-03-30T00:00:00Z', '2024-04-02T00:00:00+02:00', [ '30 00:00', '31 00:00', '01 00:00', '02 00:00' ] ],
        [ 'Antarctica/Troll', '2024-10-26T00:00:00+02:00', '2024-10-29T00:00:00Z', [ '26 00:00', '27 00:00', '28 00:00', '29 00:00' ] ],
    ];

    test.each( cases )( '%s from %s', ( zone, first, last, want ) => {
        const at  = ( ts: number ) => tzDate( ts, zone );
        const out = timeKitMs.splitsFor( at )( u, 0, Date.parse( first ), Date.parse( last ), DAY, 50, false, [] );

        expect( out.map( ts => fmtDate( '{DD} {HH}:{mm}' )( at( ts ) ) ) ).toEqual( want );
    } );
} );

describe( 'splits into a kept array', () => {
    const u      = {} as uPlot;
    const splits = timeKitMs.splitsFor( ts => new Date( ts ) );
    const at     = ( min: number, max: number, incr: number, out: number[] ) => splits( u, 0, min, max, incr, 50, false, out );

    test( 'refills it, across midnights too', () => {
        const out: number[] = [];
        const noon          = new Date( 2024, 4, 14, 12 ).getTime();

        // the second call reuses the first one's day, the third leaves it
        for( const from of [ noon + 500, noon + 61e3, noon + 13 * 36e5 ] ){
            expect( at( from, from + 6e4, 1e4, out ) ).toBe( out );
            expect( out ).toEqual( timeKitMs.splitsFor( ts => new Date( ts ) )( u, 0, from, from + 6e4, 1e4, 50, false, [] ) );
            expect( out[0]! >= from && out[0]! - from < 1e4 ).toBe( true );
        }

        expect( at( noon, noon + 2e4, 1e4, out ) ).toHaveLength( 3 );
    } );
} );

describe( 'time labels kept from the last ticks', () => {
    test( 'equal freshly formatted ones as a window scrolls, zooms and crosses days and years', () => {
        const date   = ( ts: number ) => tzDate( ts, 'Europe/Berlin' );
        const stamps = compileStamps( timeKitMs.stamps, t => fmtDate( t ) );
        const kept   = timeAxisVals( date, stamps );
        const out: ( string | number | undefined )[] = [];
        const u      = null as unknown as uPlot;

        for( const incr of [ 1000, 60000, 3600000, DAY ] ){
            const start = Date.UTC( 2026, 11, 31, 22, 59 ) - 20 * incr;

            // forwards, a jump back, then backwards
            for( const from of [ 0, 0, 1, 2, 5, 40, 3, 2, 1, 0 ] ){
                const splits = Array.from( { length: 8 }, ( _, i ) => start + ( from + i ) * incr );
                const fresh  = timeAxisVals( date, stamps )( u, splits, 0, 50, incr, [] );

                expect( kept( u, splits, 0, 50, incr, out ) ).toEqual( fresh );
            }
        }
    } );
} );
