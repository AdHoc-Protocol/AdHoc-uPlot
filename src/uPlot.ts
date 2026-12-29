/// <reference path="./types.d.ts" />
/*
 * ===============================================================================================================
 * PERFORMANCE ARCHITECTURE: ZERO-COPY LOGICAL RING BUFFER
 * ===============================================================================================================
 *
 * Motivation: The "Streaming" Bottleneck
 * --------------------------------------
 * Traditional charting libraries manage data as simple arrays. "Streaming" (adding new points) requires
 * shifting the entire array in memory (`data.shift()` or `data.copyWithin()`).
 *
 * As datasets grow (50k - 100k+ points), moving N items of memory 60 times a second creates massive
 * CPU overhead, garbage collection churn, and UI jank.
 *
 * The Solution: Logical Ring Buffer (Circular Buffer)
 * ---------------------------------------------------
 * uPlot decouples the "Logical Index" (time-order) from the "Physical Index" (memory location).
 *
 * 1. Zero Memory Movement:
 *    Data arrays remain static in memory. To "shift" the window, we simply increment a `head` pointer.
 *    New data overwrites the oldest data at the physical index calculated relative to the head.
 *    Complexity drops from O(N) to O(1) (or O(K) where K is the chunk size).
 *
 * 2. Power of Two Alignment:
 *    We enforce buffer sizes to be Powers of Two (e.g., 4096, 65536). This allows instant index wrapping
 *    using Bitwise AND (`& mask`) instead of the slower Modulo (`%`) operator.
 *
 *    Physical Index = (head + logicalIndex) & mask;
 *
 * Use Case: Infinite Bi-Directional Navigation (Virtual Scrolling)
 * ----------------------------------------------------------------
 * This architecture enables a specific high-performance scenario:
 *
 * 1. The Cache: The Ring Buffer acts as a fixed-size "Window" into a massive server-side dataset
 *    (e.g., user holds 65k points in browser memory, but server has 10TB).
 *
 * 2. Navigation: The user pans freely into the past or future.
 *
 * 3. The Edge Case: When the user pans near the edge of the loaded buffer:
 *    - Query the next chunk via WebSocket.
 *    - Write the chunk directly into the Ring Buffer's columns (`uPlot.Ring`).
 *    - If panning BACKWARDS (history): `reserve` / `at` / `prepend` publish it in front of the oldest row, as far as
 *      there is room.
 *    - If panning FORWARDS (future): `append` each row; a full ring gives up its oldest.
 *
 * Result: The user perceives infinite, smooth scrolling through history. The browser never reallocates
 * arrays, never garbage collects massive buffers, and simply overwrites static memory slots.
 *
 * API Extension: Decoupling Capacity from Active Length (The "Count" Feature)
 * ---------------------------------------------------------------------------
 *
 * THE LIMITATION OF TRADITIONAL CHARTING LOGIC:
 * Most libraries (including the original uPlot) assume that `array.length` represents the number of
 * valid data points. This creates significant overhead when trying to implement a Ring Buffer:
 *
 * 1. The "Garbage" Tail: If you pre-allocate a 64k buffer but only have 100 valid points so far,
 *    traditional logic would try to render the 63,900 empty/garbage slots. To prevent this, you were
 *    forced to create a view using `.subarray(0, 100)` on every frame.
 *
 * 2. The Wrap-Around: When the ring wraps (e.g., data is logically contiguous but physically split
 *    as `[Start...End, Start...]`), traditional logic breaks because it expects strictly sorted,
 *    contiguous memory. You were forced to use `.copyWithin()` or `.set()` to physically realign
 *    the data into a linear sequence every time the buffer wrapped.
 *
 * THE SOLUTION (Zero-Copy Update):
 * `setData(columns, { ring })` tells uPlot to ignore `array.length` and render exactly `ring.count`
 * logical points starting at physical slot `ring.head` (see `uPlot.Ring`, ring.ts: the one way to stream).
 *
 * A ring "fills then rolls" with zero allocations: `count` grows while `head` stays 0; once full, each new row
 * overwrites the oldest and `head` advances.
 *
 * Result: The underlying TypedArrays are allocated ONCE. We never slice, never subarray, and never copy.
 *
 * Implementation Details:
 * -----------------------
 * - `u.head`: physical slot of logical index 0 (the oldest point).
 * - `u.mask`: `ring.capacity - 1` in ring mode, `0xFFFFFFFF` (no wrap) for plain `setData(data)`.
 * - `u.count`: active logical length (`dataLen` inside the constructor).
 * - Renderers (`linear`, `bars`, etc.) access data solely via `data[(head + i) & mask]`.
 * - NaN marks a gap just like null (Float64Array buffers can't hold null), and so does `series.gapValue`
 *   (integer buffers can hold neither).
 * - A block min/max index per column (`src/minMaxIndex.ts`) answers range min/max for dense views. It's
 *   invalidated by setData / redraw() and patched for a ring's new rows, so data
 *   written in place must be followed by one of those calls.
 * - setData takes head / count at once; its effects (series caches, the setData hook, re-ranging x) are applied once
 *   at the next commit, so a burst of setData calls costs one commit.
 *
 * Follow modes (`u.follow`): data mutations re-range x accordingly - 'auto': fit the whole buffer, or the newest
 * `scales.x.span` (initial, after `setData(data)` / double-click); 'tail': track the live edge at the user's span;
 * 'none': leave the view alone once the user has panned into history. Gestures and `setScale('x')` pick tail vs.
 * history by where the view ends up (back on the live edge at the window's span: 'auto'). A time x with a span is a
 * live window (live.ts, `scales.x.smooth`): while it follows a streaming ring, the right edge glides between samples.
 * History or not is still told from the edge, which runs behind the newest point. A gesture holds non-x
 * scales where it left them until x next moves without the user (`setScale('x')`, tail, fit-all); an explicit
 * `setScale` on a non-x scale pins it (`_pin`) until reset.
 *
 * ===============================================================================================================
 * INTERACTION MODEL: DIRECT MANIPULATION (Maps / TradingView style)
 * ===============================================================================================================
 *
 * Hard-coded, identical on desktop and mobile, built on Pointer Events (mouse, pen and touch share one path):
 *   - 1 pointer drag:   pan x and y (dragging left reveals newer data)
 *   - 2 pointers:       pinch-zoom x around the centroid (y too on vertical / scatter charts) while panning
 *   - wheel:            zoom x around the cursor, ~10% per notch, proportional on trackpads; y is pinned
 *   - dblclick / double-tap: reset every scale to auto
 *
 * Implementation Details:
 * -----------------------
 * - Handlers only record input; one requestAnimationFrame applies it - scales and cursor in a single
 *   `batch()`. Pans/zooms work in transformed scale space, so log/asinh scales behave too.
 * - `.u-over` has `touch-action: none`; pointerdown/wheel listeners are non-passive to own the gesture.
 * - Commits run on a microtask; canvas painting is coalesced to one draw per animation frame, skipped while the chart
 *   is out of view (it draws once when back). `batch()` paints synchronously either way.
 *
 * ===============================================================================================================
 */

// CSS is imported from src/index.ts (the package entry) so it stays out of the auto-emitted
// dist/uPlot.d.ts - consumers without a CSS-module shim were failing to resolve it, which
// silently flattened the imported class to `any` and lost the statics.

import {
    FEAT_JOIN,
    FEAT_LEGEND,
    FEAT_LIVE,
    FEAT_PATHS,
    FEAT_PATHS_LINEAR,
    FEAT_PATHS_HEATMAP, FEAT_PATHS_SCATTER,
    FEAT_GPU,
    FEAT_POINTS,
    FEAT_TIME,
} from './feats';

import { abs, asinh, ceil, clamp, fixedDec, guessDec, incrRound, inf, log10, max, min, PI, pow, round, roundDec, sinh, sqrt } from './math';
import { assign, copy, EMPTY_ARR, fail, fnOrSelf, type FnOf, isStr, isUndef, keysOf, memoKey, microTask, noRange, retArg0, retArg1, retUndef } from './utils';
import { hasValue, join, minMaxOut, scanMinMax } from './data';
import { autoLimit, clampScale, rangeAsinh, rangeAsinhScale, isRange, rangeDataX, rangeIn, rangeLog, rangeLogScale, rangeNum, rangePad, rangePaddedY } from './range';

import {
    asinhAxisSplits,
    autoPadSide,
    findIncr,
    fmtNum,
    log10AxisValsFilt,
    log2AxisValsFilt,
    logAxisSplits,
    numAxisSplits,
    numAxisVals,
    memoVals,
    numIncrs,
    rescaleFonts,
    scaleFont,
    SIDE_BOTTOM,
    SIDE_IDX,
    SIDE_LEFT,
    SIDE_TOP,
    SIDES,
    wholeIncrs,
} from './axis';

import { compileStamps, isStampCfg, TIME_SERIES_TPL, timeAxisVal, timeAxisVals, timeKitMs, timeKitS, timeSeriesVal } from './time';
import { fmtDate, tzDate } from './date';
import { Ring } from './ring';
import { column, type Gapped, NO_GAP } from './column';
import { GLIDE_FPS, Glide, startGlide, stopGlide } from './live';
import { Layer } from './layer';

import {
    AXIS,
    BOTTOM,
    CURSOR_PT,
    CURSOR_X,
    CURSOR_Y,
    dblclick,
    dppxchange,
    HEIGHT,
    LEFT,
    LEGEND,
    LEGEND_DISP,
    LEGEND_INLINE,
    LEGEND_LABEL,
    LEGEND_LIVE,
    LEGEND_MARKER,
    LEGEND_SERIES,
    LEGEND_VALUE,
    mouseleave,
    mousemove,
    OFF,
    ORI_HZ,
    ORI_VT,
    OVER,
    PROBE,
    resize,
    RIGHT,
    scroll,
    TITLE,
    TOP,
    transparent,
    UNDER,
    UPLOT,
    WIDTH,
    WRAP,
    xrange,
} from './strings';

import { isElement, addClass, elColor, elPoint, elSize, elTrans, farView, nearView, on, placeDiv, placeTag, pxRatio as pxRatioGlobal, queueDraw, remClass, setStylePx, unqueueDraw, win } from './dom';

import {
    type AxisDefaults,
    cursorOpts,
    legendOpts,
    numSeriesLabel,
    numSeriesVal,
    ptDia,
    type SeriesDefaults,
    timeSeriesLabel,
    withDefault,
    withDefaults,
    xAxisOpts,
    xScaleOpts,
    xSeriesOpts,
    yAxisOpts,
    yScaleOpts,
    ySeriesOpts,
} from './defaults';

import { gpuOff, gpuReady, gpuSmallToo, gpuUnwatch, gpuWatch, LineLayer, rgbOf } from './gpu';
import { _sync } from './sync';
import { offThemeChange, onThemeChange, themeCss, themeFallback, themeProps } from './theme';
import { mmIndex, mmInvalidate, mmNextCommit, mmOut, mmQuery, mmSlotsChanged, mmStreamed } from './minMaxIndex';

import { points } from './paths/points';
import { linear } from './paths/linear';
import { scatter as scatterBuilder } from './paths/scatter';
import { addGap, BAND_CLIP_FILL, BAND_CLIP_STROKE, clipGaps, orient, pxRoundGen, releaseGeoms, columnsForget, seriesFillTo, chunkStroke, LinePaths, bandOf } from './paths/utils';

type StrokeStyle = CanvasRenderingContext2D['strokeStyle'] | undefined;
type FillStyle   = CanvasRenderingContext2D['fillStyle'] | undefined;

/** setSeries changes, also carried across sync groups */
type SeriesChange = { show?: boolean, focus?: boolean };

type HookName = uPlot.Hooks.Name;

// one callback of hook K
type HookFn<K extends HookName> = NonNullable<uPlot.Hooks.Defs[K]>;

// a hook's arguments after self
type HookArgs<K extends HookName> = NonNullable<uPlot.Hooks.Defs[K]> extends ( self: uPlot, ...args: infer A ) => unknown ? A : never;

const bound = ( v: number ) => v !== v ? undefined : v;

// A data extent or working range, NaN: none. A class of its own, not a { min, max } literal: V8 gives all literals
// with these keys one layout, and as some hold undefined, every fraction written to any of them would be boxed.
class Extent{
    min = NaN;
    max = NaN;
}

// live charts, their plot rects re-measured on window resize / scroll
const livePlots = new Set<uPlot>();

// an axis label's lines, kept per label: a custom formatter returns new arrays of the same labels on every commit
const linesOf = memoKey( ( label: string ) => label.split( '\n' ) );

function invalidateRects(){ for( const u of livePlots ) u.syncRect( true ); }

if( win !== undefined ){
    on( resize, win, invalidateRects );
    on( scroll, win, invalidateRects, true );
    on( dppxchange, win, () => uPlot.pxRatio = pxRatioGlobal );
}

// default builders, shared by every series that doesn't set its own
const linearPath = FEAT_PATHS && FEAT_PATHS_LINEAR ? linear() : undefined;
const pointsPath = FEAT_POINTS ? points() : undefined;
const scatterPath = FEAT_PATHS && FEAT_PATHS_SCATTER ? scatterBuilder() : undefined;
// css px around a scatter marker that still hovers it, unless cursor.hover.prox says
const HOVER_XY_PROX = 5;

// What series and scales point at lives outside the constructor: a closure made inside it keeps the whole chart, and
// the path builders, shared by all charts, hold on to the series and scales of their last build

// value → px along a horizontal / vertical scale of dim px starting at off (vertical scales grow upwards)
function getHPos( val: number, scale: uPlot.Scale.Resolved, dim: number, off: number ){
    const pct = scale.valToPct( val );
    return off + dim * ( scale.dir == -1 ? 1 - pct : pct );
}

function getVPos( val: number, scale: uPlot.Scale.Resolved, dim: number, off: number ){
    const pct = scale.valToPct( val );
    return off + dim * ( scale.dir == -1 ? pct : 1 - pct );
}

function getPos( val: number, scale: uPlot.Scale.Resolved, dim: number, off: number ){
    return scale.ori == 'horizontal' ? getHPos( val, scale, dim, off ) : getVPos( val, scale, dim, off );
}

// value → fraction of the scale's range, in transformed space (_min/_max); a log scale's clamps through its chart, in a
// function of its own, as closures of one scope share what they capture
function logValToPct( self: uPlot, sc: uPlot.Scale.Resolved ): ( val: number ) => number{
    return val => ( log10( 0 < val ? val : sc.clamp( self, val, sc.min ?? NaN, sc.max ?? NaN, sc.key ) ) - sc._min ) / ( sc._max - sc._min );
}

function initValToPct( sc: uPlot.Scale.Resolved ): ( val: number ) => number{
    switch( sc.distr ){
        case 'asinh':
            return val => ( asinh( val, sc.asinh ) - sc._min ) / ( sc._max - sc._min );
        case 'custom':
            return val => ( sc.fwd( val ) - sc._min ) / ( sc._max - sc._min );
        default:
            return val => ( val - sc._min ) / ( sc._max - sc._min );
    }
}

// a range config as a range function
function cfgRange( cfg: uPlot.Range.Config ): uPlot.Scale.Range{
    return ( _self: uPlot, data: uPlot.Range.Extents ) => isRange( data ) ? rangeIn( data, cfg, false ) : noRange;
}

// the time axis & legend helpers of one timestamp unit (ms per x unit)
function timeFormats( ms: number, tzDateOpt: uPlot.LocalDateFromUnix | undefined, fmtDateOpt: uPlot.DateFormatterFactory | undefined ){
    const kit        = ms == 1 ? timeKitMs : timeKitS;
    const tzDateAt   = tzDateOpt || ( ( ts: number ) => new Date( round( ts / ms ) ) );
    const fmtDateFor = fmtDateOpt || fmtDate;

    return {
        tzDate   : tzDateAt,
        fmtDate  : fmtDateFor,
        incrs    : kit.incrs,
        splits   : kit.splitsFor( tzDateAt ),
        vals     : timeAxisVals( tzDateAt, compileStamps( kit.stamps, fmtDateFor ) ),
        seriesVal: timeSeriesVal( tzDateAt, fmtDateFor( TIME_SERIES_TPL ) ),
    };
}

// without the tzDate / fmtDate options the helpers, and with them their per-tick caches, serve every chart
const defaultTimeFormats = new Map<number, ReturnType<typeof timeFormats>>();

function sharedTimeFormats( ms: number ){
    let formats = defaultTimeFormats.get( ms );

    if( formats === undefined ) defaultTimeFormats.set( ms, formats = timeFormats( ms, undefined, undefined ) );

    return formats;
}

/**
 * A small, fast canvas chart for time series, lines, areas, bars & points: linear / log / asinh / custom scales,
 * zero-copy ring buffers for streaming, pan / pinch / wheel interaction, legend, cursor sync, CSS themes, plugins.
 */
export class uPlot{
    /** The device pixel ratio used for high-DPI displays. */
    pxRatio!: number;

    /** The configured bands for highlighting regions between series. */
    bands!: uPlot.Band.Resolved[];

    /** The options object passed to the constructor. Most fields are consumed
     *  once at init and won't react to mutation, but a few are read on each
     *  use - notably `loadStrategy` and `onLoadRange`. Mutate carefully. */
    opts!: uPlot.Options;

    /** Ring buffer: physical slot of logical index 0 (the oldest point). */
    head: number = 0;
    /** Ring buffer: `bufferLen - 1` in ring mode, `0xFFFFFFFF` (no wrap) otherwise. */
    mask: number = 0;
    /** Active logical point count. Physical index of logical `i` is `(head + i) & mask`. */
    count: number = 0;

    /** Paged-loader state. `false` when idle, `'past'` or `'future'` while a
     *  `onLoadRange` fetch is in flight. Gestures keep working during this
     *  window - read it from a draw hook to render a shimmer or spinner. */
    loading: false | 'past' | 'future' = false;

    /**
     * How x reacts to new data. `'auto'`: the chart ranges it (all data, or the newest `scales.x.span`); `'tail'`:
     * the user's span, pinned to the newest point; `'none'`: it stays where the user put it (also during a drag).
     */
    follow: uPlot.FollowMode = 'auto';

    /** The data as drawn: `data`, with ordinal x replaced by logical indices. */
    _data!: uPlot.AlignedData;

    /** Normalized padding functions for each side [top, right, bottom, left] */
    padding!: FnOf<uPlot.PaddingSide>[];

    /** Calculated padding values in CSS pixels [top, right, bottom, left] */
    _padding!: number[];

