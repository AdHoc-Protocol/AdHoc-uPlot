import { describe, expect, test } from 'vitest';
import { mmInvalidate, setIdxEager } from '../src/minMaxIndex';
import { colGap, colIdx, colIn, colMax, colMin, colOut, columns, columnsForget, colX, type Geom, setIdxThreshold } from '../src/paths/utils';

let seed = 7;
const rnd = () => ( seed = seed * 16807 % 2147483647 ) / 2147483647;

// every column of a run, as one comparable list
function run( g: Geom, idx0: number, idx1: number, threshold: number ){
    setIdxThreshold( threshold );

    const n = columns( g, idx0, idx1 );

    return Array.from( { length: n }, ( _, c ) => [ colX[c], colIdx[c], colIn[c], colOut[c], colMin[c], colMax[c] ] );
}

describe( 'pixel columns of a scrolling window', () => {
    test( 'keep their samples and move by whole px', () => {
        const size = 1 << 14;
        const xs   = Float64Array.from( { length: size }, ( _, i ) => 1.7e12 + i * 10 );
        const ys   = Float64Array.from( { length: size }, () => rnd() * 100 );
        const span = 8000, dim = 600;
        const g    = { dataX: xs, dataY: ys, kx: 0, bx: 0, xDim: dim, head: 0, mask: size - 1, gap: NaN, dir: 1, values: () => ys };
        let prev: number[][] = [];

        for( let from = 0; from < 3000; from += 37 ){
            // as a live window computes them: the width, and so kx, carries float noise
            const lo = xs[from] + 0.3, hi = lo + span * 10;

            g.kx = dim / ( hi - lo );
            g.bx = 40 - g.kx * lo;

            const cols = run( g as unknown as Geom, from, from + span - 1, Infinity );

            if( prev.length != 0 ){
                // by first sample: the columns both windows hold whole
                const was    = new Map( prev.slice( 1, -1 ).map( c => [ c[1], c ] ) );
                const shifts = new Set<number>();
                let shared = 0;

                for( const c of cols.slice( 1, -1 ) ){
                    const p = was.get( c[1] );

                    if( p === undefined ) continue;

                    expect( c.slice( 2 ) ).toEqual( p.slice( 2 ) );
                    shifts.add( p[0] - c[0] );
                    shared++;
                }

                expect( shared ).toBeGreaterThan( dim - 10 );
                expect( shifts.size ).toBe( 1 );
            }

            prev = cols;
        }

        setIdxThreshold( 16 );
    } );
} );

describe( 'pixel columns kept between builds', () => {
    // a ring scrolled, panned both ways and rewritten, with gaps: the kept columns against ones read afresh
    for( const threshold of [ Infinity, 0 ] )
        test( threshold == 0 ? 'with the block index' : 'with a scan', () => {
            setIdxThreshold( threshold );
            setIdxEager( true );

            const size = 1 << 13, mask = size - 1;
            const xs   = new Float64Array( size );
            const ys   = new Float64Array( size );
            const kept = {}, dim = 200;
            let head = 0, count = 0, x = 1.7e12;

            const push = ( n: number ) => {
                for( let i = 0; i < n; i++ ){
                    const p = head + count & mask;
                    xs[p] = x += rnd() < 0.01 ? 400 : 10;
                    ys[p] = rnd() < 0.02 ? NaN : rnd() * 100;

                    if( count == mask ) head = head + 1 & mask;
                    else count++;
                }

                mmInvalidate( ys );
            };

            const read = ( series: object, idx0: number, idx1: number, width: number, keep: boolean ) => {
                const hi = xs[head + idx1 & mask] as number;
                const kx = dim / width;
                const g  = { series, dataX: xs, dataY: ys, kx, bx: 30 - kx * ( hi - width + 0.3 ), xDim: dim, head, mask, gap: NaN, dir: 1, values: () => ys };
                const n  = columns( g as unknown as Geom, idx0, idx1, keep );

                return { cols: Array.from( { length: n }, ( _, c ) => [ colX[c], colIn[c], colOut[c], colMin[c], colMax[c] ] ), gap: colGap };
            };

            push( 6000 );

            let back = 0;

            for( let step = 0; step < 400; step++ ){
                push( rnd() * 30 | 0 );

                if( rnd() < 0.1 ) back = rnd() * 2000 | 0;
                if( rnd() < 0.03 ){
                    ys[head + ( rnd() * count | 0 ) & mask] = 500;
                    columnsForget( ys );
                    mmInvalidate( ys );
                }

                const width = rnd() < 0.05 ? 30000 : 40000;
                const idx1  = count - 1 - back;
                let idx0    = idx1;

                while( 0 < idx0 && ( xs[head + idx1 & mask] as number ) - ( xs[head + idx0 - 1 & mask] as number ) <= width ) idx0--;

                const a = read( kept, idx0, idx1, width, true );
                const b = read( {}, idx0, idx1, width, false );

                expect( a.cols ).toEqual( b.cols );
                expect( a.gap || !b.gap ).toBe( true );
            }

            setIdxEager( false );
            setIdxThreshold( 16 );
        } );
} );

describe( 'pixel columns: the block index gives what a scan gives', () => {
    test( 'on unevenly spaced x, in a wrapped ring, both ways', () => {
        setIdxEager( true );

        const size = 1 << 14, mask = size - 1;

        for( let round = 0; round < 60; round++ ){
            const head = rnd() * size | 0;
            const xs   = new Float64Array( size );
            const ys   = new Float64Array( size );
            let x = 0;

            for( let i = 0; i < size; i++ ){
                // runs of equal steps, sudden bursts and long silences: the width guess is often wrong
                x += rnd() < 0.002 ? rnd() * 2000 : rnd() < 0.2 ? rnd() * 0.001 : 1;
                xs[head + i & mask] = x;
                ys[head + i & mask] = rnd() < 0.01 ? NaN : rnd() * 100;
            }

            const idx0 = rnd() * 100 | 0, idx1 = size - 1 - ( rnd() * 100 | 0 );
            const dim  = 20 + ( rnd() * 700 | 0 );
            const g    = { dataX: xs, dataY: ys, kx: dim / x, bx: 0.25, xDim: dim, head, mask, gap: NaN, dir: round % 2 == 0 ? 1 : -1, values: () => ys };

            // a descending run goes with a mirrored x map
            if( g.dir == -1 ){
                g.kx = -g.kx;
                g.bx = dim;
            }

            expect( run( g as unknown as Geom, idx0, idx1, 0 ) ).toEqual( run( g as unknown as Geom, idx0, idx1, Infinity ) );
        }

        setIdxEager( false );
        setIdxThreshold( 16 );
    } );
} );
