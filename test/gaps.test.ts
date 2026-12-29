import { column, NO_GAP } from '../src/column';
import { describe, expect, test } from 'vitest';
import { hasValue, minMaxOut, scanMinMax } from '../src/data';
import { mmIndex, mmNextGap, mmOut, mmQuery, mmSlotsChanged, setIdxEager } from '../src/minMaxIndex';
import { colIn, colMax, colMin, colOut, columns, colX, Geom, seriesGaps, setIdxThreshold } from '../src/paths/utils';

const GAP = -32768;

function rng( seed: number ){
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul( seed ^ seed >>> 15, 1 | seed );
        t     = t + Math.imul( t ^ t >>> 7, 61 | t ) ^ t;
        return ( ( t ^ t >>> 14 ) >>> 0 ) / 4294967296;
    };
}

describe( 'gap value of integer columns', () => {
    setIdxEager( true );

    const r   = rng( 1 );
    const len = 1 << 13;
    const ys  = Int16Array.from( { length: len }, () => r() < 0.01 ? GAP : Math.floor( r() * 2000 ) - 1000 );
    const at  = ( head: number, i: number ) => ys[head + i & len - 1];

    test( 'is no value', () => {
        expect( [ hasValue( GAP, GAP ), hasValue( 0, GAP ), hasValue( GAP ) ] ).toEqual( [ false, true, true ] );

        scanMinMax( Int16Array.of( GAP, 3, GAP, 5, GAP ), 0, 4, 0, false, 0, 7, GAP );
        expect( [ ...minMaxOut ] ).toEqual( [ 3, 5 ] );

        scanMinMax( Int16Array.of( GAP, 3, 4, 5, GAP ), 0, 4, 1, false, 0, 7, GAP );
        expect( [ ...minMaxOut ] ).toEqual( [ 3, 5 ] );
    } );

    test( 'the block index matches a scan, patched slots included', () => {
        const head = 1234;
        const ix   = mmIndex( ys, len, true, { gapValue: GAP } )!;

        for( let k = 0; k < 500; k++ ){
            const p = Math.floor( r() * len );
            ys[p]   = k & 1 ? GAP : 5000 - k;
            mmSlotsChanged( ys, p, p );

            const i = Math.floor( r() * len ), j = Math.min( len - 1, i + Math.floor( r() * 3000 ) );

            let lo = Infinity, hi = -Infinity, gap = 0, first = j + 1;

            for( let n = i; n <= j; n++ ){
                const v = at( head, n );

                if( v == GAP ){ gap = 1; first = Math.min( first, n ); }
                else{ lo = Math.min( lo, v ); hi = Math.max( hi, v ); }
            }

            mmQuery( ix, ys, head, len - 1, i, j );
            expect( [ ...mmOut ] ).toEqual( [ lo, hi, gap ] );
            expect( mmNextGap( ix, ys, head, len - 1, i, j + 1, 1 ) ).toBe( first );
        }
    } );

    test( 'an index is rebuilt for another gap value', () => {
        const arr = Uint8Array.of( 1, 255, 3 );

        mmQuery( mmIndex( arr, 3, true, { gapValue: 255 } )!, arr, 0, 3, 0, 2 );
        expect( mmOut[1] ).toBe( 3 );
        mmQuery( mmIndex( arr, 3, true )!, arr, 0, 3, 0, 2 );
        expect( mmOut[1] ).toBe( 255 );
    } );
} );

describe( 'pixel columns of a column with a gap value', () => {
    test( 'equal those of the same data with NaN, scanned or from the index, typed or plain', () => {
        const r    = rng( 5 );
        const len  = 1 << 15;
        const ints = Int16Array.from( { length: len }, ( _, i ) => i % 700 < 90 || r() < 0.001 ? GAP : Math.floor( r() * 2000 ) );
        const nans = Float64Array.from( ints, v => v == GAP ? NaN : v );
        const xs   = Float64Array.from( { length: len }, ( _, i ) => i - 100 & len - 1 );

        const run = ( ys: ArrayLike<number>, gap: number ) => {
            const g = new Geom();

            Object.assign( g, { dataX: xs, dataY: ys, head: 100, mask: len - 1, dir: 1, gap, kx: 100 / len, bx: 0, xDim: 100 } );

            const n = columns( g, 0, len - 1 );

            return [ colX, colIn, colOut, colMin, colMax ].map( c => [ ...c.subarray( 0, n ) ] );
        };

        setIdxThreshold( Infinity );

        const want = run( nans, NaN );

        expect( run( ints, GAP ) ).toEqual( want );
        expect( run( Array.from( ints ), GAP ) ).toEqual( want );

        setIdxThreshold( 16 );

        expect( run( ints, GAP ) ).toEqual( want );
    } );
} );