    /**
     * Creates a uPlot instance.
     * @param opts - Chart options.
     * @param initData - Chart data.
     * @param targ - Target element or a function that receives the instance and an init function.
     *               When passing a function, call `init()` after attaching `self.root` to the DOM.
     */
    constructor(
        opts: uPlot.Options,
        initData?: uPlot.AlignedData,
        targ?: HTMLElement | ( ( self: uPlot, init: () => void ) => void )
    ){
        const self = this;

        // the data as given, and as drawn (ordinal x replaced by logical indices)
        let rawData: uPlot.AlignedData = [ [] ];
        let data: uPlot.AlignedData    = rawData;
        // what the last setData( …, { ring } ) saw, to tell the rows that are new since (see ringAdvanced)
        let seenRing: Ring | undefined = undefined;
        let seenRevision  = 0;
        let seenAppended  = 0;
        let seenPrepended = 0;
        const seenColumns: uPlot.AlignedData[number][] = [];

        // pointer position the cursor follows, css px within .u-over (-10 = outside), before cursor.move
        let ptrLeft    = -10;
        let ptrTop     = -10;

        // ring buffer state: `head`/`mask`/`dataLen` are the canonical closure state; `self.head`/`self.mask`/`self.count`
        // mirror them for path builders and plugins (kept in lock-step by `setRing`).
        //   - head    = physical slot of logical index 0 (the oldest point)
        //   - mask    = bufferLen - 1 in ring mode (POT length), 0xFFFFFFFF otherwise (no wrap)
        //   - dataLen = active logical count; physical idx = (head + i) & mask
        let head    = 0;
        let mask    = 0xFFFFFFFF;
        let dataLen = 0;

        function setRing( _head: number, _len: number ){
            self.head  = head = _head;
            self.count = dataLen = _len;
            self.mask  = mask;
        }

        setRing( 0, 0 );

        // the logical index in [lo, hi] of an ascending ring-mapped column whose value is closest to val
        function closestIdxRing( val: number, xData: ArrayLike<number>, lo = 0, hi = dataLen - 1 ){
            const first = lo;
            const last  = hi;

            while( lo <= hi ){
                const mid = lo + hi >> 1;
                const v   = xData[head + mid & mask];

                if( v < val ) lo = mid + 1;
                else if( v > val ) hi = mid - 1;
                else return mid;
            }

            // val lies between hi and lo = hi + 1 (or outside the range)
            return hi < first ? first :
                   lo > last ? last :
                   val - xData[head + hi & mask] <= xData[head + lo & mask] - val ? hi : lo;
        }

        let pxRatio = opts.pxRatio ?? pxRatioGlobal;

        // re-scales fonts and canvas after a device pixel ratio change
        function setPxRatio( _pxRatio?: number ){
            pxRatio = self.pxRatio = _pxRatio ?? pxRatioGlobal;

            for( const axis of axes ) rescaleFonts( axis, pxRatio );

            _setSize( self.width, self.height, true );
        }

        self.pxRatio    = pxRatio;
        self.setPxRatio = setPxRatio;


        self.valToPosH = getHPos;
        self.valToPosV = getVPos;

        let ready   = false;
        self.status = 0;

        // root > title?, wrap > (under, canvas, over: cursor & pointer input), legend?
        const root = self.root = placeDiv( UPLOT );

        if( opts.id !== undefined ) root.id = opts.id;

        addClass( root, opts.class );

        if( opts.title ) placeDiv( TITLE, root ).textContent = opts.title;

        const can = placeTag( "canvas" );
        const mainCtx = self.ctx = can.getContext( "2d" ) ?? fail( "no canvas 2d context" );
        // what draws go to: the chart's canvas, or a moving layer's while a sliding frame is drawn
        let ctx = mainCtx;

        const wrap = placeDiv( WRAP, root );

        // series lines through WebGPU, on a canvas over the chart's (see gpu.ts)
        const wantsGpu = FEAT_GPU && opts.gpu !== false;
        let lineLayer: LineLayer | undefined;
        // this draw's lines go there
        let linesOnGpu = false;

        // the device arrived or was lost
        function gpuChanged(){ self.redraw( false ); }


        // every listener is bound with this signal so destroy() detaches them all at once
        const listeners = new AbortController();

        function listen<K extends keyof WindowEventMap>( ev: K, el: Window, fn: ( e: WindowEventMap[K] ) => void, passive?: boolean ): void;
        function listen<K extends keyof HTMLElementEventMap>( ev: K, el: HTMLElement, fn: ( e: HTMLElementEventMap[K] ) => void, passive?: boolean ): void;
        function listen( ev: string, el: EventTarget, fn: EventListener, passive = true ){
            el.addEventListener( ev, fn, { passive, signal: listeners.signal } );
        }

        const under = self.under = placeDiv( UNDER, wrap );
        wrap.appendChild( can );
        const over = self.over = placeDiv( OVER, wrap );

        // theme colors resolve from CSS (see theme.ts) through one hidden probe element inside the chart, each color in a
        // property of its own set once: re-reading them all then costs a single style pass
        const theme     = self.theme = assign( {}, themeFallback );
        const themeKeys = keysOf( themeCss );
        const probe     = placeTag( "i", PROBE, root );

        probe.style.color = "inherit";   // currentColor in the theme expressions is the chart's text color

        for( const key of themeKeys ) probe.style[themeProps[key]] = themeCss[key];

        const probeStyle = getComputedStyle( probe );

        /** Re-reads the theme colors from CSS; redraws if any changed. */
        function syncTheme(){
            let changed = false;

            for( let i = 0; i < themeKeys.length; i++ ){
                const key   = themeKeys[i];
                const color = probeStyle[themeProps[key]] || themeFallback[key];

                if( color === theme[key] ) continue;

                theme[key] = color;
                changed    = true;
            }

            if( !changed || !ready ) return;

            paintEpoch++;
            shouldSetCursor ||= !!showCursor && 0 <= cursor.left;
            commit();
        }

        self.syncTheme = syncTheme;

        // options are copied, data isn't: the chart reads the caller's arrays, as with the second argument and setData
        const { data: optsData, ...ownOpts } = opts;
        opts = copy( ownOpts );
        if( optsData !== undefined ) opts.data = optsData;

        // plugins may rewrite the options
        for( const p of opts.plugins ?? [] ) if( p.opts ) opts = p.opts( self, opts ) || opts;

        const ms      = opts.ms || 1e-3;   // x units per millisecond: 1e-3 for timestamps in seconds, 1 for ms

        // Series, axes, scales, bands, cursor and legend are built from their options merged over the defaults, with
        // value-or-callback options as callbacks (initSeries, initAxis, initScale, toBand, …); series and axes are
        // built once scales, cursor and legend exist.
        const seriesOpts = withDefaults( opts.series ?? [], xSeriesOpts, ySeriesOpts );
        const axesOpts   = withDefaults( opts.axes ?? [], xAxisOpts, yAxisOpts, true );

        const series: uPlot.Series.Resolved[]              = self.series = [];
        const axes: uPlot.Axis.Resolved[]                  = self.axes = [];
        const scales: Record<string, uPlot.Scale.Resolved> = self.scales = {};
        const bands: uPlot.Band.Resolved[]                 = self.bands = [];

        // most options are read once at init; a few (onLoadRange, loadStrategy) are read live and may be changed here
        self.opts = opts;

        for( const b of opts.bands ?? [] ) bands.push( toBand( b ) );

        const xScaleKey = seriesOpts[0]?.scale ?? xSeriesOpts.scale;
        // the series bring their own x / y columns (series.xy) instead of sharing the data's x
        const scatter = FEAT_PATHS_SCATTER && seriesOpts.some( s => s.xy !== undefined );


        // layers in paint order
        const layers: Record<uPlot.DrawOrderKey, () => void> = { axes: drawAxesGrid, series: drawSeries };
        const drawOrder = ( opts.drawOrder || [ "axes", "series" ] ).map( key => layers[key] );

        // creates scale scaleKey from its options (and the scale it derives from) once
        function initScale( scaleKey: string ){
            if( scales[scaleKey] !== undefined ) return;

            const scaleOpts: uPlot.Scale = opts.scales?.[scaleKey] ?? {};
            const from                   = scaleOpts.from;

            if( from !== undefined ) initScale( from );

            // a dependent scale inherits its base's options (range included), overridden by its own
            const so = assign( {}, from !== undefined ? scales[from] : scaleKey == xScaleKey ? xScaleOpts : yScaleOpts, scaleOpts );

            let rn: uPlot.Scale.Range | undefined = so.range;

            if( from === undefined ){
                const isTime = FEAT_TIME && so.time;

                // y scales and a scatter chart's non-time x: a [min, max] with an undefined limit auto-ranges that side,
                // and a range config becomes a range function
                if( scaleKey !== xScaleKey || scatter && !isTime ){
                    if( Array.isArray( rn ) && ( rn[0] === undefined || rn[1] === undefined ) ){
                        const lo = rn[0];
                        const hi = rn[1];

                        rn = {
                            min: lo === undefined ? autoLimit : { mode: 'always', hard: lo, soft: lo },
                            max: hi === undefined ? autoLimit : { mode: 'always', hard: hi, soft: hi },
                        };
                    }

                    if( typeof rn == 'object' && !Array.isArray( rn ) ) rn = cfgRange( rn );
                }

                // default range: log / asinh snap to magnitudes; otherwise x spans the data, y is padded
                rn ||= isTime ? rangeDataX :
                       so.distr == 'log' ? rangeLogScale :
                       so.distr == 'asinh' ? rangeAsinhScale :
                       scaleKey == xScaleKey && !scatter ? rangeDataX :
                       rangePaddedY;
            }

            // a fixed [min, max] never auto-ranges; _min / _max: the range in transformed space (e.g. log10)
            const sc: uPlot.Scale.Resolved = {
                ...so,
                key     : scaleKey,
                range   : fnOrSelf( rn ),
                auto    : fnOrSelf( from === undefined && Array.isArray( rn ) ? false : so.auto ),
                clamp   : fnOrSelf( so.clamp || clampScale ),
                fwd     : so.fwd ?? retArg0,
                bwd     : so.bwd ?? retArg0,
                valToPct: retArg0,
                min     : so.min,
                max     : so.max,
                _min    : NaN,
                _max    : NaN,
                _range  : [ NaN, NaN ],
            };

            sc.valToPct      = sc.distr == 'log' ? logValToPct( self, sc ) : initValToPct( sc );
            scales[scaleKey] = sc;
        }

        initScale( "x" );
        initScale( "y" );

        for( const s of seriesOpts ) initScale( s.scale );

        for( const a of axesOpts ) initScale( a.scale );

        for( const k in opts.scales ) initScale( k );

        const scaleX = scales[xScaleKey];

        const xScaleDistr = scaleX.distr;

        // a time x with a span is a live window: following it glides between samples (see live.ts)
        const glide = FEAT_LIVE && FEAT_TIME && !scatter && scaleX.time && xScaleDistr == 'linear' && scaleX.smooth !== false ? new Glide() : undefined;

        // px snapping of what stands still, and of what a live window moves (series, x grid and ticks): none there,
        // or lines would change shape with every step
        const pxAlign  = +( opts.pxAlign ?? 1 );
        const xPxAlign = +( opts.pxAlign ?? ( glide !== undefined && scaleX.span !== undefined ? 0 : 1 ) );
        const pxRound  = pxRoundGen( pxAlign );
        const xPxRound = pxRoundGen( xPxAlign );

        const valToPosX = scaleX.ori == 'horizontal' ? getHPos : getVPos;
        const valToPosY = scaleX.ori == 'horizontal' ? getVPos : getHPos;

        addClass( root, scaleX.ori == 'horizontal' ? ORI_HZ : ORI_VT );

        // per scale, the range requested for the next commit (NaN limits = auto-range); undefined when nothing is pending
        const pendScales: Record<string, Extent | undefined> = {};
        // request objects, one per scale, reused by setScale
        const scaleReqs: Record<string, Extent>              = {};

        // ranges given in the options apply on the first commit
        for( const k in scales ){
            const sc = scales[k];

            if( sc.min === undefined && sc.max === undefined ) continue;

            const req = pendScales[k] = scaleReqs[k] = new Extent();
            req.min   = sc.min ?? NaN;
            req.max   = sc.max ?? NaN;
            sc.min    = sc.max = undefined;
        }

        // time axis helpers for this chart's timestamp unit, date factory and formatter
        const time = FEAT_TIME && ( opts.tzDate || opts.fmtDate ? timeFormats( ms, opts.tzDate, opts.fmtDate ) : sharedTimeFormats( ms ) );

        const activeIdxs: ( number | undefined )[] = [];

        const lo = assign( {}, legendOpts, opts.legend );
        const co = assign( {}, cursorOpts, opts.cursor );

        const legend: uPlot.Legend.Resolved = self.legend = {
            ...lo,
            idxs   : activeIdxs,
            markers: {
                ...lo.markers,
                width : fnOrSelf( lo.markers.width ),
                dash  : fnOrSelf( lo.markers.dash ),
                stroke: fnOrSelf( lo.markers.stroke ),
                fill  : fnOrSelf( lo.markers.fill ),
            },
        };

        const cursor: uPlot.Cursor.Resolved = self.cursor = {
            ...co,
            idxs   : activeIdxs,
            dataIdx: co.dataIdx ?? hoverIdx,
            points : {
                ...co.points,
                show  : fnOrSelf( co.points.show ),
                size  : fnOrSelf( co.points.size ),
                width : fnOrSelf( co.points.width ),
                stroke: fnOrSelf( co.points.stroke ),
                fill  : fnOrSelf( co.points.fill ),
            },
            // undefined values are alignment artifacts
            hover  : { ...co.hover, prox: fnOrSelf( co.hover.prox ), skip: new Set( co.hover.skip ).add( undefined ) },
        };

        const showLegend = FEAT_LEGEND && legend.show;
        const showCursor = cursor.show;
        const markers    = legend.markers;

        // the legend table (in the DOM only when shown) and per series its row (none for x in table / static /
        // scatter legends) and value cells
        const legendTable                                           = placeTag( "table", LEGEND );
        const legendBody                                            = placeTag( "tbody", undefined, legendTable );
        const legendRows: ( HTMLElement | undefined )[]             = [];
        const legendCells: { node: Text, shown: string }[][]        = [];   // `shown`: its text, read without the DOM
        // legend.columns make a table legend whose rows series.values() fill; else one value column
        const columns                                               = FEAT_LEGEND && legend.live ? legend.columns : undefined;
        const multiValLegend                                        = columns !== undefined;
        const valueCols                                             = columns?.length ?? +( FEAT_LEGEND && legend.live );

        if( showLegend ){
            root.appendChild( legendTable );
            legend.mount( self, legendTable );

            if( multiValLegend ){
                const head = placeTag( "tr", undefined, placeTag( "thead", undefined, legendTable, legendBody ) );
                placeTag( "th", undefined, head );

                for( const name of columns! ) placeTag( "th", LEGEND_LABEL, head ).textContent = name;
            }else{
                addClass( legendTable, LEGEND_INLINE );
                legend.live && addClass( legendTable, LEGEND_LIVE );
            }
        }

        // inserts series id's legend row, value cells and value slot (the x series has no row in table / static / scatter legends)
        function insertLegendRow( s: uPlot.Series.Resolved, id: number ){
            const cells: { node: Text, shown: string }[] = [];

            legendCells.splice( id, 0, cells );
            legend.values.splice( id, 0, new Array<uPlot.Legend.Cell>( columns?.length ?? 1 ).fill( undefined ) );

            if( id == 0 && ( multiValLegend || !legend.live || scatter ) ){
                legendRows.splice( id, 0, undefined );
                return;
            }

            const row = placeTag( "tr", LEGEND_SERIES, legendBody, legendBody.childNodes[id] );

            legendRows.splice( id, 0, row );

            addClass( row, s.class );

            if( !s.show ) addClass( row, OFF );

            const label = placeTag( "th", undefined, row );

            if( markers.show ){
                const indic = placeDiv( LEGEND_MARKER, label );

                if( 0 < id ){
                    const width = markers.width( self, id );

                    if( width ) indic.style.border = `${ width }px ${ markers.dash( self, id ) } ${ markers.stroke( self, id ) }`;

                    indic.style.background = markers.fill( self, id );
                }
            }

            const text = placeDiv( LEGEND_LABEL, label );

            if( isElement( s.label ) )
                text.appendChild( s.label );
            else
                text.textContent = s.label;

            if( 0 < id && !markers.show ) text.style.color = 0 < s.width ? markers.stroke( self, id ) : markers.fill( self, id );

            for( let j = 0; j < valueCols; j++ ) cells.push( { node: placeTag( "td", LEGEND_VALUE, row ).appendChild( row.ownerDocument.createTextNode( LEGEND_DISP ) ), shown: LEGEND_DISP } );
        }

        // layout: the chart and its plot rect in css px, the plot rect last committed, and in canvas px (= self.bbox)
        let fullWidCss  = 0;
        let fullHgtCss  = 0;
        let plotWidCss  = 0;
        let plotHgtCss  = 0;
        let plotLftCss  = 0;
        let plotTopCss  = 0;
        let _plotLftCss = 0;
        let _plotTopCss = 0;
        let _plotWidCss = 0;
        let _plotHgtCss = 0;
        let plotLft     = 0;
        let plotTop     = 0;
        let plotWid     = 0;
        let plotHgt     = 0;

        self.bbox = { left: 0, top: 0, width: 0, height: 0 };

        // what the next commit has to redo
        let shouldSetScales    = false;
        let shouldSetSize      = false;
        let shouldConvergeSize = false;
        let shouldSetCursor    = false;
        let shouldSetLegend    = false;

        function _setSize( width: number, height: number, force?: boolean ){
            if( force || width != self.width || height != self.height ) calcSize( width, height );

            resetYSeries( false );

            shouldConvergeSize = true;
            shouldSetSize      = true;

            commit();
        }

        // the chart's size in css px (axes included; title & legend excluded): plot rect, axis positions, bbox
        function calcSize( width: number, height: number ){
            self.width  = fullWidCss = plotWidCss = width;
            self.height = fullHgtCss = plotHgtCss = height;
            plotLftCss  = plotTopCss = 0;

            calcPlotRect();
            calcAxesRects();

            const bb = self.bbox;

            boundsClips.clear();

            plotLft = bb.left = incrRound( plotLftCss * pxRatio, 0.5 );
            plotTop = bb.top = incrRound( plotTopCss * pxRatio, 0.5 );
            plotWid = bb.width = incrRound( plotWidCss * pxRatio, 0.5 );
            plotHgt = bb.height = incrRound( plotHgtCss * pxRatio, 0.5 );
        }

        // tick labels need the space their own size takes away: re-layout until axes and padding settle (≤ 3 rounds)
        const CYCLE_LIMIT = 3;

        function convergeSize(){
            for( let cycleNum = 1; ; cycleNum++ ){
                const axesDone    = axesCalc( cycleNum );
                const paddingDone = paddingCalc( cycleNum );

                if( cycleNum == CYCLE_LIMIT || axesDone && paddingDone ) break;

                calcSize( self.width, self.height );
                shouldSetSize = true;
            }
        }

        function setSize( { width, height }: { width: number, height: number } ){ _setSize( width, height ); }

        self.setSize = setSize;

        // the plot rect: the full size minus the shown axes (with labels) and padding
        function calcPlotRect(){
            sidesWithAxes[0] = sidesWithAxes[1] = sidesWithAxes[2] = sidesWithAxes[3] = false;

            for( let i = 0; i < axes.length; i++ ){
                const axis = axes[i];

                if( !axis.show || !axis._show ) continue;

                const side     = axis._side;
                const fullSize = axis._size + ( axis.label !== undefined ? axis.labelSize : 0 );

                if( fullSize <= 0 ) continue;

                sidesWithAxes[side] = true;

                if( side & 1 ){
                    plotWidCss -= fullSize;
                    if( side == SIDE_LEFT ) plotLftCss += fullSize;
                }else{
                    plotHgtCss -= fullSize;
                    if( side == SIDE_TOP ) plotTopCss += fullSize;
                }
            }

            plotWidCss -= _padding[1] + _padding[3];
            plotLftCss += _padding[3];
            plotHgtCss -= _padding[2] + _padding[0];
            plotTopCss += _padding[0];
        }

        // running outer edge per side (top, right, bottom, left) while stacking axes outward from the plot
        const sideEdge = [ 0, 0, 0, 0 ];

        // takes size css px off the side's edge; returns the stacked item's inner-edge offset
        function stackOnSide( side: number, size: number ){
            const at = sideEdge[side];

            sideEdge[side] += side + 1 & 2 ? size : -size;

            return at;
        }

        function calcAxesRects(){
            sideEdge[0] = plotTopCss;
            sideEdge[1] = plotLftCss + plotWidCss;
            sideEdge[2] = plotTopCss + plotHgtCss;
            sideEdge[3] = plotLftCss;

            for( let i = 0; i < axes.length; i++ ){
                const axis = axes[i];

                if( !axis.show || !axis._show ) continue;

                axis._pos = stackOnSide( axis._side, axis._size );

                if( axis.label !== undefined ) axis._lpos = stackOnSide( axis._side, axis.labelSize );
            }
        }

        // css px from logical index i's x to the cursor (positive: the point is left of / before the cursor)
        function xGap( i: number ){
            return cursor.left - valToPosX( data[0][head + i & mask], scaleX, scaleX.ori == 'horizontal' ? plotWidCss : plotHgtCss, 0 );
        }

        // the default cursor.dataIdx: the series' point at the cursor's x index; where it has no value, the nearest one
        // on the side(s) hover.bias allows (by px within hover.prox if set, else by index)
        function hoverIdx( self: uPlot, seriesIdx: number, cursorIdx: number | undefined, valAtPosX: number | undefined ){
            const xy = series[seriesIdx].xy;

            if( FEAT_PATHS_SCATTER && xy !== undefined ) return hoverXY( seriesIdx, xy );

            if( seriesIdx == 0 || cursorIdx === undefined || valAtPosX === undefined ) return cursorIdx;

            const { skip, prox, bias } = cursor.hover;

            const maxGap  = prox( self, seriesIdx, cursorIdx, valAtPosX ) ?? inf;
            const limited = 0 <= maxGap && maxGap < inf;
            const ys      = data[seriesIdx];
            const gap     = series[seriesIdx].gapValue;

            if( !skip.has( asData( ys[head + cursorIdx & mask], gap ) ) ) return limited && maxGap < abs( xGap( cursorIdx ) ) ? undefined : cursorIdx;

            let lft = -1;
            let rgt = -1;

            if( bias == 0 || bias == -1 ) for( let j = cursorIdx - 1; i0 <= j && lft < 0; j-- ) if( !skip.has( asData( ys[head + j & mask], gap ) ) ) lft = j;
            if( bias == 0 || bias == 1 ) for( let j = cursorIdx + 1; j <= i1 && rgt < 0; j++ ) if( !skip.has( asData( ys[head + j & mask], gap ) ) ) rgt = j;

            if( lft < 0 && rgt < 0 ) return undefined;

            if( limited ){
                const dl = lft < 0 ? inf : xGap( lft );
                const dr = rgt < 0 ? inf : -xGap( rgt );

                return dl <= dr ? ( dl <= maxGap ? lft : undefined ) : dr <= maxGap ? rgt : undefined;
            }

            return rgt < 0 ? lft : lft < 0 ? rgt : cursorIdx - lft <= rgt - cursorIdx ? lft : rgt;
        }

        // the xy series' point under the cursor: the smallest marker it is inside of, else the one whose edge is nearest,
        // within hover.prox css px
        function hoverXY( si: number, xy: uPlot.XY ): number | undefined{
            const { x, y, size } = xy;
            const s              = series[si];
            const scaleY         = scales[s.scale];
            const hz             = scaleX.ori == 'horizontal';
            const xDim           = hz ? plotWidCss : plotHgtCss;
            const yDim           = hz ? plotHgtCss : plotWidCss;
            const alongX         = hz ? cursor.left : cursor.top;
            const alongY         = hz ? cursor.top : cursor.left;
            const prox           = cursor.hover.prox( self, si, 0, 0 ) ?? HOVER_XY_PROX;

            let best    = prox;
            let bestRad = inf;
            let found: number | undefined = undefined;

            for( let i = 0; i < x.length; i++ ){
                const rad = ( size === undefined ? s.points.size : size[i] ) / 2;
                const dx  = valToPosX( x[i], scaleX, xDim, 0 ) - alongX;
                const dy  = valToPosY( y[i], scaleY, yDim, 0 ) - alongY;
                const gap = sqrt( dx * dx + dy * dy ) - rad;

                if( gap <= 0 ){
                    if( rad < bestRad ){
                        bestRad = rad;
                        found   = i;
                    }
                }else if( bestRad == inf && gap <= best ){
                    best  = gap;
                    found = i;
                }
            }

            return found;
        }

        // a data value as callbacks and formatters see it: a series' gap value reads as null
        function asData( v: number | null | undefined, gap: number ){ return v === gap ? null : v; }

        const setCursorEvent = ( e: MouseEvent | undefined ) => cursor.event = e;

        const points      = cursor.points;
        const focus       = cursor.focus;
        const cursorFocus = 0 <= focus.prox;
        const cursorOnePt = cursorFocus && points.one;

        // hover point elements per series, and their css px positions
        const cursorPts: ( HTMLElement | undefined )[] = [];
        const cursorPtsLft: number[]                   = [];
        const cursorPtsTop: number[]                   = [];

        function initCursorPt( s: uPlot.Series.Resolved, si: number ){
            const pt = points.show( self, si );

            if( !isElement( pt ) ) return;

            addClass( pt, CURSOR_PT );
            addClass( pt, s.class );
            elPoint( pt, -10, -10, plotWidCss, plotHgtCss );
            over.insertBefore( pt, cursorPts[si] ?? null );

            return pt;
        }

        // builds series i from its options (defaults merged) and inserts it, with its legend row and hover point
        function initSeries( so: uPlot.Series & SeriesDefaults, i: number ){
            const xy       = i == 0 ? undefined : so.xy;

            if( i > 0 && ( xy !== undefined ) != scatter )
                fail( "uPlot: either every series of a chart has its own xy columns or none does." );

            const isTime   = FEAT_TIME && !scatter && scales[so.scale].time;
            const sv       = so.value;
            const width    = so.width ?? 1;
            const sPxAlign = +( so.pxAlign ?? xPxAlign );
            const stroke   = fnOrSelf( so.stroke || undefined );
            const dia      = ptDia( max( 1, width ) );
            const po       = assign( { size: dia, width: max( 1, dia * .2 ), stroke, space: dia * 2, paths: pointsPath }, so.points );
            // x has no gaps
            const isX      = i == 0;

            const s: uPlot.Series.Resolved = {
                ...so,
                xy,
                _xRange: new Extent(),
                value  : typeof sv == 'function' ? sv :
                         !isTime ? numSeriesVal :
                         isStr( sv ) ? timeSeriesVal( time.tzDate, time.fmtDate( sv ) ) :
                         time.seriesVal,
                label  : so.label || ( isTime ? timeSeriesLabel : numSeriesLabel ),
                width,
                paths  : so.paths || ( xy === undefined ? linearPath : scatterPath ) || retUndef,
                fillTo : fnOrSelf( so.fillTo || seriesFillTo ),
                pxAlign: sPxAlign,
                pxRound: pxRoundGen( sPxAlign ),
                stroke,
                fill   : fnOrSelf( so.fill || undefined ),
                gaps   : fnOrSelf( so.gaps ),
                gapValue: isX ? NaN : so.gapValue ?? NaN,
                maxGap : isX ? inf : so.maxGap ?? inf,

                min    : NaN,
                max    : NaN,
                points : {
                    ...po,
                    // an xy series is its markers already
                    show   : fnOrSelf( xy === undefined && po.show ),
                    filter : fnOrSelf( po.filter ),
                    fill   : fnOrSelf( po.fill ),
                    stroke : fnOrSelf( po.stroke ),
                    paths  : fnOrSelf( po.paths ),
                    pxAlign: sPxAlign,
                    _stroke: undefined,
                    _fill  : undefined,
                    _paths : undefined,
                },
                _stroke: undefined,
                _fill  : undefined,
                _paths : undefined,
                _focus : undefined,
                _paintAt: -1,
                _paintX : -1,
            };

            series.splice( i, 0, s );
            paintEpoch++;

            if( showLegend ) insertLegendRow( s, i );

            if( showCursor ){
                // one hover point per series, or a single shared one (kept in slot 0)
                const pt = ( cursorOnePt ? i == 0 : 0 < i ) ? initCursorPt( s, i ) : undefined;

                activeIdxs.splice( i, 0, undefined );
                cursorPts.splice( i, 0, pt );
                cursorPtsLft.splice( i, 0, 0 );
                cursorPtsTop.splice( i, 0, 0 );
            }

            fire( "addSeries", i );
        }

        function addSeries( opts: uPlot.Series, si = series.length ){
            const so = withDefault( opts, si, xSeriesOpts, ySeriesOpts );

            initScale( so.scale );

            setFocus( undefined );
            initSeries( so, si );
        }

        self.addSeries = addSeries;

        function delSeries( i: number ){
            setFocus( undefined );
            series.splice( i, 1 );
            paintEpoch++;

            if( showLegend ){
                legend.values.splice( i, 1 );

                legendCells.splice( i, 1 );
                legendRows.splice( i, 1 )[0]?.remove();
            }

            if( showCursor ){
                activeIdxs.splice( i, 1 );
                cursorPts.splice( i, 1 )[0]?.remove();
                cursorPtsLft.splice( i, 1 );
                cursorPtsTop.splice( i, 1 );
            }

            fire( "delSeries", i );
        }

        self.delSeries = delSeries;

        const sidesWithAxes: [ boolean, boolean, boolean, boolean ] = [ false, false, false, false ];

        // builds axis i from its options (defaults merged; the rest per its scale's kind) and appends it
        function initAxis( ao: uPlot.Axis & AxisDefaults, i: number ){
            const side   = SIDE_IDX[ao.side];
            // all series may use non-default scales
            const scale  = scales[ao.scale] !== undefined ? ao.scale : side & 1 ? series[1].scale : xScaleKey;
            const sc     = scales[scale];
            const isTime = FEAT_TIME && sc.time;

            // user increments need known decimals for findIncr's float64 check
            if( Array.isArray( ao.incrs ) )
                for( const incr of ao.incrs ) if( !fixedDec.has( incr ) ) fixedDec.set( incr, guessDec( incr ) );

            const axis: uPlot.Axis.Resolved = {
                ...ao,
                scale,
                size      : fnOrSelf( ao.size ),
                space     : fnOrSelf( ao.space ),
                rotate    : fnOrSelf( ao.rotate ),
                incrs     : fnOrSelf( ao.incrs || ( sc.distr == 'ordinal' ? wholeIncrs : isTime ? time.incrs : numIncrs ) ),
                splits    : fnOrSelf( ao.splits || (
                                isTime && sc.distr == 'linear' ? time.splits :
                                sc.distr == 'log' ? logAxisSplits :
                                sc.distr == 'asinh' ? asinhAxisSplits :
                                numAxisSplits
                            ) ),
                values    : axisValues( ao.values, isTime ),
                filter    : fnOrSelf( ao.filter || (
                                ( sc.distr == 'log' || sc.distr == 'asinh' ) && sc.log == 10 ? log10AxisValsFilt :
                                sc.distr == 'log' && sc.log == 2 ? log2AxisValsFilt :
                                retArg1
                            ) ),
                stroke    : fnOrSelf( ao.stroke ),
                grid      : { ...ao.grid, stroke: fnOrSelf( ao.grid.stroke ) },
                ticks     : { ...ao.ticks, stroke: fnOrSelf( ao.ticks.stroke ) },
                border    : { ...ao.border, stroke: fnOrSelf( ao.border.stroke ) },
                _show     : ao.show,
                _side     : side,
                _font     : scaleFont( ao.font, pxRatio ),
                _labelFont: scaleFont( ao.labelFont, pxRatio ),
                _size     : 0,
                _pos      : 0,
                _lpos     : 0,
                _space    : 0,
                _rotate   : 0,
                _found    : [ 0, 0 ],
                _incr     : 0,
                _incrs    : [],
                _tickVals : [],
                _canOffs  : [],
                _splits   : [],
                _splitBuf : [],
                _wideBuf  : [],
                _filtered : [],
                _values   : [],
                _fmtBuf   : [],
                _split    : [],
                _lines    : [],
                _wideFmt  : [],
                _wideSplit: [],
                _wideLines: [],
            };

            // size callbacks may read the axis from u.axes
            axes.push( axis );
            axis._size = axis.show ? axis.size( self, undefined, i, 0 ) : 0;

            if( !( 0 < axis._size ) ) return;

            sidesWithAxes[side] = true;
            axis._el            = placeDiv( AXIS, wrap );
        }

        // an axis' label formatter from its values option: a formatter, a label per tick, a time label config or template;
        // the built-in ones keep their labels while the ticks repeat (a user formatter may depend on anything)
        function axisValues( av: uPlot.Axis.Values | undefined, isTime: boolean ): uPlot.Axis.DynamicValues{
            return typeof av == 'function' ? av :
                   av === undefined ? memoVals( isTime ? time.vals : numAxisVals ) :
                   isStr( av ) ? memoVals( timeAxisVal( time.tzDate, av ) ) :
                   isStampCfg( av ) ? memoVals( timeAxisVals( time.tzDate, compileStamps( av, time.fmtDate ) ) ) :
                   () => av;
        }

        // padding per side (top, right, bottom, left) as functions - numbers are fixed, undefined means auto - and its css
        // px (first computed once the axes exist)
        const padding            = self.padding = ( opts.padding ?? [ undefined, undefined, undefined, undefined ] ).map( p => p === undefined ? autoPadSide : fnOrSelf( p ) );
        const _padding: number[] = self._padding = [ 0, 0, 0, 0 ];

        // the visible logical index window (i1 < i0: none); xy series span all their points
        let i0 = 0;
        let i1 = -1;
        const idxs = seriesOpts[0].idxs;
        // x column in scale space (synthetic logical indices for ordinal x) and as supplied by the user
        let data0: ArrayLike<number> = EMPTY_ARR;
        let rawX: ArrayLike<number>  = EMPTY_ARR;
        let ordX: Int32Array | undefined   = undefined;
        // series i's x / y column: the shared x and its own y, or its xy columns
        function xData( i: number ): ArrayLike<number | null | undefined>{ return series[i].xy?.x ?? data0; }
        function yData( i: number ): ArrayLike<number | null | undefined>{ return series[i].xy?.y ?? data[i]; }

        let viaAutoScaleX            = false; // x is being fit to all data in this commit (passed to scale.auto)

        // How the x view reacts to new data (setData), mirrored to u.follow:
        //   auto - fit the whole buffer, or the newest scale.span (initial state, after setData(data) and dblclick)
        //   tail - keep the visible span, pin the right edge to the newest point
        //   none - leave the view alone (user panned into history)
        // Gestures and public setScale('x') pick by where the view ends up.
        let follow: uPlot.FollowMode = 'auto';

        function setFollow( mode: uPlot.FollowMode ){ self.follow = follow = mode; }

        /** a gesture holds non-x scales where it left them until x next moves without the user (setScale('x'), tail, fit-all) */
        let held = false;

        /** the view counts as "at the live tail" if it ends within this fraction of its span of the newest point */
        const TAIL_DEADZONE_PCT = 0.05;

        function followFor( min: number | undefined, max: number | undefined ): uPlot.FollowMode{
            const span = scaleX.span;

            // a gesture on a chart with no range yet (or a window over no data) leaves no view to keep
            if( min === undefined && max === undefined || dataLen == 0 && span !== undefined ) return 'auto';
            if( dataLen == 0 || max === undefined ) return 'tail';

            const newest = data0[head + dataLen - 1 & mask];
            // a gliding window's live edge runs behind the newest point
            const lag    = glide !== undefined && glide.on ? glide.lag : 0;

            if( min === undefined || !( max >= newest - lag - ( max - min ) * TAIL_DEADZONE_PCT ) ) return 'none';
            if( span === undefined ) return 'tail';

            // on the live edge at the window's own width (shorter while the data doesn't fill it): the window again
            const filled = newest - data0[head & mask];
            const width  = 0 < filled && filled < span ? filled : span;
            const short  = width - ( max - min );
            const slack  = width < span ? 2 * lag : 0;

            return -width * 1e-6 <= short && short <= slack + width * 1e-6 ? 'auto' : 'tail';
        }

        // ordinal x scales range over logical indices: logical index i (at its physical slot) holds i
        function syncOrdX(){
            if( xScaleDistr != 'ordinal' || scatter ) return;

            if( ordX === undefined || ordX.length != rawX.length ) ordX = new Int32Array( rawX.length );

            for( let i = 0; i < dataLen; i++ ) ordX[head + i & mask] = i;

            data[0] = data0 = ordX;
        }

        // setData takes the arrays and ring pointers at once; the consequences (ordinal x, series
        // caches, the setData hook, re-ranging x per the follow mode) are applied once, at the start of the next commit.
        let dataPending = false;
        // an explicit setScale('x') since the last commit: it wins over following the data
        let userSetX    = false;

        /**
         * Replaces the chart's data.
         *   - static: `setData(data)` renders the arrays as they are;
         *   - ring buffer: `setData(columns, { ring })` renders `ring.count` rows starting at physical slot `ring.head`;
         *     the columns are the ring's own.
         * `fit` (default true) fits x to all the data (or the newest scale.span) and keeps following it; `fit: false` lets x react per the
         * current follow mode (fit-all / live tail / untouched in history).
         * A scatter chart reads its series' xy columns again (the data argument holds nothing).
         */
        function setData( _data: uPlot.AlignedData | undefined, opts?: uPlot.SetDataOpts ){
            const src = scatter ? undefined : opts?.ring;

            rawData   = scatter || _data === undefined || _data.length == 0 ? [ [] ] : _data;
            rawX      = data0 = rawData[0];
            const cap = rawX.length;

            if( src !== undefined && cap !== src.capacity ) fail( "uPlot.setData: the columns are not those of `ring`." );

            mask = src === undefined ? 0xFFFFFFFF : cap - 1;

            if( FEAT_PATHS_SCATTER && scatter )
                countXY();
            else
                setRing( src?.head ?? 0, src?.count ?? cap );

            data       = xScaleDistr == 'ordinal' ? rawData.slice() as uPlot.AlignedData : rawData;
            self.data  = rawData;
            self._data = data;

            // a ring that only advanced has its block indexes patched for the new rows
            if( !( src !== undefined && ringAdvanced( src ) ) ) dataWritten();

            seeRing( src );

            if( opts?.fit !== false ) setFollow( 'auto' );

            dataChanged();
        }

        self.setData = setData;

        // a scatter chart's dataLen: all its series' points
        function countXY(){
            let len = 0;

            for( let i = 1; i < series.length; i++ ) len += series[i].xy?.x.length ?? 0;

            setRing( 0, len );
        }

        function dataChanged(){
            dataPending = true;
            queue();
        }

        // the ring at the last applyData, and whether rows it showed may have changed since
        let seenHead  = 0;
        let seenCount = 0;
        let rewritten = true;

        // In history: whether only rows outside the view came or went since the last commit. The window's rows and a
        // value on each side of it (where its lines lead) are then what was drawn.
        function viewUntouched(): boolean{
            if( rewritten || scatter || follow != 'none' || userSetX || xScaleDistr == 'ordinal' || pendScales[xScaleKey] !== undefined || i1 < i0 ) return false;

            const gone = head - seenHead & mask;
            const lft  = i0 - 1 - gone;
            const rgt  = i1 + 1 - gone;

            if( gone != 0 && lft < 0 || i1 >= seenCount - 1 ) return false;

            for( let i = 1; i < series.length; i++ ){
                const s = series[i];

                if( !s.show ) continue;

                const ys = data[i];

                if( 0 <= lft && !hasValue( ys[head + lft & mask], s.gapValue ) || !hasValue( ys[head + rgt & mask], s.gapValue ) ) return false;
            }

            i0 -= gone;
            i1 -= gone;

            for( let i = 0; i < series.length; i++ ){
                series[i].idxs[0] = i0;
                series[i].idxs[1] = i1;
            }

            return true;
        }

        // the deferred part of data mutations, run at the start of a commit
        function applyData(){
            dataPending = false;
            paintEpoch++;

            const untouched = viewUntouched();

            seenHead  = head;
            seenCount = dataLen;
            rewritten = false;

            if( !untouched ){
                paintWanted = true;
                syncOrdX();
                resetYSeries( true );
            }

            // ordinal tick values come from data, so they must regenerate even if the index range didn't change
            if( xScaleDistr == 'ordinal' ) shouldConvergeSize = true;

            fire( "setData" );

            const now = glide === undefined ? 0 : performance.now();

            if( glide !== undefined ) sampleGlide( glide, now );

            // a pending x range set internally (gesture, redraw) is the current view
            const pend = pendScales[xScaleKey];
            const xMin = pend ? bound( pend.min ) : scaleX.min;
            const xMax = pend ? bound( pend.max ) : scaleX.max;

            if( userSetX || untouched ){
                // the app placed x itself, or the view stays as it is
            }else if( glide !== undefined && glideData( glide, xMin, xMax, now ) ){
                held = false;
            }else if( !scatter && follow == 'tail' && dataLen > 0 && xMin !== undefined && xMax !== undefined && xMin < xMax ){
                const newest = data0[head + dataLen - 1 & mask];
                held         = false;
                setScale( xScaleKey, newest - ( xMax - xMin ), newest );
            }else if( follow == 'auto' && scaleX.auto( self, viaAutoScaleX ) ){
                held = false;
                autoScaleX();
            }else if( pend === undefined )
                setScale( xScaleKey, scaleX.min, scaleX.max );

            shouldSetCursor ||= 0 <= cursor.left;
            shouldSetLegend = true;
        }

        // only a ring streams: plain arrays replace the data
        function sampleGlide( g: Glide, now: number ){
            if( mask != 0xFFFFFFFF && 0 < dataLen )
                g.sample( data0[head + dataLen - 1 & mask], now, scaleX.span ?? 0 );
            else
                g.reset();
        }

        // whether following x glides now
        function glides( g: Glide ){
            return g.on && scaleX.span !== undefined && ( follow == 'tail' || follow == 'auto' && scaleX.auto( self, true ) );
        }

        // the left limit of the gliding window that ends at `edge`; `width`: the user's span, kept by 'tail'
        function glideMin( g: Glide, edge: number, width: number ){
            if( follow == 'tail' ) return edge - width;

            const span   = scaleX.span ?? 0;
            const oldest = data0[head & mask];
            const filled = g.newest - oldest - g.lag;

            // a full ring (capacity - 1 rows) shorter than the span keeps its width: its left edge would jump with every eviction
            return mask <= dataLen && filled < span ? edge - filled : max( oldest, edge - span );
        }

        // places the gliding window after new data; false when x doesn't glide
        function glideData( g: Glide, xMin: number | undefined, xMax: number | undefined, now: number ): boolean{
            if( !glides( g ) || xMin === undefined || xMax === undefined ) return false;

            // from where the view is (the previous newest point when gliding starts), at most `lag` behind
            if( xMax !== g.shown ) g.start( min( g.newest, max( xMax, g.newest - g.lag ) ), now );

            const edge = g.advance( now );
            const lo   = glideMin( g, edge, xMax - xMin );

            if( !( lo < edge ) ) return false;

            viaAutoScaleX ||= follow == 'auto';
            setScale( xScaleKey, lo, edge );
            g.shown = edge;
            glidAt  = now;

            if( inView || !root.isConnected ) startGlide( glideFrame );

            return true;
        }

        // the window glideFrame applies, and when the glide last moved x
        let glideLo = 0;
        let glidAt  = 0;

        function applyGlide(){
            viaAutoScaleX = follow == 'auto';
            setScale( xScaleKey, glideLo, glide?.shown );
        }

        // one animation frame of the glide: redraws once the edge is a visible step (a quarter css px) further, no more
        // often than `scales.x.smooth` times a second
        function glideFrame( now: number ): boolean{
            const g = glide;

            if( g === undefined || destroyed || !inView && root.isConnected ) return false;

            const stale = g.stale( now );

            // during a drag x is the user's
            if( follow == 'none' ) return !stale;

            const xMin = scaleX.min;
            const xMax = scaleX.max;

            if( !glides( g ) || xMin === undefined || xMax === undefined ) return false;

            // a gesture moved x: glide on from there
            if( xMax !== g.shown ){
                g.start( xMax, now );
                g.shown = xMax;
            }

            const edge = stale ? max( xMax, g.newest ) : g.advance( now );
            const done = stale || g.newest <= edge;
            const lo   = glideMin( g, edge, xMax - xMin );
            const dim  = scaleX.ori == 'horizontal' ? plotWidCss : plotHgtCss;
            const gap  = 1000 / ( typeof scaleX.smooth == 'number' ? scaleX.smooth : GLIDE_FPS );
            // 4 ms: frames come a little early or late
            const due  = now - glidAt >= gap - 4 && !g.expects( now, gap / 2 );

            if( xMax < edge && lo < edge && ( done || due && ( edge - lo ) * 0.25 <= ( edge - xMax ) * dim ) ){
                glidAt  = now;
                glideLo = lo;
                g.shown = edge;

                if( !FEAT_LIVE || !slide( lo, edge ) ) batch( applyGlide );
            }

            // the next sample starts from where the view is
            if( done ) g.shown = NaN;

            return !done;
        }

        // leaves x where it is until the next sample
        function stopGliding(){
            if( glide === undefined ) return;

            stopGlide( glideFrame );
            glide.shown = NaN;
        }


        // the client may have rewritten any slot: drop the block min/max indexes of every column
        function dataWritten(){
            rewritten = true;

            for( let i = 0; i < rawData.length; i++ ){
                const arr = rawData[i];

                if( arr === undefined ) continue;

                mmInvalidate( arr );
                columnsForget( arr );
            }
        }

        // brings the block indexes up to the rows that are new in `r` since the last look; false when anything else may
        // differ (another ring or column, rewritten rows) or patching would cost more than rebuilding
        function ringAdvanced( r: Ring ): boolean{
            if( r !== seenRing || r.revision !== seenRevision || rawData.length !== seenColumns.length ) return false;

            for( let c = 0; c < rawData.length; c++ )
                if( rawData[c] !== seenColumns[c] ) return false;

            const appended  = r.appended - seenAppended;
            const prepended = r.prepended - seenPrepended;

            if( appended + prepended > max( 64, dataLen >> 4 ) ) return false;

            rowsWritten( max( 0, dataLen - appended ), dataLen );
            rowsWritten( 0, min( prepended, dataLen ) );

            return true;
        }

        // logical rows [from, to) of the ring are new: patches the block indexes, in two runs where the rows wrap
        function rowsWritten( from: number, to: number ){
            if( to <= from ) return;

            const p0 = head + from & mask;
            const p1 = head + to - 1 & mask;

            for( let c = 0; c < rawData.length; c++ )
                if( p0 <= p1 )
                    mmSlotsChanged( rawData[c], p0, p1 );
                else{
                    mmSlotsChanged( rawData[c], p0, mask );
                    mmSlotsChanged( rawData[c], 0, p1 );
                }
        }

        function seeRing( r: Ring | undefined ){
            seenRing = r;

            if( r === undefined ) return;

            seenRevision       = r.revision;
            seenAppended       = r.appended;
            seenPrepended      = r.prepended;
            seenColumns.length = rawData.length;

            for( let c = 0; c < rawData.length; c++ ){
                if( seenColumns[c] === rawData[c] ) continue;

                seenColumns[c] = rawData[c];
                mmStreamed( rawData[c] );
            }
        }


        // fits X to the whole buffer, or to its newest scale.span
        function autoScaleX(){
            viaAutoScaleX = true;

            let _min: number | undefined;
            let _max: number | undefined;

            // a scatter chart's x ranges from its series' columns (no limits)
            if( !scatter )
                if( 0 < dataLen ){
                    i0 = idxs[0] = 0;
                    i1 = idxs[1] = dataLen - 1;

                    _min = data0[head & mask];
                    _max = data0[head + i1 & mask];

                    const span = scaleX.span;

                    if( span !== undefined && ( _min < _max - span || _min == _max ) ) _min = _max - span;

                    if( _min == _max )
                        if( xScaleDistr == 'log' )
                            [ _min, _max ] = rangeLog( _min, _min, scaleX.log, false );
                        else if( xScaleDistr == 'asinh' )
                            [ _min, _max ] = rangeAsinh( _min, _min, scaleX.log, false );
                        else if( scaleX.time )
                            _max = _min + round( 86400 / ms );
                        else
                            [ _min, _max ] = rangeNum( _min, _max, rangePad, true );
                }else{
                    // an empty window
                    i0 = idxs[0] = 0;
                    i1 = idxs[1] = -1;
                }

            setScale( xScaleKey, _min, _max );
        }

        // the canvas state last applied, so setCtxStyle / setFontStyle only touch what changes; undefined forces a write
        let ctxStroke: CanvasRenderingContext2D['strokeStyle'] | undefined = undefined;
        let ctxFill: CanvasRenderingContext2D['fillStyle'] | undefined     = undefined;
        let ctxWidth: CanvasRenderingContext2D['lineWidth'] | undefined    = undefined;
        let ctxDash: number[] | undefined                                  = undefined;
        let ctxJoin: CanvasRenderingContext2D['lineJoin'] | undefined      = undefined;
        let ctxCap: CanvasRenderingContext2D['lineCap'] | undefined        = undefined;
        let ctxFont: string | undefined                                    = undefined;
        let ctxAlign: CanvasTextAlign | undefined                          = undefined;
        let ctxBaseline: CanvasTextBaseline | undefined                    = undefined;
        let ctxAlpha: number                                          = 1;

        // the context lost its state (a resized or restored canvas)
        function resetCtxState(){
            ctxStroke = ctxFill = ctxWidth = ctxJoin = ctxCap = ctxFont = ctxAlign = ctxBaseline = ctxDash = undefined;
            ctxAlpha  = 1;
        }

        // a restored canvas is blank, and so may be the pictures cached paths hold: rebuild and repaint. (contextlost
        // is left alone: cancelling it would forgo the restore.)
        function restoreCanvas(){
            resetCtxState();
            resetYSeries( false );
            commit();
        }

        function setCtxStyle( stroke: StrokeStyle, width: number | undefined, dash: number[] | undefined, cap: CanvasLineCap | undefined, fill: FillStyle, join?: CanvasLineJoin ){
            const _stroke: CanvasRenderingContext2D['strokeStyle'] = stroke ?? transparent;
            const _dash: number[]                                  = dash ?? EMPTY_ARR;
            const _cap: CanvasRenderingContext2D['lineCap']        = cap ?? "butt";
            const _fill: CanvasRenderingContext2D['fillStyle']     = fill ?? transparent;
            const _join: CanvasRenderingContext2D['lineJoin']      = join ?? "round";
            const _width                                           = width ?? 1;

            if( _stroke != ctxStroke ) ctx.strokeStyle = ctxStroke = _stroke;
            if( _fill != ctxFill ) ctx.fillStyle = ctxFill = _fill;
            if( _width != ctxWidth ) ctx.lineWidth = ctxWidth = _width;
            if( _join != ctxJoin ) ctx.lineJoin = ctxJoin = _join;
            if( _cap != ctxCap ) ctx.lineCap = ctxCap = _cap;
            if( _dash != ctxDash ) ctx.setLineDash( ctxDash = _dash );
        }

        function setFontStyle( font: string, fill: CanvasRenderingContext2D['fillStyle'], align: CanvasTextAlign, baseline: CanvasTextBaseline ){
            if( fill != ctxFill ) ctx.fillStyle = ctxFill = fill;
            if( font != ctxFont ) ctx.font = ctxFont = font;
            if( align != ctxAlign ) ctx.textAlign = ctxAlign = align;
            if( baseline != ctxBaseline ) ctx.textBaseline = ctxBaseline = baseline;
        }

        const AUTOSCALE = new Extent();

        // visible spans from which y auto-ranging switches from a scan to the block min/max index
        const IDX_MIN_SPAN = 1024;

        // points per canvas px from which y auto-ranging builds the index at once: the series' pixel columns then
        // take it too, and the build costs less than the two full scans it replaces (at ~100 it doesn't)
        const IDX_NOW_PER_PX = 256;

        // working ranges of the scales being re-ranged in this commit, reused across commits; NaN stands for undefined,
        // as a field that has held undefined boxes every fraction written to it
        const wip: Record<string, Extent> = {};

        // widens working range `w` of scale `sc` by the visible data of one column; `cache` keeps the scan until
        // resetYSeries(true) invalidates it
        function accScale( sc: uPlot.Scale.Resolved, w: Extent, psc: Extent, cache: { min: number, max: number }, data: ArrayLike<number | null | undefined>, sorted = 0, of: Gapped = NO_GAP ){
            if( data.length == 0 || !sc.auto( self, viaAutoScaleX ) || psc.min === psc.min ) return;

            if( cache.min !== cache.min || cache.max !== cache.max ){
                // a gliding window also ranges the points about to enter and leave it: their line segments show
                const live = glide !== undefined && glide.on && follow != 'none' && i0 <= i1;
                const _i0  = scatter ? 0 : live ? max( 0, i0 - 1 ) : i0;
                const _i1  = scatter ? data.length - 1 : live ? dataLen - 1 : i1;

                // wide unsorted linear ranges: O(log n) from the block index (log scales need min > 0, so they scan)
                const span = _i1 - _i0 + 1;
                const ix   = !scatter && sorted == 0 && sc.distr != 'log' && span > IDX_MIN_SPAN ?
                             mmIndex( data, span, span >= ( scaleX.ori == 'horizontal' ? fullWidCss : fullHgtCss ) * pxRatio * IDX_NOW_PER_PX, of ) :
                             undefined;

                if( ix !== undefined ){
                    mmQuery( ix, data, head, mask, _i0, _i1 );
                    cache.min = mmOut[0];
                    cache.max = mmOut[1];
                }else{
                    // a sorted column is read at its ends only
                    const ys = sorted == 0 ? column( data, of, head, mask, _i0, _i1 ) : data;

                    // two calls: a choice between NaN and the field's number would be boxed
                    if( sorted == 0 ) scanMinMax( ys, _i0, _i1, sorted, sc.distr == 'log', head, mask );
                    else scanMinMax( ys, _i0, _i1, sorted, sc.distr == 'log', head, mask, of.gapValue );
                    cache.min = minMaxOut[0];
                    cache.max = minMaxOut[1];
                }
            }

            // w was seeded with inf / -inf to be widened
            w.min = min( w.min, cache.min );
            w.max = max( w.max, cache.max );
        }

        // a scale re-ranges from data when it has no range yet, or when x changed and it's auto, not pinned and not held by a gesture
        function needsAutoRange( sc: uPlot.Scale.Resolved ): boolean{
            return sc.min === undefined || ( pendScales[xScaleKey] !== undefined && !sc._pin && !( held && sc.hold ) && sc.auto( self, viaAutoScaleX ) );
        }

        // the first `changed` names are this commit's: a list emptied with length = 0 allocates again on the next push
        const changedScales: string[] = [];
        let changed = 0;

        function scaleChanged( key: string ): boolean{
            const at = changedScales.indexOf( key );
            return 0 <= at && at < changed;
        }

        function setScales(){
            // 1. collect: explicitly set scales, auto ones affected by an x change, and dependents of either
            for( const k in scales )
                if( pendScales[k] === undefined && needsAutoRange( scales[k] ) ) pendScales[k] = AUTOSCALE;

            for( const k in scales ){
                const from = scales[k].from;
                if( pendScales[k] === undefined && from !== undefined && pendScales[from] !== undefined ) pendScales[k] = AUTOSCALE;
            }

            // x changes invalidate every series' paths and min/max caches
            if( pendScales[xScaleKey] !== undefined ) resetYSeries( true );

            // 2. seed working ranges
            for( const k in pendScales ){
                const psc = pendScales[k];

                if( psc === undefined ) continue;

                const sc = scales[k];
                const w  = wip[k] ??= new Extent();

                if( psc.min === psc.min ){
                    w.min = psc.min;
                    w.max = psc.max;
                }else if( k != xScaleKey || scatter )
                    if( dataLen == 0 && sc.from === undefined ){
                        const r  = sc._range;
                        r[0]     = r[1] = NaN;
                        const mm = sc.range( self, r, k );
                        w.min    = mm[0] ?? NaN;
                        w.max    = mm[1] ?? NaN;
                    }else{
                        w.min = inf;
                        w.max = -inf;
                    }
                else{
                    w.min = sc.min ?? NaN;
                    w.max = sc.max ?? NaN;
                }
            }

            // 3. accumulate data ranges
            if( 0 < dataLen ){
                for( let i = 0; i < series.length; i++ ){
                    const s = series[i];

                    if( !scatter ){
                        const k   = s.scale;
                        const psc = pendScales[k];

                        if( psc === undefined ) continue;

                        const w = wip[k];

                        if( i == 0 ){
                            const r  = scales[k]._range;
                            r[0]     = w.min;
                            r[1]     = w.max;
                            const mm = scales[k].range( self, r, k );
                            const lo = mm[0];
                            const hi = mm[1];
                            w.min    = lo ?? NaN;
                            w.max    = hi ?? NaN;

                            // visible index window, trimmed to points inside the range
                            if( w.min === w.min && w.max === w.max ){
                                i0 = closestIdxRing( lo!, data0 );
                                i1 = closestIdxRing( hi!, data0 );

                                if( 1 < i1 - i0 ){
                                    if( data0[i0 + head & mask] < w.min ) i0++;
                                    if( w.max < data0[i1 + head & mask] ) i1--;
                                }
                            }

                            s.min = data0[i0 + head & mask] ?? NaN;
                            s.max = data0[i1 + head & mask] ?? NaN;
                        }else if( s.show && s.auto )
                            accScale( scales[k], w, psc, s, data[i], s.sorted, s );

                        s.idxs[0] = i0;
                        s.idxs[1] = i1;
                    }else if( FEAT_PATHS_SCATTER && s.xy !== undefined && s.show && s.auto ){
                        const psx = pendScales[xScaleKey];
                        const psy = pendScales[s.scale];

                        if( psx !== undefined ) accScale( scaleX, wip[xScaleKey], psx, s._xRange, s.xy.x );
                        if( psy !== undefined ) accScale( scales[s.scale], wip[s.scale], psy, s, s.xy.y );
                    }
                }

                // 4. range independent auto scales from their accumulated data extents
                for( const k in pendScales ){
                    const psc = pendScales[k];
                    const sc  = scales[k];

                    if( psc === undefined || sc.from !== undefined || psc.min === psc.min ) continue;

                    const w  = wip[k];
                    const r  = sc._range;
                    r[0]     = w.min == inf ? NaN : w.min;
                    r[1]     = w.max == -inf ? NaN : w.max;
                    const mm = sc.range( self, r, k );
                    w.min    = mm[0] ?? NaN;
                    w.max    = mm[1] ?? NaN;
                }
            }

            // 5. range dependent scales from their (already ranged) base
            for( const k in pendScales ){
                const sc = scales[k];

                if( pendScales[k] === undefined || sc.from === undefined ) continue;

                const base = wip[sc.from];
                const w    = wip[k];
                const lo   = base !== undefined ? base.min : scales[sc.from].min ?? NaN;

                if( lo !== lo )
                    w.min = w.max = NaN;
                else{
                    const r  = sc._range;
                    r[0]     = lo;
                    r[1]     = base !== undefined ? base.max : scales[sc.from].max ?? NaN;
                    const mm = sc.range( self, r, k );
                    w.min    = mm[0] ?? NaN;
                    w.max    = mm[1] ?? NaN;
                }
            }

            // 6. apply, caching transformed bounds for valToPct/posToVal
            changed = 0;

            for( const k in pendScales ){
                if( pendScales[k] === undefined ) continue;

                const w  = wip[k];
                const sc = scales[k];

                const lo = bound( w.min );
                const hi = bound( w.max );

                if( sc.min === lo && sc.max === hi ) continue;

                sc.min  = lo;
                sc.max  = hi;
                sc._min = lo === undefined ? NaN : transform( sc, lo );
                sc._max = hi === undefined ? NaN : transform( sc, hi );

                changedScales[changed++] = k;
            }

            for( let i = 0; i < changed; i++ )
                if( changedScales[i] == xScaleKey ) xEpoch++;
                else paintEpoch++;

            // cleared before the hooks: ranges they request are for the next commit
            for( const k in pendScales ) pendScales[k] = undefined;

            if( changed > 0 ){
                for( let i = 0; i < series.length; i++ )
                    if( scaleChanged( series[i].scale ) ) series[i]._paths = undefined;

                // new ranges may change tick labels and therefore axis sizes
                shouldConvergeSize = true;

                for( let i = 0; i < changed; i++ ) fire( "setScale", changedScales[i] );

                if( showCursor && 0 <= cursor.left ) shouldSetCursor = shouldSetLegend = true;
            }
        }

        // value → scale space (_min/_max units)
        function transform( sc: uPlot.Scale.Resolved, v: number ){
            return sc.distr == 'log' ? log10( v ) :
                   sc.distr == 'asinh' ? asinh( v, sc.asinh ) :
                   sc.distr == 'custom' ? sc.fwd( v ) :
                   v;
        }

        // series paths and their points are cached until scales, data or size invalidate s._paths
        function buildSeriesPaths( s: uPlot.Series.Resolved, i: number ){
            cacheStrokeFill( s, i );

            if( s._paths !== undefined ) return;

            let idx0: number, idx1: number;

            if( s.xy !== undefined ){
                idx0 = 0;
                idx1 = s.xy.x.length - 1;
            }else{
                // the visible range widened by the nearest non-null point on each side, so lines run to the plot edges
                const ys  = data[i];
                const gap = s.gapValue;

                idx0 = clamp( i0 - 1, 0, dataLen - 1 );
                idx1 = clamp( i1 + 1, 0, dataLen - 1 );

                while( !hasValue( ys[idx0 + head & mask], gap ) && 0 < idx0 ) idx0--;
                while( !hasValue( ys[idx1 + head & mask], gap ) && idx1 < dataLen - 1 ) idx1++;
            }

            s._paths = s.paths( self, i, idx0, idx1 ) ?? false;

            if( FEAT_POINTS ) s.points._paths = undefined;
        }

        function buildSeriesPoints( s: uPlot.Series.Resolved, i: number ){
            const pts = s.points;

            if( pts._paths === undefined ){
                const gaps = s._paths ? s._paths.gaps : undefined;
                const show = pts.show( self, i, i0, i1, gaps );
                const idxs = pts.filter( self, i, show, gaps );

                pts._paths = show || idxs ? pts.paths( self, i, i0, i1, idxs ) ?? false : false;
            }
        }

        function renderSeriesPoints( s: uPlot.Series.Resolved, i: number ){
            buildSeriesPoints( s, i );

            const pts = s.points;

            if( pts._paths ) drawPoints( pts, pts._paths );
        }

        function drawSeries(){
            if( dataLen <= 0 ) return;

            checkPaintBox();

            // while a series is focused, the rest are dimmed
            let dimmed = false;

            for( let i = 1; i < series.length && !dimmed; i++ ) dimmed = !!series[i]._focus;

            dimmed &&= ctxAlpha != focus.alpha;

            if( dimmed ) ctx.globalAlpha = ctxAlpha = focus.alpha;

            // all paths first: a band's upper series draws with its lower series' clip, which may come later
            for( let i = 1; i < series.length; i++ ) if( series[i].show ) buildSeriesPaths( series[i], i );

            if( FEAT_GPU && gpuTakes() ) linesOnGpu = ( lineLayer ??= new LineLayer( can ) ).open( can.width, can.height );

            for( let i = 1; i < series.length; i++ ){
                const s = series[i];

                if( !s.show ) continue;

                const _ctxAlpha = ctxAlpha;

                if( ctxAlpha != s.alpha ) ctx.globalAlpha = ctxAlpha = s.alpha;

                FEAT_PATHS && s._paths && drawPaths( i, s, s._paths );
                FEAT_POINTS && renderSeriesPoints( s, i );

                if( ctxAlpha != _ctxAlpha ) ctx.globalAlpha = ctxAlpha = _ctxAlpha;

                fire( "drawSeries", i );
            }

            if( dimmed ) ctx.globalAlpha = ctxAlpha = 1;
        }

        // Style callbacks may build gradients, so their results are kept: they run again once paintEpoch moves (plot box,
        // pixel ratio, data, a value scale, theme, series set / shown / focused, redraw()), and where one converted an x
        // position, once xEpoch moves (the x range)
        let paintEpoch = 0;
        let xEpoch     = 0;
        let xRead      = false;
        // the plot box and pixel ratio the styles were made for
        let paintLft = 0, paintTop = 0, paintWid = 0, paintHgt = 0, paintRatio = 0;

        function checkPaintBox(){
            if( plotLft == paintLft && plotTop == paintTop && plotWid == paintWid && plotHgt == paintHgt && pxRatio == paintRatio ) return;

            paintLft   = plotLft;
            paintTop   = plotTop;
            paintWid   = plotWid;
            paintHgt   = plotHgt;
            paintRatio = pxRatio;
            paintEpoch++;
        }

        // whether a style resolved at epoch `at`, having read x at xEpoch `atX` (-1: it didn't), is out of date
        function stalePaint( at: number, atX: number ){
            return at != paintEpoch || atX >= 0 && atX != xEpoch;
        }

        // the stroke & fill styles of series s and of its points
        function cacheStrokeFill( s: uPlot.Series.Resolved, si: number ){
            if( !stalePaint( s._paintAt, s._paintX ) ) return;

            const pts = s.points;

            xRead     = false;
            s._stroke = s.stroke( self, si );
            s._fill   = s.fill( self, si );

            if( FEAT_POINTS ){
                // points take the line's style callback by default: one result serves both
                pts._stroke = pts.stroke === s.stroke ? s._stroke : pts.stroke( self, si );
                pts._fill   = pts.fill( self, si );
            }

            s._paintAt = paintEpoch;
            s._paintX  = xRead ? xEpoch : -1;
        }

        // band b's fill over its upper series' fill style
        function bandFill( b: uPlot.Band.Resolved, bi: number, highFill: CanvasRenderingContext2D['fillStyle'] | undefined ){
            if( highFill !== b._high || stalePaint( b._paintAt, b._paintX ) ){
                xRead      = false;
                b._fill    = b.fill( self, bi, highFill );
                b._high    = highFill;
                b._paintAt = paintEpoch;
                b._paintX  = xRead ? xEpoch : -1;
            }

            return b._fill;
        }

        // plot-rect clips widened by half a stroke, per stroke width; cleared on resize
        const boundsClips = new Map<number, Path2D>();

        function boundsClip( width: number ){
            let clip = boundsClips.get( width );

            if( clip === undefined ){
                clip = new Path2D();
                clip.rect( plotLft - width / 2, plotTop - width / 2, plotWid + width, plotHgt + width );
                boundsClips.set( width, clip );
            }

            return clip;
        }

        // the half px that keeps odd stroke widths crisp, for pixel-aligned series
        // moves the canvas onto the px grid (dir 1) and back (-1) for a stroke `width` px wide. It takes the width, not the
        // offset: a fraction passed to a call is boxed, and the usual half px is a literal in here
        function shift( snap: number, width: number, dir: number ){
            if( snap != 1 ) return;

            const by = width % 2;

            if( by == 1 ) dir == 1 ? ctx.translate( 0.5, 0.5 ) : ctx.translate( -0.5, -0.5 );
            else if( by != 0 ) ctx.translate( dir * by / 2, dir * by / 2 );
        }

        // whether strokes of `style` cover what's under them (the canvas serializes translucent colors as rgba() or with
        // a `/ alpha`; gradients and patterns may be translucent)
        function opaque( style: StrokeStyle ){
            if( !style ) return false;

            if( style != ctxStroke ) ctx.strokeStyle = ctxStroke = style;

            const css = ctx.strokeStyle;

            return typeof css == 'string' && !css.startsWith( 'rgba' ) && !css.includes( '/' );
        }

        // strokes / fills series si's cached paths, clipped to the plot and its gaps
        function drawPaths( si: number, s: uPlot.Series.Resolved, paths: uPlot.Series.Paths ){
            if( FEAT_PATHS_HEATMAP && paths.image !== undefined ){
                const { source, left, top, width, height } = paths.image;

                ctx.imageSmoothingEnabled = false;
                ctx.drawImage( source, left, top, width, height );
                ctx.imageSmoothingEnabled = true;
                return;
            }

            // builders may override the series styles (e.g. bars without stroke)
            const strokeStyle = paths._stroke === undefined ? s._stroke : paths._stroke;
            const fillStyle   = paths._fill === undefined ? s._fill : paths._fill;
            const width       = roundDec( ( paths._width ?? s.width ) * pxRatio, 3 );
                        let stroke: StrokeArg;
            let fill: PathArg;

            if( paths instanceof LinePaths ){
                // (fill first: with the whole line built for it, a thin stroke takes that one too)
                fill = fillStyle || bandOf( self, si ) !== undefined ? paths.fill : undefined;

                if( FEAT_GPU && linesOnGpu && lineLayer !== undefined ){
                    // (marked drawn: its Path2Ds aren't needed, so the next build won't make them)
                    paths.direct( false );
                    gpuStroke( lineLayer, s, paths, strokeStyle, width );
                    stroke = undefined;
                }else{
                    // reading a LinePaths path builds it: a new line is stroked straight from its vertices
                    const chunked = chunkStroke( s, pxRatio ) && ctxAlpha == 1 && opaque( strokeStyle );

                    stroke = paths.direct( chunked ) ? paths : chunked ? paths.chunks : paths.stroke;
                }
            }else{
                stroke = paths.chunks !== undefined && ctxAlpha == 1 && opaque( strokeStyle ) ? paths.chunks : paths.stroke;
                fill   = paths.fill;
            }

            shift( s.pxAlign, width, 1 );
            fillStroke( si, strokeStyle, width, s.dash, s.cap, fillStyle, stroke, fill, paths.flags ?? 0, boundsClip( width ), paths.clip );
            shift( s.pxAlign, width, -1 );
        }

        // strokes / fills a series' cached points; their clip is the builder's own bounds clip (it depends on point
        // size), gaps don't apply, and hollow points are filled with the background
        function drawPoints( pts: uPlot.Series.Points.Resolved, paths: uPlot.Series.Points.Paths ){
            const width     = roundDec( pts.width * pxRatio, 3 );
            const fillStyle = pts._fill ?? ( 0 < width ? theme.bg : pts._stroke );
            
            shift( pts.pxAlign, width, 1 );
            strokeFill( pts._stroke, width, pts.dash, pts.cap, fillStyle, paths.stroke, paths.fill, paths.flags ?? 0, paths.clip );
            shift( pts.pxAlign, width, -1 );
        }

        // a path, its chunks (markers, bars), or one path per color (bars colored per value)
        type PathArg     = Path2D | Path2D[] | Map<CanvasRenderingContext2D['fillStyle'], Path2D | Path2D[]> | undefined;
        type ClipArg     = Path2D | undefined;
        type StrokeArg   = PathArg | LinePaths;    // (a new line is traced from its vertices)

        // whether logical [idx0, idx1] of a column holds any value besides null / undefined / its series' gap value
        function hasData( ys: ArrayLike<number | null | undefined>, idx0: number, idx1: number, gap: number ){
            for( let i = idx0; i <= idx1; i++ ){
                const v = ys[head + i & mask];

                if( v != null && v === v && v !== gap ) return true;
            }

            return false;
        }

        /** Fills and strokes series si; where it tops a band, the fill is clipped by the band's lower edge. */
        function fillStroke(
            si: number,
            strokeStyle: StrokeStyle,
            lineWidth: number,
            lineDash: number[] | undefined,
            lineCap: CanvasLineCap | undefined,
            fillStyle: FillStyle,
            strokePath: StrokeArg,
            fillPath: PathArg,
            flags: number,
            boundsClip: ClipArg,
            gapsClip: ClipArg,
        ){
            let drawn = false;

            for( let bi = 0; flags != 0 && bi < bands.length; bi++ ){
                const b = bands[bi];

                if( b.series[0] != si ) continue;

                const lower = series[b.series[1]];
                const lp    = lower?._paths;

                if( !lp ) continue;

                let bandClip: ClipArg | Path2D[] = lp.band;

                // splines may clip each band direction separately
                if( Array.isArray( bandClip ) ) bandClip = b.dir == 1 ? bandClip[0] : bandClip[1];

                const lowerYs = yData( b.series[1] );

                if( !lower.show || !bandClip || !hasData( lowerYs, i0, i1, lower.gapValue ) ) continue;

                strokeFill( strokeStyle, lineWidth, lineDash, lineCap, bandFill( b, bi, fillStyle ) || fillStyle, strokePath, fillPath, flags, boundsClip, gapsClip, lp.clip, bandClip );
                drawn = true;
            }

            if( !drawn ) strokeFill( strokeStyle, lineWidth, lineDash, lineCap, fillStyle, strokePath, fillPath, flags, boundsClip, gapsClip );
        }

        const CLIP_FILL_STROKE = BAND_CLIP_FILL | BAND_CLIP_STROKE;

        function strokeFill(
            strokeStyle: StrokeStyle,
            lineWidth: number,
            lineDash: number[] | undefined,
            lineCap: CanvasLineCap | undefined,
            fillStyle: FillStyle,
            strokePath: StrokeArg,
            fillPath: PathArg,
            flags: number,
            boundsClip?: ClipArg,
            gapsClip?: ClipArg,
            gapsClip2?: ClipArg,
            bandClip?: ClipArg,
        ){
            setCtxStyle( strokeStyle, lineWidth, lineDash, lineCap, fillStyle );

            if( boundsClip || gapsClip || bandClip ){
                ctx.save();
                boundsClip && ctx.clip( boundsClip );
                gapsClip && ctx.clip( gapsClip );
            }

            if( bandClip ){
                if( ( flags & CLIP_FILL_STROKE ) == CLIP_FILL_STROKE ){
                    ctx.clip( bandClip );
                    gapsClip2 && ctx.clip( gapsClip2 );
                    doFill( fillStyle, fillPath );
                    doStroke( strokeStyle, strokePath, lineWidth );
                }else if( flags & BAND_CLIP_STROKE ){
                    doFill( fillStyle, fillPath );
                    ctx.clip( bandClip );
                    doStroke( strokeStyle, strokePath, lineWidth );
                }else if( flags & BAND_CLIP_FILL ){
                    ctx.save();
                    ctx.clip( bandClip );
                    gapsClip2 && ctx.clip( gapsClip2 );
                    doFill( fillStyle, fillPath );
                    ctx.restore();
                    doStroke( strokeStyle, strokePath, lineWidth );
                }
            }else{
                doFill( fillStyle, fillPath );
                doStroke( strokeStyle, strokePath, lineWidth );
            }

            if( boundsClip || gapsClip || bandClip ) ctx.restore();
        }

        // Map<style, Path2D> entries (bars colored per value)
        function strokeEntry( path: Path2D | Path2D[], style: CanvasRenderingContext2D['strokeStyle'] ){
            ctx.strokeStyle = style;
            ctxStroke       = undefined;    // a clip's restore() may revert it
            Array.isArray( path ) ? path.forEach( strokeChunk ) : ctx.stroke( path );
        }

        function fillEntry( path: Path2D | Path2D[], style: CanvasRenderingContext2D['fillStyle'] ){
            ctx.fillStyle = style;
            ctxFill       = undefined;
            Array.isArray( path ) ? path.forEach( fillChunk ) : ctx.fill( path );
        }

        // Path2D[] chunks (markers, bars)
        function strokeChunk( path: Path2D ){ ctx.stroke( path ); }

        function fillChunk( path: Path2D ){ ctx.fill( path ); }

        function doStroke( strokeStyle: StrokeStyle, strokePath: StrokeArg, lineWidth: number ){
            if( !( 0 < lineWidth ) || strokePath === undefined ) return;

            if( strokePath instanceof Map ) strokePath.forEach( strokeEntry );
            else if( !strokeStyle ) return;
            else if( strokePath instanceof LinePaths ) strokePath.trace( ctx );
            else Array.isArray( strokePath ) ? strokePath.forEach( strokeChunk ) : ctx.stroke( strokePath );
        }

        function doFill( fillStyle: FillStyle, fillPath: PathArg ){
            if( fillPath === undefined ) return;

            if( fillPath instanceof Map ) fillPath.forEach( fillEntry );
            else if( fillStyle ) Array.isArray( fillPath ) ? fillPath.forEach( fillChunk ) : ctx.fill( fillPath );
        }

        // the tick increment and its px spacing for an axis across fullDim css px, into axis._found
        function getIncrSpace( axisIdx: number, min: number, max: number, fullDim: number ){
            const axis  = axes[axisIdx];
            const found = axis._found ??= [ 0, 0 ];

            if( fullDim <= 0 )
                found[0] = found[1] = 0;
            else{
                const minSpace = axis._space = axis.space( self, axisIdx, min, max, fullDim );
                const incrs    = axis._incrs = axis.incrs( self, axisIdx, min, max, fullDim, minSpace );
                findIncr( min, max, incrs, fullDim, minSpace, found );
            }

            return found;
        }

        // lines across ori at offs[i] (where filts[i] !== undefined), from pos0 to pos1 along the other dimension
        function drawOrthoLines(
            offs: number[],
            filts: ( number | undefined )[],
            ori: number,
            pos0: number,
            pos1: number,
            width: number,
            stroke: CanvasRenderingContext2D['strokeStyle'],
            dash: number[] | undefined,
            cap: CanvasLineCap | undefined,
            snapAt: number,
        ){
            shift( snapAt, width, 1 );

            setCtxStyle( stroke, width, dash, cap, stroke );

            ctx.beginPath();

            for( let i = 0; i < offs.length; i++ ){
                if( filts[i] === undefined ) continue;

                if( ori == 0 ){
                    ctx.moveTo( offs[i], pos0 );
                    ctx.lineTo( offs[i], pos1 );
                }else{
                    ctx.moveTo( pos0, offs[i] );
                    ctx.lineTo( pos1, offs[i] );
                }
            }

            ctx.stroke();

            shift( snapAt, width, -1 );
        }

        // splits, labels, rotation and size of every shown axis; false if any visibility or size changed
        function axesCalc( cycleNum: number ){
            let converged = true;

            for( let i = 0; i < axes.length; i++ ){
                const axis = axes[i];

                if( !axis.show ) continue;

                const scale = scales[axis.scale];

                // an axis shows only while its scale has a range
                if( ( scale.min !== undefined ) != axis._show ){
                    axis._show = scale.min !== undefined;
                    converged  = false;
                    resetYSeries( false );
                }

                const min = scale.min;
                const max = scale.max;

                if( min === undefined || max === undefined ) continue;

                const side = axis._side;

                const found = getIncrSpace( i, min, max, side & 1 ? plotHgtCss : plotWidCss );
                const space = found[1];

                if( space == 0 ) continue;

                // ordinal scales range over indices: start exactly at the first one
                const splits = axis._splits = axis.splits( self, i, min, max, found[0], space, scale.distr == 'ordinal', axis._splitBuf );

                // filters & formatters see values: at ordinal splits, the raw x values
                let tickVals = splits;
                let incr     = found[0];

                if( scale.distr == 'ordinal' ){
                    tickVals = axis._tickVals;
                    tickVals.length = splits.length;

                    // past the data (a one-point range is widened) a ring's slots hold other points: no value there
                    for( let j = 0; j < splits.length; j++ ) tickVals[j] = rawX[splits[j] < dataLen ? head + splits[j] & mask : rawX.length];

                    incr = rawX[splits[1] + head & mask] - rawX[splits[0] + head & mask];
                }

                axis._tickVals = tickVals;
                axis._incr     = incr;

                const values = axis._values = axis.values( self, axis.filter( self, tickVals, i, space, incr, axis._filtered ), i, space, incr, axis._fmtBuf );

                syncLines( values, axis._split, axis._lines );

                // labels rotate on the bottom axis only
                axis._rotate = side == SIDE_BOTTOM ? axis.rotate( self, values, i, space ) : 0;

                const oldSize = axis._size;

                axis._size = ceil( axis.size( self, values, i, cycleNum ) );

                if( oldSize !== undefined && axis._size != oldSize ) converged = false;
            }

            return converged;
        }

        function paddingCalc( cycleNum: number ){
            let converged = true;

            for( let i = 0; i < 4; i++ ){
                const p = padding[i]( self, SIDES[i], sidesWithAxes, cycleNum );

                if( p != _padding[i] ) converged = false;

                _padding[i] = p;
            }

            return converged;
        }

        // reused single-line inputs for an axis border
        const borderOff  = [ 0 ];
        const borderFilt = [ 1 ];

        // the text lines of `values`, split anew only where a label differs from the one in `split` they were made from
        function syncLines( values: uPlot.Axis.StaticValues, split: uPlot.Axis.StaticValues, lines: ( string[] | undefined )[] ){
            split.length = lines.length = values.length;

            for( let i = 0; i < values.length; i++ ){
                const v = values[i];

                if( v === split[i] ) continue;

                split[i] = v;
                lines[i] = v === undefined ? undefined : linesOf( "" + v );
            }
        }

        function fillLabel( text: string, x: number, y: number, angle: number ){
            if( angle ){
                ctx.save();
                ctx.translate( x, y );
                ctx.rotate( angle );
                ctx.fillText( text, 0, 0 );
                ctx.restore();
            }else
                ctx.fillText( text, x, y );
        }

        // the axis title, outside its labels; vertical axes' titles are rotated to read along the axis
        function drawAxisTitle( axis: uPlot.Axis.Resolved, label: uPlot.Axis.Label, i: number, fillStyle: CanvasRenderingContext2D['fillStyle'] ){
            const side = axis._side;
            const pos  = round( ( axis._lpos + axis.labelGap * ( side + 1 & 2 ? 1 : -1 ) ) * pxRatio );
            const text = typeof label == "function" ? label( self, i, axis._found[0], axis._found[1] ) : label;

            setFontStyle( axis._labelFont[0], fillStyle, "center", side == SIDE_BOTTOM ? TOP : BOTTOM );

            if( side & 1 ){
                ctx.save();
                ctx.translate( pos, round( plotTop + plotHgt / 2 ) );
                ctx.rotate( ( side == SIDE_LEFT ? -PI : PI ) / 2 );
                ctx.fillText( text, 0, 0 );
                ctx.restore();
            }else
                ctx.fillText( text, round( plotLft + plotWid / 2 ), pos );
        }

        // a sliding frame draws what moves with x apart from what stays: x grid lines and x tick values into layers
        const ALL_PARTS = 0, STILL = 1, SLIDE_GRID = 2, SLIDE_AXIS = 3;
        let drawPart = ALL_PARTS;

        /** Draws all axes: titles, tick values, ticks, grid lines and borders. */
        function drawAxesGrid(){
            for( let i = 0; i < axes.length; i++ ){
                const axis = axes[i];

                if( !axis.show || !axis._show ) continue;

                const side      = axis._side;
                const ori       = side & 1;
                const outward   = side + 1 & 2 ? 1 : -1;
                const fillStyle = axis.stroke( self, i );
                const space     = axis._found[1];
                const label     = axis.label;
                const moves     = axis.scale == xScaleKey;
                const fixed     = drawPart == ALL_PARTS || drawPart == STILL;
                const values    = drawPart == ALL_PARTS || drawPart == ( moves ? SLIDE_AXIS : STILL );
                const lines     = drawPart == ALL_PARTS || drawPart == ( moves ? SLIDE_GRID : STILL );

                if( fixed && label !== undefined ) drawAxisTitle( axis, label, i, fillStyle );

                if( space == 0 ) continue;

                const { ticks, grid, border } = axis;

                const tickSize = ticks.show ? ticks.size : 0;
                const tickPx   = round( tickSize * pxRatio );
                const gapPx    = round( ( axis.alignTo == 'outside' ? axis._size - tickSize - axis.gap : axis.gap ) * pxRatio );
                const basePos  = pxRound( axis._pos * pxRatio );
                const textPos  = basePos + ( tickPx + gapPx ) * outward;
                const angle    = axis._rotate == 0 ? 0 : axis._rotate * -PI / 180;
                const align    = axis.align == 'left' ? LEFT :
                                 axis.align == 'right' ? RIGHT :
                                 0 < angle ? LEFT :
                                 angle < 0 ? RIGHT :
                                 ori == 0 ? "center" :
                                 side == SIDE_LEFT ? RIGHT :
                                 LEFT;

                setFontStyle( axis._font[0], fillStyle, align, angle || ori == 1 ? "middle" : side == SIDE_BOTTOM ? TOP : BOTTOM );

                // tick canvas offsets
                const splits = axis._splits;
                const offs   = axis._canOffs;

                offs.length = splits.length;

                const snapAt = moves ? xPxAlign : pxAlign;
                const snap   = moves ? xPxRound : pxRound;

                const sc  = scales[axis.scale];
                const dim = ori == 0 ? plotWid : plotHgt;
                const off = ori == 0 ? plotLft : plotTop;

                if( sc.distr == 'linear' ){
                    const flip = ( sc.dir == -1 ) == ( sc.ori == 'horizontal' );
                    const lo   = sc._min;
                    const rng  = sc._max - lo;

                    for( let j = 0; j < splits.length; j++ ){
                        const pct = ( splits[j] - lo ) / rng;
                        const pos = off + dim * ( flip ? 1 - pct : pct );
                        offs[j]   = snap === round ? round( pos ) : snap( pos );
                    }
                }else
                    for( let j = 0; j < splits.length; j++ ) offs[j] = snap( getPos( splits[j], sc, dim, off ) );

                // tick values, multi-line ones line by line
                const labels     = axis._lines;
                const lineHeight = axis._font[1] * axis.lineGap;

                for( let j = 0; values && j < labels.length; j++ ){
                    const text = labels[j];

                    if( text === undefined ) continue;

                    const x = ori == 0 ? offs[j] : textPos;
                    const y = ori == 0 ? textPos : offs[j];

                    for( let k = 0; k < text.length; k++ ) fillLabel( text[k], x, y + k * lineHeight, angle );
                }

                const tickVals = axis._tickVals;
                const incr     = axis._incr;

                if( values && ticks.show )
                    drawOrthoLines( offs, ticks.filter === retArg1 ? tickVals : ticks.filter( self, tickVals, i, space, incr, axis._filtered ), ori, basePos, basePos + tickPx * outward,
                                    roundDec( ticks.width * pxRatio, 3 ), ticks.stroke( self, i ), ticks.dash, ticks.cap, snapAt );

                if( lines && grid.show ){
                    const from = ori == 0 ? plotTop : plotLft;

                    drawOrthoLines( offs, grid.filter === retArg1 ? tickVals : grid.filter( self, tickVals, i, space, incr, axis._filtered ), ori, from, from + ( ori == 0 ? plotHgt : plotWid ),
                                    roundDec( grid.width * pxRatio, 3 ), grid.stroke( self, i ), grid.dash, grid.cap, snapAt );
                }

                if( !fixed || !border.show ) continue;

                const from = ori == 1 ? plotTop : plotLft;

                borderOff[0] = basePos;

                drawOrthoLines( borderOff, borderFilt, 1 - ori, from, from + ( ori == 1 ? plotHgt : plotWid ),
                                roundDec( border.width * pxRatio, 3 ), border.stroke( self, i ), border.dash, border.cap, pxAlign );
            }

            if( drawPart == ALL_PARTS ) fire( "drawAxes" );
        }

        function resetYSeries( minMax: boolean ){
            for( let i = 1; i < series.length; i++ ){
                const s = series[i];

                s._paths = undefined;

                if( !minMax ) continue;

                s.min = s.max = NaN;
                s._xRange.min = s._xRange.max = NaN;
            }
        }

        // Commit pipeline. Mutations (data, scales, size) queue one commit on the microtask queue; it
        // recomputes scales, layout, cursor and legend. Painting the canvas is deferred to the next
        // animation frame, so any number of commits within a frame cost a single draw. The first commit
        // and batch() paint synchronously. A chart in the document but out of view (scrolled away, clipped,
        // display: none) skips frame draws until it comes back; one with its root outside the document (its
        // canvas moved elsewhere) always draws. Far out of view it also releases its bitmaps (farChange) until it
        // comes near again or batch() draws.
        let queuedCommit = false;
        let queuedDraw   = false;
        let inView       = true;
        let drawSkipped  = false;
        let released     = false;
        // a pointer from the sync group that arrived out of view, still to be applied
        let syncPending  = false;
        let resizeCan    = false;
        let destroyed    = false;
        let deferHooks   = false;

        // hooks deferred by batch( fn, true ): their names, and their arguments as (a1, a2) pairs
        const queuedHooks: HookName[] = [];
        const queuedArgs: unknown[]   = [];

        function flushHooks(){
            deferHooks = false;

            for( let i = 0; i < queuedHooks.length; i++ ) callHooks( queuedHooks[i], queuedArgs[2 * i], queuedArgs[2 * i + 1] );

            queuedHooks.length = queuedArgs.length = 0;
        }

        function runQueuedCommit(){
            if( !queuedCommit ) return;

            // a throwing hook or range function mustn't leave the chart waiting for this commit forever
            try{ _commit(); }
            finally{ queuedCommit = false; }

            recommit();
        }

        // hooks run inside a commit, where commit() is a no-op: queue what they asked for (size and data by frame, so a
        // hook that asks every time can't hang the page)
        function recommit(){
            if( destroyed ) return;

            if( shouldSetScales ) commit();
            else if( dataPending || shouldConvergeSize || shouldSetSize ) requestAnimationFrame( commit );
        }

        // whether the commit has to paint: every request does, except data that stays out of the view
        let paintWanted = false;

        function commit(){
            paintWanted = true;
            queue();
        }

        function queue(){
            if( queuedCommit ) return;

            queuedCommit = true;
            microTask( runQueuedCommit );
        }

        // manual batching (aka immediate mode): applies fn's mutations and paints synchronously
        function batch( fn: ( self: uPlot ) => void, _deferHooks = false ){
            queuedCommit = paintWanted = true;
            deferHooks   = _deferHooks;

            try{
                fn( self );
                _commit( true );
            }finally{
                queuedCommit = false;

                if( deferHooks && 0 < queuedHooks.length ) queueMicrotask( flushHooks );
                else deferHooks = false;
            }

            recommit();
        }

        self.batch = batch;

        function placeRect( el: HTMLElement, lft: number, top: number, wid: number, hgt: number ){
            setStylePx( el, LEFT, lft );
            setStylePx( el, TOP, top );
            setStylePx( el, WIDTH, wid );
            setStylePx( el, HEIGHT, hgt );
        }

        // puts a new layout into the DOM: the plot rect, the axis divs, and the hover scaled along with the plot
        function applySize(){
            placeRect( under, plotLftCss, plotTopCss, plotWidCss, plotHgtCss );
            placeRect( over, plotLftCss, plotTopCss, plotWidCss, plotHgtCss );
            setStylePx( wrap, WIDTH, fullWidCss );
            setStylePx( wrap, HEIGHT, fullHgtCss );

            resizeCan = true;

            // axis divs (hit areas & styling hooks) cover each shown axis
            for( const axis of axes ){
                const el = axis._el;

                if( el === undefined ) continue;

                if( !axis._show ){
                    addClass( el, OFF );
                    continue;
                }

                const side = axis._side;
                const size = axis._size;
                const lead = axis._pos - ( side + 1 & 2 ? 0 : size );

                if( side & 1 )
                    placeRect( el, lead, plotTopCss, size, plotHgtCss );
                else
                    placeRect( el, plotLftCss, lead, plotWidCss, size );

                remClass( el, OFF );
            }

            syncRect( true );

            if( plotLftCss != _plotLftCss || plotTopCss != _plotTopCss || plotWidCss != _plotWidCss || plotHgtCss != _plotHgtCss ){
                resetYSeries( false );

                if( showCursor && !shouldSetCursor && 0 <= cursor.left ) scaleHover( plotWidCss / _plotWidCss, plotHgtCss / _plotHgtCss );

                _plotLftCss = plotLftCss;
                _plotTopCss = plotTopCss;
                _plotWidCss = plotWidCss;
                _plotHgtCss = plotHgtCss;
            }

            fire( "setSize" );
        }

        // keeps the crosshair & hover points where they were relative to a resized plot
        function scaleHover( sx: number, sy: number ){
            cursor.left *= sx;
            cursor.top  *= sy;

            vCursor && elTrans( vCursor, round( cursor.left ), 0, plotWidCss, plotHgtCss );
            hCursor && elTrans( hCursor, 0, round( cursor.top ), plotWidCss, plotHgtCss );

            for( let i = 0; i < cursorPts.length; i++ ){
                const pt = cursorPts[i];

                if( pt === undefined ) continue;

                cursorPtsLft[i] *= sx;
                cursorPtsTop[i] *= sy;
                elPoint( pt, ceil( cursorPtsLft[i] ), ceil( cursorPtsTop[i] ), plotWidCss, plotHgtCss );
            }
        }

        function _commit( syncDraw = false ){
            if( destroyed ) return;

            mmNextCommit();

            if( dataPending ) applyData();

            if( shouldSetScales ){
                shouldSetScales = false;
                setScales();
            }

            if( shouldConvergeSize ){
                convergeSize();
                shouldConvergeSize = false;
            }

            if( shouldSetSize ){
                applySize();
                shouldSetSize = false;
            }

            if( showCursor && shouldSetCursor ){
                updateCursor( false, true );
                shouldSetCursor = false;
            }

            if( FEAT_LEGEND && legend.show && legend.live && shouldSetLegend ){
                setLegend();
                shouldSetLegend = false;
            }

            if( syncDraw || !ready )
                draw();
            else if( paintWanted ){
                if( !inView && root.isConnected )
                    drawSkipped = true;
                else
                    scheduleDraw();
            }

            paintWanted = false;

            if( !ready ){
                ready       = true;
                self.status = 1;

                fire( "ready" );
            }

            viaAutoScaleX = false;
            userSetX      = false;

            queuedCommit = false;
        }

        function viewChange( visible: boolean ){
            inView = visible;

            if( visible && glide !== undefined && glide.on ) startGlide( glideFrame );

            if( visible && syncPending ) updateCursor( true, true );

            if( !visible || !drawSkipped ) return;

            drawSkipped = false;
            scheduleDraw();
        }

        function scheduleDraw(){
            if( queuedDraw ) return;

            queuedDraw = true;
            queueDraw( draw );
        }

        function cancelDraw(){
            if( !queuedDraw ) return;

            queuedDraw = false;
            unqueueDraw( draw );
        }

        // bitmaps are kept around the viewport only; a canvas the app moved out of the chart may be on screen
        function farChange( near: boolean ){
            if( near ){
                if( released ) scheduleDraw();

                return;
            }

            if( !root.isConnected || can.parentNode !== wrap ) return;

            cancelDraw();

            hideLayers();
            lineLayer?.hide();
            can.width = can.height = 0;
            released  = resizeCan = drawSkipped = true;
        }

        function draw(){
            cancelDraw();

            drawSkipped = released = false;

            if( destroyed ) return;

            if( resizeCan ){
                resizeCan = false;

                const w = round( fullWidCss * pxRatio );
                const h = round( fullHgtCss * pxRatio );

                // assigning canvas dims reallocates the bitmap and resets ctx state, so only do it on change
                if( can.width != w || can.height != h ){
                    can.width  = w;
                    can.height = h;

                    resetCtxState();
                }
            }

            if( !( 0 < fullWidCss && 0 < fullHgtCss ) ) return;

            ctx.clearRect( 0, 0, can.width, can.height );

            linesOnGpu = false;

            if( !FEAT_LIVE || !drawSliding() ){
                hideLayers();
                fire( "drawClear" );
                for( let i = 0; i < drawOrder.length; i++ ) drawOrder[i]();
                fire( "draw" );
            }

            if( FEAT_GPU && !linesOnGpu ) lineLayer?.hide();
        }

        // line work (vertices × device px of width) from which a chart's lines pay for a second canvas: below it, the
        // canvas costs more than it saves (32 charts of 500 vertices: +25-35% CPU; of 5000: -35% at 2x)
        const GPU_MIN_WORK = 4000;
        // a line is drawn whole once per stretch between gaps: with many of them a clip path costs less
        const GPU_MAX_GAPS = 32;

        // Whether this draw's lines may go to the GPU canvas. It lies over the chart's own, so nothing drawn there may
        // have to cover a line: only opaque solid lines, fills no later than the first of them, no points, bands or
        // hooks that draw after the series. Anything else is drawn by canvas 2D, the whole chart.
        function gpuTakes(): boolean{
            if( !wantsGpu || gpuOff() || sliding || ctxAlpha != 1 || bands.length > 0 || hooks.draw?.length || hooks.drawSeries?.length ||
                drawOrder[drawOrder.length - 1] !== drawSeries || can.parentNode !== wrap || !root.isConnected ) return false;

            let lined = false;
            let work  = 0;

            for( let i = 1; i < series.length; i++ ){
                const s = series[i];

                if( !s.show ) continue;

                const paths = s._paths;

                if( paths ){
                    if( !( paths instanceof LinePaths ) || paths.vertices() === undefined || s.alpha != 1 || lined && s._fill ) return false;

                    if( s._stroke && 0 < s.width ){
                        // canvas reads an opaque color back as #rrggbb
                        if( s.dash?.length || !opaque( s._stroke ) || !String( ctx.strokeStyle ).startsWith( "#" ) ) return false;
                        if( paths.clip !== undefined && ( paths.gaps?.length ?? 0 ) > GPU_MAX_GAPS ) return false;

                        lined = true;
                        work += paths.pointsLength / 2 * s.width * pxRatio;
                    }
                }

                if( FEAT_POINTS ){
                    buildSeriesPoints( s, i );

                    if( s.points._paths ) return false;
                }
            }

            if( !lined || !gpuSmallToo && work < GPU_MIN_WORK ) return false;
            if( gpuReady() ) return true;

            gpuWatch( gpuChanged );
            return false;
        }

        // hands a line to the GPU canvas: clipped to the plot with half the stroke around it, broken at its gaps
        function gpuStroke( layer: LineLayer, s: uPlot.Series.Resolved, paths: LinePaths, strokeStyle: StrokeStyle, width: number ){
            const v = paths.vertices();

            if( v === undefined || !strokeStyle || !( 0 < width ) || !opaque( strokeStyle ) ) return;

            const by   = s.pxAlign == 1 ? width % 2 : 0;
            const move = by == 1 ? 0.5 : by / 2;
            const slot = layer.line( v, paths.pointsLength, rgbOf( String( ctx.strokeStyle ) ), width, move );
            const hz   = scaleX.ori == 'horizontal';
            const half = width / 2 - move;
            const lft  = plotLft - half;
            const top  = plotTop - half;
            const rgt  = lft + plotWid + width;
            const btm  = top + plotHgt + width;
            const end  = hz ? rgt : btm;
            const gaps = paths.clip === undefined ? undefined : paths.gaps;

            let from = hz ? lft : top;

            for( let i = 0; gaps !== undefined && i < gaps.length; i++ ){
                const g = gaps[i];

                if( g[1] <= g[0] ) continue;

                const to = min( g[0] + move, end );

                hz ? layer.clip( slot, from, top, to, btm ) : layer.clip( slot, lft, from, rgt, to );
                from = max( from, g[1] + move );
            }

            hz ? layer.clip( slot, from, top, end, btm ) : layer.clip( slot, lft, from, rgt, end );
        }

        // ---- sliding frames: a gliding window drawn once a sample up to the newest point, then only shifted ----

        // css px the x labels may reach past the plot, device px the series may (points, wide strokes)
        const LABEL_ROOM = 30, EDGE_ROOM = 2;
        let gridLayer: Layer | undefined;
        let axisLayer: Layer | undefined;
        // while the layers show: the x.max they were drawn at, the window's width and the newest x they hold
        let sliding    = false;
        let drawnEdge  = 0;
        let drawnWidth = 0;
        let drawnHi    = 0;
        // the labels of the layers' wider window, split into lines once

        function hideLayers(){
            if( !sliding ) return;

            sliding = false;
            gridLayer?.hide();
            axisLayer?.hide();
        }

        // how many x axes show; the last of them in slidingX
        let slidingX: uPlot.Axis.Resolved | undefined;

        function countXAxes(){
            let n    = 0;
            slidingX = undefined;

            // (by index: an iterator here allocates on every draw)
            for( let i = 0; i < axes.length; i++ ){
                const axis = axes[i];

                if( !axis.show || !axis._show || axis.scale != xScaleKey ) continue;

                slidingX = axis;
                n++;
            }

            return n;
        }

        // draws the frame as still canvas + moving layers; false where that would look different from a plain draw:
        // x not gliding, hooks that draw over the chart, another paint order, a chart off the page
        function drawSliding(): boolean{
            const g  = glide;
            const lo = scaleX.min;
            const hi = g?.newest ?? NaN;
            const at = scaleX.max;

            if( g === undefined || scaleX.layer === false || lo === undefined || at === undefined || !glides( g ) || at !== g.shown ) return false;

            // x has room to slide: up to the newest point, not absurdly far
            if( !( lo < at && at <= hi && hi - lo <= 3 * ( at - lo ) ) ) return false;

            if( scaleX.ori != 'horizontal' || scaleX.dir != 1 || dataLen == 0 || !inView || !root.isConnected ) return false;

            if( hooks.draw?.length || hooks.drawClear?.length || hooks.drawSeries?.length || hooks.drawAxes?.length || drawOrder[0] !== drawAxesGrid ) return false;

            if( 1 < countXAxes() ) return false;

            // none, or one with no room for a tick: the series alone slide
            const xAxis = slidingX !== undefined && slidingX._found[1] != 0 ? slidingX : undefined;

            drawPart = STILL;
            drawAxesGrid();

            const wid    = plotWid;
            const widCss = plotWidCss;
            const last   = i1;
            const splits = xAxis?._splits;
            const ticks  = xAxis?._tickVals;
            const lines  = xAxis?._lines;
            const k      = ( hi - lo ) / ( at - lo );

            // user code runs below (formatters, splits, path builders): the chart must get its window back if it throws
            try{
                sliding    = true;
                drawnEdge  = at;
                drawnWidth = at - lo;
                drawnHi    = hi;

                // for the layers, the window runs on to the newest point at the same px per x unit
                scaleX.max  = scaleX._max = hi;
                plotWid     = self.bbox.width = wid * k;
                plotWidCss  = widCss * k;
                i1          = dataLen - 1;

                for( let i = 0; i < series.length; i++ ) series[i].idxs[1] = i1;

                boundsClips.clear();
                resetYSeries( false );

                if( xAxis !== undefined ){
                    const incr = xAxis._found[0], space = xAxis._found[1];
                    const ai   = axes.indexOf( xAxis );

                    xAxis._splits = xAxis._tickVals = xAxis.splits( self, ai, lo, hi, incr, space, false, xAxis._wideBuf );

                    const values = xAxis.values( self, xAxis.filter( self, xAxis._tickVals, ai, space, incr, xAxis._filtered ), ai, space, incr, xAxis._wideFmt );

                    syncLines( values, xAxis._wideSplit, xAxis._wideLines );
                    xAxis._lines = xAxis._wideLines;
                }

                const left = Math.floor( plotLft );
                const top  = Math.floor( plotTop );

                gridLayer ??= new Layer( wrap, over );
                ctx = gridLayer.open( left - EDGE_ROOM, top - EDGE_ROOM, Math.ceil( wid ) + 2 * EDGE_ROOM, Math.ceil( plotHgt ) + 2 * EDGE_ROOM, Math.ceil( wid * k ) + 2 * EDGE_ROOM, pxRatio );
                resetCtxState();
                drawPart = SLIDE_GRID;
                drawAxesGrid();
                drawSeries();

                if( xAxis !== undefined && 0 < xAxis._size ){
                    const room = Math.ceil( LABEL_ROOM * pxRatio );
                    const from = Math.floor( ( xAxis._pos - ( xAxis._side + 1 & 2 ? 0 : xAxis._size ) ) * pxRatio );
                    const size = Math.ceil( xAxis._size * pxRatio );

                    axisLayer ??= new Layer( wrap, over );
                    ctx = axisLayer.open( left - room, from, Math.ceil( wid ) + 2 * room, size, Math.ceil( wid * k ) + 2 * room, pxRatio );
                    resetCtxState();
                    drawPart = SLIDE_AXIS;
                    drawAxesGrid();
                }else
                    axisLayer?.hide();
            }finally{
                ctx      = mainCtx;
                drawPart = ALL_PARTS;
                resetCtxState();

                scaleX.max  = scaleX._max = at;
                plotWid     = self.bbox.width = wid;
                plotWidCss  = widCss;
                i1          = last;

                for( let i = 0; i < series.length; i++ ) series[i].idxs[1] = i1;

                if( xAxis !== undefined ){
                    xAxis._splits   = splits!;
                    xAxis._tickVals = ticks!;
                    xAxis._lines    = lines!;
                }

                // cached paths are in the layers' geometry
                boundsClips.clear();
                resetYSeries( false );
            }

            return true;
        }

        // moves x to [lo, edge] by shifting the drawn layers; false where the frame has to be drawn again
        function slide( lo: number, edge: number ): boolean{
            if( !sliding || queuedCommit || queuedDraw || scaleX.layer === false || !( edge <= drawnHi ) || abs( edge - lo - drawnWidth ) > 1e-4 * drawnWidth ) return false;

            scaleX.min = scaleX._min = lo;
            scaleX.max = scaleX._max = edge;

            i0 = closestIdxRing( lo, data0 );
            i1 = closestIdxRing( edge, data0 );

            if( 1 < i1 - i0 ){
                if( data0[i0 + head & mask] < lo ) i0++;
                if( edge < data0[i1 + head & mask] ) i1--;
            }

            for( let i = 0; i < series.length; i++ ){
                series[i].idxs[0] = i0;
                series[i].idxs[1] = i1;
            }

            const dx = ( edge - drawnEdge ) / drawnWidth * plotWidCss;

            gridLayer?.slide( dx );
            axisLayer?.slide( dx );
            fire( "setScale", xScaleKey );

            // the points under a resting cursor move with the data
            if( showCursor && 0 <= cursor.left ){
                updateCursor( false, true );

                if( FEAT_LEGEND && legend.show && legend.live ) setLegend();
            }

            return true;
        }

        // rebuild (default): data or options were changed in place - re-index, re-range, re-layout, rebuild paths;
        // otherwise just repaint
        self.redraw = ( rebuild = true ) => {
            paintEpoch++;

            if( rebuild ){
                if( FEAT_PATHS_SCATTER && scatter ) countXY();

                dataWritten();
                shouldConvergeSize = true;
                // the hovered values may have changed under an unmoved cursor
                shouldSetCursor ||= !!showCursor && 0 <= cursor.left;
                shouldSetLegend = true;
                setScale( xScaleKey, scaleX.min, scaleX.max );
            }else
                commit();
        };

        // requests a range for an independent scale on the next commit; undefined limits re-range it from data
        function setScale( key: string, min: number | undefined, max: number | undefined ){
            const sc = scales[key];

            if( sc.from !== undefined ) return;

            if( dataLen == 0 ){
                const r  = sc._range;
                r[0]     = min ?? NaN;
                r[1]     = max ?? NaN;
                const mm = sc.range( self, r, key );
                min      = bound( mm[0] ?? NaN );
                max      = bound( mm[1] ?? NaN );
            }

            if( min !== undefined && max !== undefined && max < min ){
                const t = min;
                min     = max;
                max     = t;
            }

            // a NaN/Infinity limit would poison every derived position
            if( min !== undefined && !isFinite( min ) || max !== undefined && !isFinite( max ) ) return;

            // a span of no more than an ulp of the limits has no positions to draw at
            if( 1 < dataLen && min !== undefined && max !== undefined && max - min <= ( abs( min ) + abs( max ) ) * Number.EPSILON ) return;

            // ordinal x ranges over logical indices; snap to whole ones
            if( key == xScaleKey && sc.distr == 'ordinal' && 0 < dataLen && min !== undefined && max !== undefined ){
                if( dataPending ) syncOrdX();

                min = closestIdxRing( min, data0 );
                max = closestIdxRing( max, data0 );

                if( min == max ) max++;
            }

            const req = pendScales[key] = scaleReqs[key] ??= new Extent();

            req.min = min ?? NaN;
            req.max = max ?? NaN;

            shouldSetScales = true;
            commit();
        }

        // Public setScale: an explicit x range picks the follow mode from where the view ends up
        // (no limits re-fit x to all data); an explicit range on any other scale pins it against
        // auto-ranging until it's reset without limits or by a double-click.
        // x placed from outside the chart's own following (the app, or a synced chart's gesture): no limits fit all data
        function setXRange( min: number | undefined, max: number | undefined ){
            // a range setScale would reject changes nothing, the follow mode included
            if( min !== undefined && !isFinite( min ) || max !== undefined && !isFinite( max ) ) return;

            held     = false;
            userSetX = true;

            if( min === undefined && max === undefined ){
                setFollow( 'auto' );
                autoScaleX();
            }else{
                setScale( xScaleKey, min, max );
                setFollow( followFor( min, max ) );
            }
        }

        self.setScale = ( key: string, opts: { min: number | undefined, max: number | undefined } ) => {
            if( key == xScaleKey ){
                // an app that drives x isn't fought
                stopGliding();
                setXRange( opts.min, opts.max );
            }else{
                scales[key]._pin = opts.min !== undefined;
                setScale( key, opts.min, opts.max );
            }
        };

        // the crosshair lines, if shown: along x / y, and on screen vertical / horizontal
        const xCursor = showCursor && cursor.x ? placeDiv( CURSOR_X, over ) : undefined;
        const yCursor = showCursor && cursor.y ? placeDiv( CURSOR_Y, over ) : undefined;
        const vCursor = scaleX.ori == 'horizontal' ? xCursor : yCursor;
        const hCursor = scaleX.ori == 'horizontal' ? yCursor : xCursor;

        if( showCursor ){
            ptrLeft = cursor.left;
            ptrTop  = cursor.top;
        }

        // the legend row of series i after a show toggle; a hidden series' hover point goes off the plot
        function toggleDOM( i: number ){
            const show = series[i].show;
            const row  = legendRows[i];

            if( row !== undefined ) show ? remClass( row, OFF ) : addClass( row, OFF );

            if( show || !showCursor ) return;

            const pt = cursorPts[cursorOnePt ? 0 : i];

            pt !== undefined && elPoint( pt, -10, -10, plotWidCss, plotHgtCss );
        }

        function setSeries( i: number | undefined, opts: SeriesChange, _fire?: boolean, _pub?: boolean ){
            if( opts.focus !== undefined ) setFocus( i );

            if( opts.show !== undefined ) paintEpoch++;

            if( opts.show !== undefined ){
                // one series, or all of them for i === undefined
                const last = i ?? series.length - 1;

                for( let si = max( 1, i ?? 1 ); si <= last; si++ ){
                    const s = series[si];

                    s.show = opts.show;
                    FEAT_LEGEND && toggleDOM( si );

                    if( s.xy !== undefined ) setScale( xScaleKey, undefined, undefined );

                    setScale( s.scale, undefined, undefined );
                }

                commit();
            }

            _fire !== false && fire( "setSeries", i, opts );

            _pub && pubSync( "setSeries", self, 0, 0, 0, 0, i, opts );
        }

        self.setSeries = setSeries;

        // a band in runtime form, in its own object (the caller's options stay as given)
        function toBand( b: uPlot.Band ): uPlot.Band.Resolved{
            return { series: b.series, fill: fnOrSelf( b.fill || undefined ), dir: b.dir ?? -1, _fill: undefined, _high: undefined, _paintAt: -1, _paintX: -1 };
        }

        // bands shape the fills and clips of their series: paths rebuild on the next commit
        self.setBands = list => {
            bands.length = 0;

            for( const b of list ) bands.push( toBand( b ) );

            paintEpoch++;
            resetYSeries( false );
            commit();
        };

        function setAlpha( i: number, value: number ){
            series[i].alpha = value;

            if( showCursor && cursorPts[i] !== undefined ) cursorPts[i].style.opacity = String( value );

            const row = legendRows[i];

            if( FEAT_LEGEND && row !== undefined ) row.style.opacity = String( value );
        }

        // the series nearest the cursor (y px) on the last cursor update, and the focused one
        let closestDist: number;
        let closestSeries: number | undefined;
        let focusedSeries: number | undefined;
        const FOCUS_TRUE = { focus: true };

        function setFocus( i: number | undefined ){
            if( i == focusedSeries ) return;

            const dims = focus.alpha != 1;

            for( let si = scatter ? 1 : 0; si < series.length; si++ ){
                const focused = i === undefined || si == 0 || si == i;

                series[si]._focus = i === undefined ? undefined : focused;

                dims && setAlpha( si, focused ? 1 : focus.alpha );
            }

            focusedSeries = i;
            paintEpoch++;
            dims && commit();
        }

        // legend interaction, delegated: click toggles (ctrl/meta-click isolates), hover focuses
        if( showLegend ){
            // the series whose legend label (th) the event is in, else -1
            const rowIdx = ( e: Event ) => {
                const t = e.target;

                if( !isElement( t ) || t.closest( "th" ) === null ) return -1;

                const row = t.closest( "." + LEGEND_SERIES );
                const i   = isElement( row ) ? legendRows.indexOf( row ) : -1;

                return 0 < i ? i : -1;
            };

            listen( "click", legendTable, e => {
                const si = rowIdx( e );

                if( si < 0 ) return;

                setCursorEvent( e );

                if( ( e.ctrlKey || e.metaKey ) != legend.isolate ){
                    // isolate this series if any other is shown, else show all
                    let isolate = false;

                    for( let i = 1; i < series.length; i++ ) isolate ||= i != si && !!series[i].show;

                    for( let i = 1; i < series.length; i++ ) setSeries( i, { show: !isolate || i == si }, true, syncOpts.setSeries );
                }else
                    setSeries( si, { show: !series[si].show }, true, syncOpts.setSeries );
            } );

            if( cursorFocus ){
                listen( "mouseover", legendTable, e => {
                    const si = rowIdx( e );

                    if( si <= 0 || si == focusedSeries ) return;

                    setCursorEvent( e );
                    setSeries( si, FOCUS_TRUE, true, syncOpts.setSeries );
                } );

                listen( mouseleave, legendTable, e => {
                    setCursorEvent( e );
                    if( focusedSeries !== undefined ) setSeries( undefined, FOCUS_TRUE, true, syncOpts.setSeries );
                } );
            }
        }

        function posToVal( pos: number, scale: string, can?: boolean ){
            const sc  = scales[scale];
            const dim = sc.ori == 'horizontal' ? plotWidCss : plotHgtCss;

            if( scale == xScaleKey ) xRead = true;

            if( can ) pos = pos / pxRatio - ( sc.ori == 'horizontal' ? plotLftCss : plotTopCss );

            // vertical scales grow upwards; dir -1 flips
            if( sc.ori == 'vertical' ) pos = dim - pos;
            if( sc.dir == -1 ) pos = dim - pos;

            return untransform( sc, sc._min + ( sc._max - sc._min ) * ( pos / dim ) );
        }

        // scale-space (_min/_max units) → value
        function untransform( sc: uPlot.Scale.Resolved, sv: number ){
            return sc.distr == 'log' ? pow( 10, sv ) :
                   sc.distr == 'asinh' ? sinh( sv, sc.asinh ) :
                   sc.distr == 'custom' ? sc.bwd( sv ) :
                   sv;
        }

        self.valToIdx = val => closestIdxRing( val, data0 );
        self.posToIdx = ( pos, can ) => closestIdxRing( posToVal( pos, xScaleKey, can ), data0, i0, i1 );
        self.posToVal = posToVal;
        self.valToPos = ( val, scale, can ) => {
            const sc = scales[scale];

            if( scale == xScaleKey ) xRead = true;

            return sc.ori == 'horizontal' ?
                   getHPos( val, sc, can ? plotWid : plotWidCss, can ? plotLft : 0 ) :
                   getVPos( val, sc, can ? plotHgt : plotHgtCss, can ? plotTop : 0 );
        };

        self.setCursor = ( opts: { left: number, top: number }, _fire?: boolean, _pub?: boolean ) => {
            ptrLeft = opts.left;
            ptrTop  = opts.top;
            updateCursor( false, _fire, _pub );
        };

        // writes legend.values into the legend cells (text nodes are written only when their value changes)
        function syncLegend(){
            if( !showLegend || !legend.live ) return;

            for( let i = scatter ? 1 : 0; i < series.length; i++ ){
                if( i == 0 && multiValLegend ) continue;

                const vals  = legend.values[i];
                const cells = legendCells[i];

                for( let j = 0; j < cells.length; j++ ){
                    const cell = cells[j];
                    const val  = vals[j];
                    const v    = val === undefined ? LEGEND_DISP : String( val );

                    if( cell.shown !== v ) cell.node.nodeValue = cell.shown = v;
                }
            }
        }

        function setLegend( opts?: { idx?: number | undefined; idxs?: ( number | undefined )[] }, _fire?: boolean ){
            if( opts !== undefined ){
                if( opts.idxs )
                    for( let si = 0; si < opts.idxs.length; si++ ) activeIdxs[si] = opts.idxs[si];
                else if( !isUndef( opts.idx ) )
                    activeIdxs.fill( opts.idx );

                legend.idx = activeIdxs[0];
            }

            if( showLegend && legend.live ){
                for( let si = 0; si < series.length; si++ )
                    if( 0 < si || !scatter && !multiValLegend ) setLegendValues( si, activeIdxs[si] );

                syncLegend();
            }

            shouldSetLegend = false;
            _fire !== false && fire( "setLegend" );
        }

        self.setLegend = setLegend;

        // each series keeps its own array of cells across cursor moves
        function setLegendValues( sidx: number, idx: number | undefined ){
            const s    = series[sidx];
            const vals = legend.values[sidx];

            if( multiValLegend ){
                vals.fill( undefined );
                s.values?.( self, sidx, idx, vals );
            }else
                vals[0] = idx === undefined ? undefined : s.value( self, asData( yData( sidx )[head + idx & mask], s.gapValue ), sidx, idx );
        }

        // hover point pi showing series si's point at css (x, y) along the x / y scales
        function placePoint( pi: number, si: number, x: number, y: number ){
            const pt = cursorPts[pi];

            if( pt === undefined ) return;

            const bbox = points.bbox?.( self, si );
            const size = bbox ? 0 : points.size( self, si );
            const lft  = bbox ? bbox.left : scaleX.ori == 'horizontal' ? x : y;
            const top  = bbox ? bbox.top : scaleX.ori == 'horizontal' ? y : x;

            cursorPtsLft[pi] = lft;
            cursorPtsTop[pi] = top;

            elSize( pt, bbox ? bbox.width : size, bbox ? bbox.height : size, bbox === undefined );
            elColor( pt, points.fill( self, si ), points.stroke( self, si ) );
            elPoint( pt, ceil( lft ), ceil( top ), plotWidCss, plotHgtCss );
        }

        function hidePoint( pi: number ){
            const pt = cursorPts[pi];

            if( pt === undefined ) return;

            cursorPtsLft[pi] = cursorPtsTop[pi] = -10;

            elSize( pt, 0, 0, true );
            elColor( pt, '', '' );
            elPoint( pt, -10, -10, plotWidCss, plotHgtCss );
        }

        // the focus change the last cursor update calls for: a series, undefined to clear focus, false for none
        function nextFocus(): number | undefined | false{
            return focusedSeries === undefined ? ( closestDist <= focus.prox ? closestSeries : false ) :
                   focus.prox < closestDist ? undefined :
                   closestSeries != focusedSeries ? closestSeries :
                   false;
        }

        // the nearest series' hover point (css px along x / y), for a single shared hover point
        let closestX = 0;
        let closestY = 0;

        // places the crosshair at the pointer, finds each series' hovered point, moves the hover points, updates focus
        // and the legend
        // synced: the pointer came from the sync group
        function updateCursor( synced: boolean, _fire?: boolean, _pub?: boolean ){
            syncPending = false;

            const moved = cursor.move( self, ptrLeft, ptrTop );

            ptrLeft = cursor.left = moved[0];
            ptrTop  = cursor.top = moved[1];

            if( showCursor ){
                vCursor && elTrans( vCursor, round( ptrLeft ), 0, plotWidCss, plotHgtCss );
                hCursor && elTrans( hCursor, 0, round( ptrTop ), plotWidCss, plotHgtCss );
            }

            const xDim = scaleX.ori == 'horizontal' ? plotWidCss : plotHgtCss;
            const yDim = scaleX.ori == 'horizontal' ? plotHgtCss : plotWidCss;
            let idx: number | undefined = undefined;

            closestDist   = inf;
            closestSeries = undefined;

            if( ptrLeft < 0 || dataLen == 0 || !scatter && i1 < i0 ){
                cursor.idx = undefined;

                for( const pt of cursorPts ) if( pt !== undefined ) elPoint( pt, -10, -10, plotWidCss, plotHgtCss );

                if( cursorFocus ) setSeries( undefined, FOCUS_TRUE, true, !synced && syncOpts.setSeries );

                if( FEAT_LEGEND && legend.live ){
                    activeIdxs.fill( undefined );
                    shouldSetLegend = true;
                }
            }else{
                // scatter charts have no shared x: no x value or index for dataIdx
                let valAtPosX: number | undefined;
                let xPos = 0;

                if( !scatter ){
                    valAtPosX = posToVal( scaleX.ori == 'horizontal' ? ptrLeft : ptrTop, xScaleKey );
                    idx       = cursor.idx = closestIdxRing( valAtPosX, data0, i0, i1 );
                    xPos      = valToPosX( data0[head + idx & mask], scaleX, xDim, 0 );
                }

                const ptrY = scaleX.ori == 'horizontal' ? ptrTop : ptrLeft;

                for( let i = scatter ? 1 : 0; i < series.length; i++ ){
                    const s    = series[i];
                    const ys   = yData( i );
                    const prev = activeIdxs[i];
                    const di   = cursor.dataIdx( self, i, idx, valAtPosX );
                    const yVal = di === undefined ? undefined : ys[head + di & mask];

                    shouldSetLegend ||= di != prev || yVal != ( prev === undefined ? undefined : ys[head + prev & mask] );
                    activeIdxs[i]   = di;

                    if( i == 0 || !s.show ) continue;

                    const x = di === undefined ? -10 : di == idx ? xPos : valToPosX( xData( i )[head + di & mask] as number, scaleX, xDim, 0 );
                    const y = hasValue( yVal, s.gapValue ) ? valToPosY( yVal, scales[s.scale], yDim, 0 ) : -10;

                    if( cursorFocus && di !== undefined && hasValue( yVal, s.gapValue ) ){
                        const dist = abs( focus.dist( self, i, di, y, ptrY ) );

                        if( dist < closestDist ){
                            closestDist   = dist;
                            closestSeries = i;
                            closestX      = x;
                            closestY      = y;
                        }
                    }

                    if( !cursorOnePt && shouldSetLegend ) placePoint( i, i, x, y );
                }

                if( cursorOnePt && ( shouldSetLegend || nextFocus() !== false ) )
                    if( closestSeries !== undefined && closestDist <= focus.prox )
                        placePoint( 0, closestSeries, closestX, closestY );
                    else
                        hidePoint( 0 );
            }

            if( !synced ){
                if( _pub ) pubSync( mousemove, self, ptrLeft, ptrTop, plotWidCss, plotHgtCss, idx );

                if( cursorFocus ){
                    const next = nextFocus();

                    if( next !== false ) setSeries( next, FOCUS_TRUE, true, _pub && syncOpts.setSeries );
                }
            }

            if( shouldSetLegend ){
                legend.idx = idx;
                setLegend();
            }

            _fire !== false && fire( "setCursor" );
        }

        let rect: DOMRect | undefined = undefined;

        self._rect = () => rect ?? measureRect();

        // re-measures the plot's client rect now, or on next use (defer)
        function syncRect( defer = false ){
            if( defer )
                rect = undefined;
            else
                measureRect();
        }

        function measureRect(){
            const r = rect = over.getBoundingClientRect();

            fire( "syncRect", r );

            return r;
        }

        // Direct manipulation (Pointer Events: mouse, pen & touch share one path)
        //   1 pointer drag  → pan x & y
        //   2 pointers      → pinch: zoom x around the centroid (y too on vertical / scatter charts) + pan
        //   wheel           → zoom x around the cursor
        //   dblclick / double-tap → reset all scales to auto
        // Handlers only record input; one animation frame applies it - scales + cursor in a single batch.
        // Scales the user moved (any non-x) get pinned so they stop auto-ranging until reset.

        // pointers down on .u-over, in press order: ids and css px positions (only the first two steer)
        const ptrIds: number[] = [];
        const ptrX: number[]   = [];
        const ptrY: number[]   = [];

        // the gesture's start: centroid, pinch distance, and the independent scales' transformed (_min/_max) ranges,
        // so pan & zoom stay linear on log/asinh/custom scales
        let gestureOn        = false;
        let gestureX         = 0;
        let gestureY         = 0;
        let gestureDist      = 0;
        const gestureKeys: string[]              = [];
        const gestureMin: Record<string, number> = {};
        const gestureMax: Record<string, number> = {};

        let gestureMoved     = false;
        let followBefore: uPlot.FollowMode = follow;
        let wheelFactor      = 1;
        let wheelX           = 0;
        let wheelY           = 0;
        let queuedInput      = 0;
        let lastTap          = 0;
        let gestureStartXMin: number | undefined = undefined;

        // centroid of the steering pointers (centerX/centerY); returns how many there are
        let centerX = 0;
        let centerY = 0;

        function center(){
            const n = min( ptrIds.length, 2 );

            centerX = n == 2 ? ( ptrX[0] + ptrX[1] ) / 2 : ptrX[0];
            centerY = n == 2 ? ( ptrY[0] + ptrY[1] ) / 2 : ptrY[0];

            return n;
        }

        function pinchDist(){
            return ptrIds.length < 2 ? 0 : sqrt( ( ptrX[0] - ptrX[1] ) ** 2 + ( ptrY[0] - ptrY[1] ) ** 2 );
        }

        // (re)starts from the current pointer set, so adding or lifting a finger never makes the view jump
        function startGesture(){
            gestureOn = ptrIds.length > 0;

            if( !gestureOn ) return;

            center();

            gestureX    = centerX;
            gestureY    = centerY;
            gestureDist = pinchDist();

            gestureKeys.length = 0;

            for( const k in scales ){
                const sc = scales[k];

                if( sc.from !== undefined || sc.min === undefined || ( k != xScaleKey && !sc.hold ) ) continue;

                gestureKeys.push( k );
                gestureMin[k] = sc._min;
                gestureMax[k] = sc._max;
            }
        }

        // event position in css px within .u-over, into evX/evY
        let evX = 0;
        let evY = 0;

        function localPos( e: MouseEvent ){
            const r = rect ?? measureRect();

            evX = e.clientX - r.left;
            evY = e.clientY - r.top;
        }

        function queueInput(){
            if( !queuedInput ) queuedInput = requestAnimationFrame( applyInput );
        }

        // fraction along scale k's axis at css pos
        function axisPct( sc: uPlot.Scale.Resolved, pos: number ){
            const pct = pos / ( sc.ori == 'horizontal' ? plotWidCss : plotHgtCss );

            return ( sc.ori == 'vertical' ) != ( sc.dir == -1 ) ? 1 - pct : pct;
        }

        // re-ranges scale k from transformed range [min0, max0] so the value under css pos0 lands under pos1,
        // with the span multiplied by factor
        function moveScale( k: string, min0: number, max0: number, pos0: number, pos1: number, factor: number ){
            const sc      = scales[k];
            const span    = max0 - min0;
            const newSpan = span * factor;
            const lo      = min0 + axisPct( sc, pos0 ) * span - axisPct( sc, pos1 ) * newSpan;

            setScale( k, untransform( sc, lo ), untransform( sc, lo + newSpan ) );
        }

        // pinch & wheel zoom y only where it's the "other" horizontal-ish dimension
        const zoomsY = scatter || scaleX.ori == 'vertical';

        // one frame of recorded input, applied inside batch()
        function applyScaleInput(){
            if( gestureOn ){
                const n      = center();
                const dist   = pinchDist();
                const factor = n == 2 && gestureDist > 0 && dist > 0 ? gestureDist / dist : 1;

                for( let i = 0; i < gestureKeys.length; i++ ){
                    const k  = gestureKeys[i];
                    const hz = scales[k].ori == 'horizontal';

                    moveScale( k, gestureMin[k], gestureMax[k], hz ? gestureX : gestureY, hz ? centerX : centerY, k == xScaleKey || zoomsY ? factor : 1 );
                }

                held         = true;
                gestureMoved = true;
            }

            if( wheelFactor == 1 ) return;

            for( const k in scales ){
                const sc = scales[k];

                if( sc.from !== undefined || sc.min === undefined || ( k != xScaleKey && !( zoomsY && sc.hold ) ) ) continue;

                const pos = sc.ori == 'horizontal' ? wheelX : wheelY;

                moveScale( k, sc._min, sc._max, pos, pos, wheelFactor );
            }

            // hold y while x zooms, otherwise it re-fits to every new window and bounces
            held        = true;
            wheelFactor = 1;

            // before this batch commits, so its setScale hooks see the mode
            const req = pendScales[xScaleKey];

            if( !gestureOn && req !== undefined ) setFollow( followFor( bound( req.min ), bound( req.max ) ) );
        }

        function applyInput(){
            queuedInput = 0;

            if( destroyed ) return;

            gestureOn &&= ptrIds.length > 0;

            if( gestureOn || wheelFactor != 1 ){
                const wasGesture = gestureOn;

                shouldSetCursor = true;

                batch( applyScaleInput );

                if( !wasGesture ) setFollow( followFor( scaleX.min, scaleX.max ) );

                pubSync( mousemove, self, ptrLeft, ptrTop, plotWidCss, plotHgtCss, cursor.idx ?? undefined );

                // the group follows the user's pan / zoom (cursor.sync.x)
                if( syncOpts.x && scaleX.min !== undefined && scaleX.max !== undefined ) pubSync( xrange, self, scaleX.min, scaleX.max, 0, 0, undefined );
            }else
                updateCursor( false, true, true );
        }

        function resetScales(){
            setFollow( 'auto' );
            held   = false;

            for( const k in scales ){
                const sc = scales[k];
                sc._pin  = false;
                if( k != xScaleKey ) sc.min = sc.max = undefined;
            }

            autoScaleX();
            shouldSetScales = true;
            commit();
        }

        listen( "pointerdown", over, e => {
            if( e.button != 0 ) return;

            e.preventDefault(); // no compat mouse events, no text selection

            // keeps the drag alive outside the plot; throws for synthetic / already-released pointers
            try{ over.setPointerCapture( e.pointerId ); }catch{}

            localPos( e );

            // a primary pointer starts afresh: anything still listed lost its release (the chart left the DOM mid-drag)
            if( e.isPrimary ) ptrIds.length = ptrX.length = ptrY.length = 0;

            ptrIds.push( e.pointerId );
            ptrX.push( evX );
            ptrY.push( evY );

            if( ptrIds.length == 1 ){
                gestureMoved     = false;
                followBefore     = follow;
                gestureStartXMin = scaleX.min ?? undefined;
                ptrLeft          = evX;
                ptrTop           = evY;
            }

            setFollow( 'none' ); // don't let streaming fight the user's hand
            startGesture();
        }, false );

        listen( "pointermove", over, e => {
            const pi = ptrIds.indexOf( e.pointerId );

            if( pi < 0 && ptrIds.length > 0 ) return; // a stray hover during someone else's gesture

            // a mouse / pen button can go up without a pointerup: out of the DOM, or with another button still held
            if( pi >= 0 && ( e.pointerType == "mouse" || e.pointerType == "pen" ) && !( e.buttons & 1 ) ){
                onPointerUp( e );
                return;
            }

            localPos( e );

            if( pi >= 0 ){
                ptrX[pi] = evX;
                ptrY[pi] = evY;
            }

            if( ptrIds.length <= 1 ){
                ptrLeft = evX;
                ptrTop  = evY;
            }

            queueInput();
        } );

        function onPointerUp( e: PointerEvent ){
            if( ptrIds.indexOf( e.pointerId ) < 0 ) return;

            // land the pending frame while this pointer still counts (down/move/up can share a frame)
            if( queuedInput ){
                cancelAnimationFrame( queuedInput );
                applyInput();
            }

            const pi = ptrIds.indexOf( e.pointerId );

            ptrIds.splice( pi, 1 );
            ptrX.splice( pi, 1 );
            ptrY.splice( pi, 1 );

            startGesture();

            if( gestureOn ) return;

            gestureStartXMin = undefined;

            if( gestureMoved )
                setFollow( followFor( scaleX.min, scaleX.max ) );
            else{
                setFollow( followBefore );

                // double-tap (mouse gets a native dblclick)
                if( e.type == "pointerup" && e.pointerType != "mouse" )
                    if( e.timeStamp - lastTap < 300 ){
                        lastTap = 0;
                        resetScales();
                        pubSync( dblclick, self, ptrLeft, ptrTop, plotWidCss, plotHgtCss, undefined );
                    }else
                        lastTap = e.timeStamp;
            }
        }

        listen( "pointerup", over, onPointerUp );
        listen( "pointercancel", over, onPointerUp );

        listen( "pointerleave", over, () => {
            if( ptrIds.length != 0 ) return;

            ptrLeft = ptrTop = -10;
            queueInput();
        } );

        // the cached rect only refreshes on window resize/scroll; layout moves that fire neither
        // (panels docked, transforms, scrolled ancestors) would offset the cursor, so re-measure on entry
        listen( "pointerenter", over, () => syncRect( true ) );

        listen( "wheel", over, e => {
            e.preventDefault();

            localPos( e );

            ptrLeft = wheelX = evX;
            ptrTop  = wheelY = evY;

            // line/page deltas → px; ~10% per 100px wheel notch, proportional for trackpads
            const px = e.deltaY * ( e.deltaMode == 1 ? 33 : e.deltaMode == 2 ? plotHgtCss : 1 );

            wheelFactor *= Math.exp( px * 0.001 );

            queueInput();
        }, false );

        listen( dblclick, over, () => {
            resetScales();
            pubSync( dblclick, self, ptrLeft, ptrTop, plotWidCss, plotHgtCss, undefined );
        } );

        // follow device pixel ratio changes, unless the ratio was fixed via opts
        if( opts.pxRatio === undefined && win !== undefined ) listen( dppxchange, win, () => setPxRatio() );
        listen( "contextrestored", can, restoreCanvas );

        // paged loading: when the view extends past a buffer edge, size the fetch via loadStrategy and call onLoadRange.
        // Gestures stay live while a fetch is in flight; only edge detection is gated on `loading`.
        let loading: false | 'past' | 'future' = false;
        let edgeCheckQueued                    = false;

        // x-scale velocity (units/sec) over the last ~150ms, read by the strategies; samples (time, x min) in a ring
        const VEL_WINDOW_MS = 150;
        const VEL_CAP       = 64;
        let velT: Float64Array | undefined;
        let velX: Float64Array | undefined;
        let velFirst        = 0;
        let velCount        = 0;
        let velocity        = 0;

        function trackLoadEdge( key: string ){
            if( key != xScaleKey || !opts.onLoadRange ) return;

            const sx = scaleX.min;

            if( sx !== undefined ){
                const t = performance.now();

                velT ??= new Float64Array( VEL_CAP );
                velX ??= new Float64Array( VEL_CAP );

                if( velCount == VEL_CAP ){
                    velFirst = ( velFirst + 1 ) % VEL_CAP;
                    velCount--;
                }

                const w = ( velFirst + velCount++ ) % VEL_CAP;

                velT[w] = t;
                velX[w] = sx;

                while( t - velT[velFirst] > VEL_WINDOW_MS ){
                    velFirst = ( velFirst + 1 ) % VEL_CAP;
                    velCount--;
                }

                const dt = ( t - velT[velFirst] ) / 1000;

                velocity = dt > 0 ? ( sx - velX[velFirst] ) / dt : 0;
            }

            if( edgeCheckQueued || loading ) return;

            edgeCheckQueued = true;
            queueMicrotask( checkLoadEdge );
        }

        function checkLoadEdge(){
            edgeCheckQueued = false;

            const onLoad = opts.onLoadRange;
            const xMin   = scaleX.min;
            const xMax   = scaleX.max;

            if( destroyed || onLoad === undefined || loading || dataLen == 0 || xMin === undefined || xMax === undefined || xMax <= xMin ) return;

            const span   = xMax - xMin;
            const bufMin = data0[head & mask];
            const bufMax = data0[head + dataLen - 1 & mask];
            // 1% tolerance: float drift at an integer-aligned buffer edge mustn't re-fire
            const side   = xMin < bufMin - span * 0.01 ? 'past' : xMax > bufMax + span * 0.01 ? 'future' : undefined;

            if( side === undefined ) return;

            const range = loadRange( opts.loadStrategy ?? 'auto', {
                side, viewMin: xMin, viewMax: xMax, bufMin, bufMax, visibleSpan: span, velocity,
                gestureSpan: gestureStartXMin === undefined ? 0 : xMin - gestureStartXMin,
            } );

            if( range !== undefined ) load( onLoad, side, range );
        }

        // the range to fetch: the gap up to the offending view edge plus the strategy's prefetch, capped at 8 views
        // so a wild fling doesn't request an enormous range
        function loadRange( strategy: uPlot.LoadStrategy, c: uPlot.LoadStrategyContext ){
            if( typeof strategy == 'function' ) return strategy( c );

            const gap   = c.side == 'past' ? c.bufMin - c.viewMin : c.viewMax - c.bufMax;
            const byVel = abs( c.velocity ) * 1.5;
            const byGst = abs( c.gestureSpan ) * 2;
            const extra = strategy == 'gap' ? 0 :
                          strategy == 'viewport' ? c.visibleSpan :
                          strategy == 'velocity' ? byVel :
                          strategy == 'gesture' ? byGst :
                          max( c.visibleSpan, byVel, byGst );
            const total = clamp( gap + extra, gap, c.visibleSpan * 8 );

            return c.side == 'past' ? { from: c.bufMin, to: c.bufMin - total } : { from: c.bufMax, to: c.bufMax + total };
        }

        async function load( onLoad: NonNullable<uPlot.Options['onLoadRange']>, side: 'past' | 'future', range: { from: number, to: number } ){
            // a load that didn't grow the buffer (the server had nothing) doesn't re-check the edge: that would loop
            // forever on a view a float-fraction past a boundary the server can't fill
            const headBefore = head;
            const lenBefore  = dataLen;

            loading = self.loading = side;

            try{
                await onLoad( range );
            }finally{
                loading = self.loading = false;

                if( head !== headBefore || dataLen !== lenBefore ) queueMicrotask( checkLoadEdge );
            }
        }

        // events received from the sync group
        const events: Record<string, ( e: undefined, src: uPlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: SeriesChange ) => void> = {
            // leader positions arrive in its css px; rescale to this plot's size. Out of view only the pointer is
            // kept: viewChange applies it
            mousemove( _e: undefined, _src: uPlot, l: number, t: number, w: number, h: number ){
                ptrLeft = l < 0 || w <= 0 ? -10 : l * plotWidCss / w;
                ptrTop  = t < 0 || h <= 0 ? -10 : t * plotHgtCss / h;

                if( !inView && root.isConnected )
                    syncPending = true;
                else
                    updateCursor( true, true );
            },
            dblclick: resetScales,
            // a synced chart's x range after a pan / zoom gesture: (x, y) carry its min and max
            [xrange]( _e: undefined, _src: uPlot, min: number, max: number ){
                if( syncOpts.x ) setXRange( min, max );
            },
            setSeries( _e: undefined, src: uPlot, _x: number, _y: number, _w: number, _h: number, srcIdx: number | undefined, opts?: SeriesChange ){
                const idx = syncOpts.matchSeries( self, src, srcIdx );
                if( idx != -1 && ( idx ?? 0 ) < series.length && opts !== undefined ) setSeries( idx, opts, true, false );
            },
        };

        livePlots.add( self );
        self.syncRect = syncRect;

        // hooks by name, as arrays: the options' first, then the plugins' (which may have none) and uPlot's own
        const hooks: uPlot.Hooks.Arrays = self.hooks = {};

        // the dispatcher's view: every hook is called as fn( self, a1, a2 ), with the arguments fire() checked per hook
        const hookFns = hooks as Partial<Record<HookName, ( ( self: uPlot, a1: unknown, a2: unknown ) => void )[]>>;

        function addHook<K extends HookName>( name: K, fns: HookFn<K> | HookFn<K>[] | undefined ){
            if( fns === undefined ) return;

            const list: HookFn<K>[] = hooks[name] ??= [];

            Array.isArray( fns ) ? list.push( ...fns ) : list.push( fns );
        }

        function addHooks( add: uPlot.Hooks.ArraysOrFuncs | undefined ){
            if( add === undefined ) return;

            for( const name of keysOf( add ) ) addHook( name, add[name] );
        }

        addHooks( opts.hooks );

        for( const p of opts.plugins ?? [] ) addHooks( p.hooks );

        addHook( "setScale", ( _u, key ) => trackLoadEdge( key ) );

        /** Runs hook evName with its arguments (after self), typed per uPlot.Hooks.Defs. */
        function fire<K extends HookName>( evName: K, a1?: HookArgs<K>[0], a2?: HookArgs<K>[1] ){
            callHooks( evName, a1, a2 );
        }

        function callHooks( evName: HookName, a1: unknown, a2: unknown ){
            if( deferHooks ){
                queuedHooks.push( evName );
                queuedArgs.push( a1, a2 );
                return;
            }

            const fns = hookFns[evName];

            if( fns !== undefined ) for( let i = 0; i < fns.length; i++ ) fns[i]( self, a1, a2 );
        }

        const syncOpts = cursor.sync;
        const syncKey  = syncOpts.key;
        const sync    = _sync( syncKey );

        function pubSync( type: string, src: uPlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: SeriesChange ){
            if( syncKey !== undefined && syncOpts.filters.pub( type, src, x, y, w, h, i ) )
                sync.pub( type, src, x, y, w, h, i, opts );
        }

        sync.sub( self );

        function pub( type: string, src: uPlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: SeriesChange ){
            if( syncOpts.filters.sub( type, src, x, y, w, h, i ) )
                events[type]?.( undefined, src, x, y, w, h, i, opts );
        }

        self.pub = pub;

        /** Detaches all listeners, cancels pending frames and removes the chart's DOM. */
        function destroy(){
            if( destroyed ) return;

            destroyed = true;
            listeners.abort();
            cancelDraw();
            queuedInput && cancelAnimationFrame( queuedInput );
            stopGliding();
            sync.unsub( self );
            livePlots.delete( self );
            releaseGeoms();
            offThemeChange( syncTheme );
            nearView.off( root );
            farView.off( root );
            root.remove();
            legendTable.remove();

            // an app may still hold the chart: not its bitmaps. (A canvas moved out of the chart is the app's.)
            hideLayers();
            gpuUnwatch( gpuChanged );
            lineLayer?.hide();
            if( can.parentNode === wrap ) can.width = can.height = 0;
            fire( "destroy" );
        }

        self.destroy = destroy;

        function _init(){
            if( destroyed ) return;

            syncTheme();
            onThemeChange( syncTheme );
            nearView.on( root, viewChange );
            farView.on( root, farChange );

            fire( "init", opts, initData );

            setData( initData || opts.data, { fit: false } );

            const initX = pendScales[xScaleKey];

            if( initX ){
                setScale( xScaleKey, bound( initX.min ), bound( initX.max ) );
                setFollow( 'none' );
            }else
                autoScaleX();

            shouldSetCursor = shouldSetLegend = true;

            _setSize( opts.width, opts.height );
        }

        for( let i = 0; i < seriesOpts.length; i++ ) initSeries( seriesOpts[i], i );
        for( let i = 0; i < axesOpts.length; i++ ) initAxis( axesOpts[i], i );

        paddingCalc( 0 );

        if( typeof targ === 'function' )
            targ( self, _init );
        else{
            targ?.appendChild( root );
            _init();
        }
    }

