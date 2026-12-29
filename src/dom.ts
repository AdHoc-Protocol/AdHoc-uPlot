// DOM helpers: environment, device pixel ratio tracking, element creation and change-only style writes.

import { change, dppxchange, OFF } from './strings';
import { fail } from './utils';

// the page, if any (undefined during SSR / in workers)
export const win: ( Window & typeof globalThis ) | undefined = typeof window !== 'undefined' ? window : undefined;
export const doc: Document | undefined                       = win?.document;

// ---- device pixel ratio ----

export let pxRatio = 1;

let dprQuery: MediaQueryList | undefined = undefined;

// devicePixelRatio has no change event, so watch a media query pinned to the current ratio and re-pin on each change
function syncPxRatio(){
    // (the first call pins the query even at 1x: without it, no later change would be seen)
    if( !win || dprQuery !== undefined && pxRatio === win.devicePixelRatio ) return;

    pxRatio = win.devicePixelRatio;

    dprQuery?.removeEventListener( change, syncPxRatio );
    dprQuery = win.matchMedia( `(min-resolution: ${ pxRatio - 0.001 }dppx) and (max-resolution: ${ pxRatio + 0.001 }dppx)` );
    dprQuery.addEventListener( change, syncPxRatio );

    win.dispatchEvent( new CustomEvent( dppxchange ) );
}

syncPxRatio();

// ---- classes & styles ----

export function addClass( el: Element, c: string | undefined ): void{
    if( c !== undefined ) el.classList.add( c );
}

export function remClass( el: Element, c: string | undefined ): void{
    if( c !== undefined ) el.classList.remove( c );
}

export function setStylePx( el: HTMLElement, name: "left" | "top" | "width" | "height" | "marginLeft" | "marginTop" | "borderWidth", value: number ): void{
    el.style[name] = value + 'px';
}

/** `instanceof` is false for elements of another window's document (popouts); the node type isn't. */
export function isElement( v: unknown ): v is HTMLElement{
    return typeof v === 'object' && v !== null && 'nodeType' in v && v.nodeType === 1;
}

/** Creates `<tag class=cls>` and inserts it into `targ` (before `refEl`, else last). */
export function placeTag<K extends keyof HTMLElementTagNameMap>( tag: K, cls?: string | undefined, targ?: HTMLElement | undefined, refEl?: Node | undefined ): HTMLElementTagNameMap[K]{
    const el = ( targ?.ownerDocument ?? doc ?? fail( "no DOM" ) ).createElement( tag );

    if( cls !== undefined ) el.className = cls;   // a new element: no DOMTokenList to create for it

    targ?.insertBefore( el, refEl ?? null );

    return el;
}

export function placeDiv( cls?: string | undefined, targ?: HTMLElement | undefined ): HTMLDivElement{
    return placeTag( "div", cls, targ );
}

// ---- change-only writes for elements moved every pointer frame (cursor lines & points) ----

// the last values written per element, compared as numbers so an unchanged frame touches nothing
interface ElState{
    x: number;
    y: number;
    w: number;
    h: number;
    centered: boolean;
    off: boolean;
    bg: string;
    border: string;
}

const elStates = new WeakMap<HTMLElement, ElState>();

function elState( el: HTMLElement ){
    let s = elStates.get( el );

    if( s === undefined ){
        s = { x: NaN, y: NaN, w: NaN, h: NaN, centered: false, off: false, bg: '', border: '' };
        elStates.set( el, s );
    }

    return s;
}

// the crosshair's transforms move along one axis over whole px: their strings are kept
const alongX: string[] = [];
const alongY: string[] = [];

function along( kept: string[], v: number, head: string, tail: string ): string{
    return ( v & 8191 ) === v ? kept[v] ??= head + v + tail : head + v + tail;
}

// hides an element (OFF) while its position is outside [0, xMax] × [0, yMax]
function elOff( el: HTMLElement, s: ElState, x: number, y: number, xMax: number, yMax: number ): void{
    const off = x < 0 || y < 0 || x > xMax || y > yMax;

    if( off !== s.off ) el.classList.toggle( OFF, s.off = off );
}

// a hover point's coordinates are custom properties (see uPlot.css), each a kept string per whole px: a translate()
// of both would be a new string at every cursor move
const pxs: string[] = [];

function pxOf( v: number ): string{
    return v >= -16 && v < 8176 ? pxs[v + 16] ??= v + "px" : v + "px";
}

/** Moves hover point `el` to (x, y) css px; hides it (OFF) while it's outside [0, xMax] × [0, yMax]. */
export function elPoint( el: HTMLElement, x: number, y: number, xMax: number, yMax: number ): void{
    const s = elState( el );

    if( x === s.x && y === s.y ) return;

    if( x !== s.x ) el.style.setProperty( "--u-x", pxOf( s.x = x ) );
    if( y !== s.y ) el.style.setProperty( "--u-y", pxOf( s.y = y ) );

    elOff( el, s, x, y, xMax, yMax );
}

