// The live window of a time x scale with a span: between samples the right edge glides at the data's own rate, about
// one sample interval behind the newest x, so the line always reaches it.

import { abs, clamp, max, min } from './math';

/** Redraws a second of a gliding chart unless `scales.x.smooth` says otherwise. */
export const GLIDE_FPS = 30;

// samples closer than this are one arrival (several messages of one tick)
const SAME_ARRIVAL_MS = 8;
// data faster than the frames moves smoothly by itself; data slower than this isn't a live stream
const MIN_WAIT_MS     = 25;
const MAX_WAIT_MS     = 15000;

/**
 * How fast one chart's data grows (x units per arrival, ms between arrivals) and where its gliding edge is. Only the
 * data's x and the arrival times count: timestamps need not be the wall clock.
 */
export class Glide{
    /** the right edge, x units */
    edge: number = NaN;
    /** the edge last given to the x scale: another x.max means someone else moved it */
    shown: number = NaN;
    /** the newest x seen */
    newest: number = NaN;

    private mark  = NaN;    // the newest x at the last measured arrival
    private at    = 0;      // when it arrived
    private wait  = 0;      // smoothed ms between arrivals
    private step  = 0;      // smoothed x per arrival
    private jit   = 0;      // smoothed deviation of the waits
    private seen  = 0;      // intervals measured, up to 2
    private odd   = false;  // the last interval was a pause or a gap
    private moved = 0;      // when the edge last advanced

    /** Takes the newest x as of `now` (ms); a jump back, or ahead by more than `maxStep`, is another data set. */
    sample( x: number, now: number, maxStep: number ): void{
        const step = x - this.mark;

        if( !( 0 <= step && step <= maxStep ) ){
            this.seen   = 0;
            this.mark   = this.newest = x;
            this.at     = now;
            return;
        }

        this.newest = x;

        const wait = now - this.at;

        if( step == 0 || wait < SAME_ARRIVAL_MS ) return;

        this.at   = now;
        this.mark = x;

        // the first interval may be anything (history loaded, then a stream started): a very different second one replaces it
        const restart = this.seen == 0 || this.seen == 1 && wait * 3 < this.wait;
        const pause   = !restart && ( wait > this.wait * 3 + 50 || step > this.step * 4 );

        // a single pause or gap keeps the estimate, a second one in a row replaces it
        if( pause && this.seen == 2 && !this.odd ){
            this.odd = true;
            return;
        }

        this.odd = false;

        if( restart || pause ){
            this.wait = wait;
            this.step = step;
            this.jit  = 0;
            this.seen = 1;
            return;
        }

        const a = this.seen == 1 ? 0.5 : 0.2;

        this.jit  += a * ( abs( wait - this.wait ) - this.jit );
        this.wait += a * ( wait - this.wait );
        this.step += a * ( step - this.step );
        this.seen  = 2;
    }

    reset(): void{
        this.seen = 0;
        this.mark = this.newest = NaN;
    }

    /** whether the data arrives steadily enough to glide */
    get on(): boolean{
        return this.seen == 2 && MIN_WAIT_MS <= this.wait && this.wait <= MAX_WAIT_MS;
    }

    /** how far the edge runs behind the newest x: one interval, more when arrivals jitter */
    get lag(): number{
        return this.step * ( 1.15 + min( 0.85, 2 * this.jit / this.wait ) );
    }

    /** whether a sample is expected within `ms` of `now`: its redraw moves the edge too */
    expects( now: number, ms: number ): boolean{
        return abs( this.at + this.wait - now ) < ms;
    }

    /** whether samples stopped coming */
    stale( now: number ): boolean{
        return now - this.at > 4 * this.wait;
    }

    /** Starts (again) from x value `edge`: no time has passed for it. */
    start( edge: number, now: number ): void{
        this.edge  = edge;
        this.moved = now;
    }

    /**
     * Moves the edge to `now`: at the data's rate, faster or slower to stay `lag` behind, never back and never past the
     * newest x. A backlog of several intervals (a hidden tab) is skipped.
     */
    advance( now: number ): number{
        const rate  = this.step / this.wait;
        const ideal = this.newest - this.lag + rate * ( now - this.at );
        const err   = ideal - this.edge;
        const dt    = clamp( now - this.moved, 0, 100 );
        const next  = err > 3 * this.step ? ideal : this.edge + rate * dt * clamp( 1 + err / this.step, 0.5, 2 );

        this.moved = max( this.moved, now );

        return this.edge = max( this.edge, min( next, this.newest ) );
    }
}

/** One frame of a gliding chart; false once it has nothing left to move. */
export type GlideFrame = ( now: number ) => boolean;

// one animation frame loop for all charts, running only while some edge moves
const gliding = new Set<GlideFrame>();
let frame     = 0;
let frameAt   = 0;

function step( fn: GlideFrame ){
    if( !fn( frameAt ) ) gliding.delete( fn );
}

function tick( now: number ){
    // first, so a throwing hook can't stop the other charts
    frame = requestAnimationFrame( tick );

    // forEach with a named function: an iterator allocates a result object per step
    frameAt = now;
    gliding.forEach( step );

    if( gliding.size == 0 ) idle();
}

function idle(){
    cancelAnimationFrame( frame );
    frame = 0;
}

export function startGlide( fn: GlideFrame ): void{
    gliding.add( fn );
    frame ||= requestAnimationFrame( tick );
}

export function stopGlide( fn: GlideFrame ): void{
    if( gliding.delete( fn ) && gliding.size == 0 ) idle();
}