    /** The root DOM element containing the chart. */
    root!: HTMLElement;

    /** Initialization status: 0 = initializing, 1 = ready. */
    status!: 0 | 1;

    /** Width of the plotting area + axes in CSS pixels. */
    width!: number;

    /** Height of the plotting area + axes in CSS pixels (excludes title & legend height). */
    height!: number;

    /**
     * Canvas 2D rendering context used for plotting area + axes. A chart far out of view releases its canvas (0 × 0):
     * call batch() before reading it.
     */
    ctx!: CanvasRenderingContext2D;

    /** Bounding box coordinates of plotting area in canvas pixels (relative to full canvas w/axes). */
    bbox!: uPlot.BBox;

    /** cached global DOMRect of plotting area in CSS pixels */
    get rect(): DOMRect{
        return this._rect();
    }

    // an accessor on the prototype: one defined per instance turns every chart after the first into a slow dictionary object
    private _rect!: () => DOMRect;

    /** Cursor state and options. */
    cursor!: uPlot.Cursor.Resolved;

    /** Legend state and options. */
    legend!: uPlot.Legend.Resolved;

    /** Series state and options. */
    series!: uPlot.Series.Resolved[];

    /** Scales state and options. */
    scales!: Record<string, uPlot.Scale.Resolved>;

