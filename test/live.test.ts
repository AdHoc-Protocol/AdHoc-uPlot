import { describe, expect, it } from 'vitest';
import { Glide } from '../src/live';

// samples `step` x units apart arriving every `wait` ms, plus `jitter( i )` ms; returns the last arrival time
function feed( g: Glide, count: number, wait: number, step: number, jitter: ( i: number ) => number = () => 0 ){
    let now = 0;

    for( let i = 0; i < count; i++ ){
        now = i * wait + jitter( i );
        g.sample( i * step, now, 1000 );
    }

    return now;
}

describe( 'Glide', () => {
    it( 'is on after two steady intervals', () => {
        const g = new Glide();

        feed( g, 2, 1000, 1 );
        expect( g.on ).toBe( false );
        g.sample( 2, 2000, 1000 );
        expect( g.on ).toBe( true );
        expect( g.lag ).toBeCloseTo( 1.15 );
    } );

    it( 'discards a first interval unlike the second', () => {
        const g = new Glide();

        g.sample( 0, 0, 1000 );
        g.sample( 1, 9000, 1000 );
        g.sample( 2, 10000, 1000 );
        expect( g.on ).toBe( false );
        g.sample( 3, 11000, 1000 );
        expect( g.lag ).toBeCloseTo( 1.15 );
    } );

    it( 'never goes back or past the newest x, with jittering arrivals', () => {
        const g = new Glide();

        g.sample( 0, 0, 1000 );
        g.start( 0, 0 );

        let last = 0;

        for( let i = 1, t = 16; i < 60; i++ ){
            const at = i * 500 + ( i % 3 ) * 120;

            for( ; t < at; t += 16 ){
                if( !g.on ) continue;

                const e = g.advance( t );

                expect( e ).toBeGreaterThanOrEqual( last );
                expect( e ).toBeLessThanOrEqual( g.newest );
                last = e;
            }

            g.sample( i, at, 1000 );
        }

        expect( g.newest - last ).toBeLessThan( 2.5 );
    } );

    it( 'reaches the newest x within two intervals once the samples stop', () => {
        const g = new Glide();
        const t = feed( g, 5, 1000, 1 );

        g.start( 3, t );

        for( let now = t; now <= t + 2000; now += 16 ) g.advance( now );

        expect( g.edge ).toBe( 4 );
    } );

    it( 'starts over when x jumps back or too far ahead', () => {
        const g = new Glide();

        feed( g, 5, 1000, 1 );
        g.sample( 0, 6000, 1000 );
        expect( g.on ).toBe( false );
        feed( g, 5, 1000, 1 );
        g.sample( 5000, 6000, 1000 );
        expect( g.on ).toBe( false );
    } );

    it( 'does not glide data faster than frames', () => {
        const g = new Glide();

        feed( g, 20, 16, 1 );
        expect( g.on ).toBe( false );
    } );
} );