describe( 'maxGap', () => {
    const CAP = 1024;

    function geom( xs: Float64Array, ys: ArrayLike<number>, head: number, maxGap: number, kx: number, dir: number, spanGaps: boolean ){
        const g = new Geom();

        Object.assign( g, { series: { spanGaps }, dataX: xs, dataY: ys, head, mask: CAP - 1, dir, gap: 255, maxGap, kx, bx: kx < 0 ? -kx * 1e5 : 0, pxRound: Math.round } );

        return g;
    }

    // the reference: every pair of neighbouring values
    function brute( g: Geom, n: number ): [ number, number ][]{
        const gaps: [ number, number ][] = [];
        const reach                      = Math.max( g.maxGap, 1 / Math.abs( g.kx ) );

        let prev: number | undefined = undefined;

        for( let i = 0; i < n; i++ ){
            const p = g.head + i & g.mask;
            const v = g.dataY[p];

            if( !hasValue( v, g.gap ) ) continue;

            const x = g.dataX[p] as number;

            if( prev !== undefined && x - prev > reach && g.pxX( x ) != g.pxX( prev ) ){
                const a = g.pxX( prev ), b = g.pxX( x );
                gaps.push( [ Math.min( a, b ), Math.max( a, b ) ] );
            }

            prev = x;
        }

        gaps.sort( ( a, b ) => a[0] - b[0] );

        return gaps.reduce<[ number, number ][]>( ( out, next ) => {
            const last = out[out.length - 1];

            if( last !== undefined && next[0] <= last[1] ) last[1] = Math.max( last[1], next[1] );
            else out.push( next );

            return out;
        }, [] );
    }

    test( 'matches a walk over every neighbouring pair: offline periods, holes, ring wrap, both directions', () => {
        const r = rng( 3 );

        for( let n = 0; n < 500; n++ ){
            const count = 2 + Math.floor( r() * ( CAP - 2 ) ), head = Math.floor( r() * CAP );
            const xs    = new Float64Array( CAP ), ys = new Uint8Array( CAP );
            const holes = r();

            for( let i = 0, x = 0; i < count; i++ ){
                x += r() < 0.03 ? 5 + r() * 200 : r() * 2;

                xs[head + i & CAP - 1] = x;
                ys[head + i & CAP - 1] = i > 0 && i < count - 1 && r() < holes ? 255 : i % 200;
            }

            const g = geom( xs, ys, head, 1 + r() * 20, ( r() < 0.2 ? 0.05 : 5 ) * ( n & 1 ? -1 : 1 ), n & 1 ? -1 : 1, true );

            expect( seriesGaps( g, 0, count - 1, true, 0 ) ).toEqual( brute( g, count ) );
        }
    } );

    test( 'merges with the runs of gap values unless spanGaps', () => {
        const xs = new Float64Array( CAP ), ys = new Uint8Array( CAP );

        xs.set( [ 0, 1, 2, 3, 20, 21 ] );
        ys.set( [ 1, 255, 1, 1, 1, 1 ] );

        const gaps = ( spanGaps: boolean, maxGap: number ) => seriesGaps( geom( xs, ys, 0, maxGap, 1, 1, spanGaps ), 0, 5, true, 0 );

        expect( gaps( false, Infinity ) ).toEqual( [ [ 0, 2 ] ] );
        expect( gaps( true, Infinity ) ).toBeUndefined();
        expect( gaps( false, 5 ) ).toEqual( [ [ 0, 2 ], [ 3, 20 ] ] );
        expect( gaps( true, 5 ) ).toEqual( [ [ 3, 20 ] ] );
        // a gap value doesn't count as a sample: values 0 and 2 are 2 apart
        expect( gaps( true, 1.5 ) ).toEqual( [ [ 0, 2 ], [ 3, 20 ] ] );
    } );
} );

describe( 'column: what the per-point loops read', () => {
    test( 'Float64 as is, other types and gap values as a Float64 copy at the same slots', () => {
        const wide = Float64Array.of( 1, 2, 3, 4, 5, 6, 7, 8 );
        expect( column( wide, NO_GAP, 0, 7, 0, 7 ) ).toBe( wide );

        const ints = Int16Array.of( 10, 11, -1, 13, 14, 15, 16, 17 );

        // a window that wraps the ring's end: logical 0…4 at slots 6, 7, 0, 1, 2
        const out = column( ints, { gapValue: -1 }, 6, 7, 0, 4 );
        expect( out ).toBeInstanceOf( Float64Array );
        expect( [ 0, 1, 2, 3, 4 ].map( i => out[6 + i & 7] ) ).toEqual( [ 16, 17, 10, 11, NaN ] );

        // two slots hold two columns at once
        const other = column( Uint8Array.of( 1, 2, 3, 4, 5, 6, 7, 8 ), NO_GAP, 0, 0xFFFFFFFF, 2, 4, 1 );
        expect( [ other[2], other[4], out[0] ] ).toEqual( [ 3, 5, 10 ] );
    } );
} );

test( 'a patched range of slots matches a rebuild', () => {
    setIdxEager( true );

    // block counts on both sides of a power of two: the tree's leaves then sit at two depths
    for( const len of [ 32 * 5, 32 * 8, 32 * 13 + 7, 4096 ] ){
        const ys = new Float32Array( len );
        let s = len;
        const rnd = () => ( s = s * 16807 % 2147483647 ) / 2147483647;

        for( let p = 0; p < len; p++ ) ys[p] = rnd();

        const ix = mmIndex( ys, len )!;

        for( let k = 0; k < 200; k++ ){
            const p0 = rnd() * len | 0;
            const p1 = Math.min( len - 1, p0 + ( rnd() * ( k % 2 ? 8 : 200 ) | 0 ) );

            for( let p = p0; p <= p1; p++ ) ys[p] = rnd() < 0.02 ? NaN : rnd() * ( k + 1 );

            mmSlotsChanged( ys, p0, p1 );

            const fresh = mmIndex( ys.slice(), len )!;

            expect( ix.mn ).toEqual( fresh.mn );
            expect( ix.mx ).toEqual( fresh.mx );
            expect( ix.gp ).toEqual( fresh.gp );
            expect( ix.sgp ).toEqual( fresh.sgp );
        }
    }

    setIdxEager( false );
} );