    /** Axes state and options. */
    axes!: uPlot.Axis.Resolved[];

    /** Event hooks, including any added by plugins. */
    hooks!: uPlot.Hooks.Arrays;

    /** Current chart data. */
    data!: uPlot.AlignedData;

    /** The .u-over DOM element for overlays like cursor and selection. */
    over!: HTMLDivElement;

    /** The .u-under DOM element for elements rendered below the plot. */
    under!: HTMLDivElement;

    /** Global device pixel ratio, updated on change. */
    static pxRatio: number = pxRatioGlobal;
    /** Sets the device pixel ratio and updates dependent elements. */
    setPxRatio!: ( pxRatio?: number ) => void;
    /** Converts a value to horizontal position on the canvas. */
    valToPosH!: uPlot.ValToPos;

    /** Converts a value to vertical position on the canvas. */
    valToPosV!: uPlot.ValToPos;

    /** After changing data or options in place: re-index, re-range, re-layout and repaint. `redraw(false)` only repaints. */
    redraw!: ( rebuild?: boolean ) => void;

    /**
     * Applies txn's mutations as one commit and paints synchronously, even out of view (other changes paint on the next
     * animation frame, and only while the chart is in view): use it when the canvas is read right after.
     */
    batch!: ( txn: ( self: uPlot ) => void, deferHooks?: boolean ) => void;