/** Moves a crosshair line along its axis (the other coordinate is 0); hides it (OFF) while it's outside the plot. */
export function elTrans( el: HTMLElement, x: number, y: number, xMax: number, yMax: number ): void{
    const s = elState( el );

    if( x === s.x && y === s.y ) return;

    s.x = x;
    s.y = y;

    el.style.transform = y === 0 ? along( alongX, x, "translate(", "px,0px)" ) : along( alongY, y, "translate(0px,", "px)" );

    elOff( el, s, x, y, xMax, yMax );
}

export function elColor( el: HTMLElement, bg: string, border: string ): void{
    const s = elState( el );

    if( bg === s.bg && border === s.border ) return;

    s.bg     = bg;
    s.border = border;

    el.style.background  = bg;
    el.style.borderColor = border;
}

/** Sizes `el`; `centered` offsets it by half its size so its translate positions its center. */
export function elSize( el: HTMLElement, w: number, h: number, centered: boolean ): void{
    const s = elState( el );

    if( w === s.w && h === s.h && centered === s.centered ) return;

    s.w        = w;
    s.h        = h;
    s.centered = centered;

    el.style.width      = w + "px";
    el.style.height     = h + "px";
    el.style.marginLeft = centered ? -w / 2 + "px" : '0';
    el.style.marginTop  = centered ? -h / 2 + "px" : '0';
}

// ---- draws ----

type DrawFn = () => void;

// The charts' draws of a frame share one animation frame callback, so what they hand the GPU goes in one submission
// (with a callback each, microtasks - and so the submit - run between them). The two lists take turns and are never
// truncated: their storage would be allocated again
let draws: ( DrawFn | undefined )[]   = [];
let running: ( DrawFn | undefined )[] = [];
let drawCount                         = 0;
let drawFrame                         = 0;

export function queueDraw( fn: DrawFn ): void{
    draws[drawCount++] = fn;
    drawFrame ||= requestAnimationFrame( runDraws );
}

export function unqueueDraw( fn: DrawFn ): void{
    let i = draws.indexOf( fn );

    if( i >= 0 ) draws[i] = undefined;

    i = running.indexOf( fn );

    if( i >= 0 ) running[i] = undefined;
}

function runDraws(){
    const list  = draws;
    const count = drawCount;

    draws     = running;
    running   = list;
    drawCount = drawFrame = 0;

    for( let i = 0; i < count; i++ ){
        const fn = list[i];

        if( fn === undefined ) continue;

        list[i] = undefined;

        // one chart's error doesn't keep the others from drawing
        try{
            fn();
        }catch( e ){
            reportError( e );
        }
    }
}

// ---- viewport visibility ----

type ViewFn = ( visible: boolean ) => void;

interface ViewWatch{
    /**
     * Calls fn whenever el comes within the margin or leaves it (also when an ancestor's overflow clips it or
     * `display: none` hides it). Without IntersectionObserver it never calls.
     */
    on: ( el: Element, fn: ViewFn ) => void;
    off: ( el: Element ) => void;
}

/** Watches whether elements are within `margin` of the viewport, through one IntersectionObserver for all charts. */
function viewWatch( margin: string ): ViewWatch{
    const callbacks = new Map<Element, ViewFn>();

    let observer: IntersectionObserver | undefined = undefined;

    function onIntersect( entries: IntersectionObserverEntry[] ){
        for( const e of entries ) callbacks.get( e.target )?.( e.isIntersecting );
    }

    return {
        on( el, fn ){
            if( typeof IntersectionObserver == 'undefined' ) return;

            // scrollMargin: the same margin inside nested scrollers (ignored where unsupported)
            const opts = { rootMargin: margin, scrollMargin: margin };

            observer ??= new IntersectionObserver( onIntersect, opts );
            callbacks.set( el, fn );
            observer.observe( el );
        },
        off( el ){
            callbacks.delete( el );
            observer?.unobserve( el );
        },
    };
}

/** In view or about to be: charts draw and follow the sync group. */
export const nearView: ViewWatch = viewWatch( '200px' );

/** Anywhere around the viewport: a chart beyond it gives its bitmaps back. */
export const farView: ViewWatch = viewWatch( '1000px' );

// ---- listeners ----

const passive        = { passive: true };
const passiveCapture = { passive: true, capture: true };

declare global{
    interface WindowEventMap{
        /** uPlot: the device pixel ratio changed (browser zoom, moving to another screen). */
        [dppxchange]: CustomEvent;
    }
}

/** addEventListener, passive by default (`true` adds capture; pass options for anything else). */
export function on<K extends keyof WindowEventMap>( ev: K, el: Window, cb: ( e: WindowEventMap[K] ) => void, opts?: boolean | AddEventListenerOptions ): void;
export function on<K extends keyof HTMLElementEventMap>( ev: K, el: HTMLElement, cb: ( e: HTMLElementEventMap[K] ) => void, opts?: boolean | AddEventListenerOptions ): void;
export function on( ev: string, el: EventTarget, cb: EventListener, opts?: boolean | AddEventListenerOptions ): void{
    el.addEventListener( ev, cb, typeof opts == 'object' ? opts : opts ? passiveCapture : passive );
}
