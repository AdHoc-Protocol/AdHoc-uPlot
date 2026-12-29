// A canvas that slides under a fixed clip box: a gliding chart draws what moves once a sample, wider than the view,
// and then only shifts it (a compositor transform, no repaint).

import { placeDiv, placeTag } from './dom';
import { ceil } from './math';
import { SLIDE } from './strings';
import { fail } from './utils';

// the canvas width grows in steps, so the bitmap isn't reallocated whenever the lag changes a little
const WIDTH_STEP = 64;

export class Layer{
    readonly box: HTMLElement;
    readonly can: HTMLCanvasElement;
    readonly ctx: CanvasRenderingContext2D;

    constructor( parent: HTMLElement, before: HTMLElement ){
        const box = this.box = placeDiv( SLIDE );
        const can = this.can = placeTag( "canvas" );

        this.ctx = can.getContext( "2d" ) ?? fail( "no canvas 2d context" );
        box.appendChild( can );
        parent.insertBefore( box, before );
    }

    /**
     * Shows the box at canvas px `left, top, width, height`, and clears its canvas, `drawn` px wide; drawing then
     * takes chart coordinates.
     */
    open( left: number, top: number, width: number, height: number, drawn: number, pxRatio: number ): CanvasRenderingContext2D{
        const { box, can, ctx } = this;
        const w                 = ceil( drawn / WIDTH_STEP ) * WIDTH_STEP;

        if( can.width != w || can.height != height ){
            can.width  = w;
            can.height = height;
        }else{
            ctx.setTransform( 1, 0, 0, 1, 0, 0 );
            ctx.clearRect( 0, 0, w, height );
        }

        const bs = box.style;
        const cs = can.style;

        bs.display   = "";
        bs.left      = left / pxRatio + "px";
        bs.top       = top / pxRatio + "px";
        bs.width     = width / pxRatio + "px";
        bs.height    = height / pxRatio + "px";
        cs.width     = w / pxRatio + "px";
        cs.height    = height / pxRatio + "px";
        cs.transform = "";

        ctx.setTransform( 1, 0, 0, 1, -left, -top );

        return ctx;
    }

    /** Shifts what was drawn `x` css px to the left. */
    slide( x: number ): void{
        this.can.style.transform = `translate3d(${ -x }px,0,0)`;
    }

    /** Hides the box and releases the bitmap; open() allocates it again. */
    hide(): void{
        const { box, can } = this;

        box.style.display = "none";

        if( can.width != 0 ) can.width = can.height = 0;
    }
}