    /** Destroys the chart, removing DOM elements and event listeners. */
    destroy!: () => void;
    /** Publishes an event to synchronized charts. */
    pub!: ( type: string, src: uPlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: SeriesChange ) => void;

    /**
     * Replaces the data: `setData(data)` for plain arrays, `setData(columns, { ring })` for the columns of a `uPlot.Ring`.
     * Fits x to the data unless `fit: false`.
     */
    setData!: ( data: uPlot.AlignedData, opts?: uPlot.SetDataOpts ) => void;

    /**
     * Sets a scale's limits. On x, the view then follows the live tail if it ends there, else stays put;
     * No limits re-fit x to all data (or the newest `scales.x.span`). On other scales explicit limits pin the scale (no auto-ranging)
     * until reset without limits or by a double-click.
     */
    setScale!: ( scaleKey: string, limits: { min: number | undefined; max: number | undefined } ) => void;

    /** Sets the cursor position (relative to plotting area). */
    setCursor!: ( opts: { left: number, top: number }, fireHook?: boolean ) => void;

    /** Sets the legend to the values of the specified index. */
    setLegend!: ( opts: { idx?: number, idxs?: ( number | undefined )[] }, fireHook?: boolean ) => void;

    /** Toggles series visibility or focus. */
    setSeries!: ( seriesIdx: number | undefined, opts: { show?: boolean, focus?: boolean }, fireHook?: boolean ) => void;

    /** Adds a series to the chart. */
    addSeries!: ( opts: uPlot.Series, seriesIdx?: number ) => void;

    /** Deletes a series from the chart. */
    delSeries!: ( seriesIdx: number ) => void;

    /** Replaces all bands (`[]` removes them) and redraws. The options objects are copied, not kept. */
    setBands!: ( bands: uPlot.Band[] ) => void;

    /** Sets the width and height of the plotting area + axes (excludes title & legend height). */
    setSize!: ( opts: { width: number; height: number } ) => void;

    /** Converts a CSS pixel position (relative to plotting area) to the closest data index. */
    posToIdx!: ( left: number, canvasPixels?: boolean ) => number;

    /** Converts a CSS pixel position (relative to plotting area) to a value along the given scale. */
    posToVal!: ( leftTop: number, scaleKey: string, canvasPixels?: boolean ) => number;

    /** Converts a value along the given scale to a CSS (default) or canvas pixel position. Default canvasPixels is false. */
    valToPos!: ( val: number, scaleKey: string, canvasPixels?: boolean ) => number;

    /** Converts a value along x to the closest data index. */
    valToIdx!: ( val: number ) => number;

    /** Updates getBoundingClientRect() cache for cursor positioning. Use when plot's position changes (excluding window scroll & resize). */
    syncRect!: ( defer?: boolean ) => void;

    /** The chart's colors, resolved from CSS custom properties (see uPlot.Theme). */
    theme!: uPlot.Theme;

    /** Re-reads the theme colors from CSS and redraws if they changed. Automatic on OS theme changes and on
     *  attribute changes of `<html>` / `<body>`; call it after re-theming any other ancestor. */
    syncTheme!: () => void;

    /** uPlot's path-builder factories. */

    /** A deep merge utility function. */
    static assign: typeof assign = assign;

    /** Re-ranges a given min/max by a multiple of the range's magnitude (used internally to expand/snap/pad numeric y scales). */
    static rangeNum: typeof rangeNum = rangeNum;

    /** Re-ranges a given min/max outwards to nearest 10% of given min/max's magnitudes, unless fullMags = true. */
    static rangeLog: typeof rangeLog = rangeLog;

    /** Re-ranges a given min/max outwards to nearest 10% of given min/max's magnitudes, unless fullMags = true. */
    static rangeAsinh: typeof rangeAsinh = rangeAsinh;

    /** Default numeric formatter using browser's locale: new Intl.NumberFormat(navigator.language).format. */
    static fmtNum: typeof fmtNum = fmtNum;

    /** Creates an efficient formatter for Date objects from a template string, e.g. {YYYY}-{MM}-{DD}. */
    static fmtDate: typeof fmtDate;

    /** Converts a Date into new Date that's time-adjusted for the given IANA Time Zone Name. */
    static tzDate: typeof tzDate;

    /** Outer joins multiple data tables on table[0] values. */
    static join: typeof join;

    static addGap: uPlot.Series.AddGap;

    static clipGaps: uPlot.Series.ClipPathBuilder;

    /** Helper function for grabbing proper drawing orientation vars and fns for a plot instance (all dims in canvas pixels). */
    static orient: typeof orient = orient;

    /** Returns a pub/sub instance shared by all plots using the provided key. */
    static sync: typeof _sync = _sync;

    /** Ring buffer columns a decoder writes into and charts read in place. */
    static Ring: typeof Ring = Ring;

}

if( FEAT_JOIN )
    uPlot.join = join;

if( FEAT_TIME ){
    uPlot.fmtDate = fmtDate;
    uPlot.tzDate  = tzDate;
}

if( FEAT_PATHS ){
    uPlot.addGap   = addGap;
    uPlot.clipGaps = clipGaps;
}

export default uPlot;

// Module-local namespace merged onto the class so consumers can reach the ambient option types
// as `uPlot.Options`, `uPlot.Series.Gaps`, etc. after a default import. Aliases pull from the
// global ambient `uPlot` namespace declared in types.d.ts.
//
// `export declare namespace` is required: the merger has to be exported to align with the
// exported class, and `declare` makes it type-only so verbatimModuleSyntax accepts the
// `export import` aliases on type-only sub-namespaces.
export declare namespace uPlot{
    export import AlignedData = globalThis.uPlot.AlignedData;
    export import Options = globalThis.uPlot.Options;
    export import Theme = globalThis.uPlot.Theme;
    export import Orientation = globalThis.uPlot.Orientation;
    export import PaddingSide = globalThis.uPlot.PaddingSide;
    export import DrawOrderKey = globalThis.uPlot.DrawOrderKey;
    export import BBox = globalThis.uPlot.BBox;
    export import Plugin = globalThis.uPlot.Plugin;
    export import DateFormatterFactory = globalThis.uPlot.DateFormatterFactory;
    export import LocalDateFromUnix = globalThis.uPlot.LocalDateFromUnix;
    export import TypedArray = globalThis.uPlot.TypedArray;
    export import SetDataOpts = globalThis.uPlot.SetDataOpts;
    export import XY = globalThis.uPlot.XY;
    export import FollowMode = globalThis.uPlot.FollowMode;

    export import Series = globalThis.uPlot.Series;
    export import Band = globalThis.uPlot.Band;
    export import Scale = globalThis.uPlot.Scale;
    export import Axis = globalThis.uPlot.Axis;
    export import Hooks = globalThis.uPlot.Hooks;
    export import Cursor = globalThis.uPlot.Cursor;
    export import Range = globalThis.uPlot.Range;
    export import Legend = globalThis.uPlot.Legend;
    export import LoadStrategy = globalThis.uPlot.LoadStrategy;
    export import LoadStrategyContext = globalThis.uPlot.LoadStrategyContext;

    export type ValToPos = ( val: number, scale: uPlot.Scale.Resolved, dim: number, off: number ) => number;
}

