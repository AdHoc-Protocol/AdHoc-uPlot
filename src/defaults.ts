// Default option objects and the default callbacks they reference. uPlot deep-merges user options over
// these per chart (`assign`), so they're templates and are never mutated.

import { FEAT_TIME } from './feats';
import { abs, inf, roundDec, sqrt } from './math';
import { assign, noop, retArg1, retTrue } from './utils';
import { AXIS_SIZE, fmtNum } from './axis';
import { HEIGHT, LEGEND_DISP, WIDTH } from './strings';
import { placeDiv, setStylePx } from './dom';
import { isolatedIdxs } from './paths/isolated';
import type { uPlot } from './uPlot';

/** T with options K always set: the defaults fill them, so every config merged over the defaults has them. */
export type Filled<T, K extends keyof T> = T & { [P in K]-?: Exclude<T[P], undefined> };

// ---- legend ----

// marker border: the series stroke if it's drawn as a line, else its points' stroke
function legendStroke( u: uPlot, seriesIdx: number ){
    const s = u.series[seriesIdx];

    return String( s.width ? s.stroke( u, seriesIdx ) : s.points.width ? s.points.stroke( u, seriesIdx ) : '' );
}

function legendFill( u: uPlot, seriesIdx: number ){
    return String( u.series[seriesIdx].fill( u, seriesIdx ) ?? '' );
}

export type LegendDefaults = Filled<uPlot.Legend, 'show' | 'live' | 'isolate' | 'mount' | 'markers' | 'values'>;

export const legendOpts: LegendDefaults = {
    show   : true,
    live   : true,
    isolate: false,
    mount  : noop,
    markers: {
        show  : true,
        width : 2,
        stroke: legendStroke,
        fill  : legendFill,
        dash  : "solid",
    },
    idx    : undefined,
    idxs   : undefined,
    values : [],
};

/** Legend label of the x series. */
export const numSeriesLabel  = "Value";
export const timeSeriesLabel = "Time";

/** Legend formatter for numeric values. */
export function numSeriesVal( _u: uPlot, val: number | null | undefined, _seriesIdx: number, dataIdx: number | undefined ): string{
    return dataIdx === undefined ? LEGEND_DISP : val == null || val !== val ? "" : fmtNum( val );
}

// ---- cursor ----

// a hover point: a sized, centered div
function cursorPointShow( u: uPlot, si: number ){
    const o    = u.cursor.points;
    const pt   = placeDiv();
    const size = o.size( u, si );

    setStylePx( pt, WIDTH, size );
    setStylePx( pt, HEIGHT, size );
    setStylePx( pt, "marginLeft", size / -2 );
    setStylePx( pt, "marginTop", size / -2 );

    const width = o.width( u, si, size );

    if( width ) setStylePx( pt, "borderWidth", width );

    return pt;
}

// hover points are DOM elements: CSS colors only (a canvas gradient or pattern can't style them)
const cssColor = ( a: unknown, b: unknown ) => typeof a == 'string' && a != '' ? a : typeof b == 'string' ? b : '';

function cursorPointFill( u: uPlot, si: number ){
    const sp = u.series[si].points;
    return cssColor( sp._fill, sp._stroke );
}

function cursorPointStroke( u: uPlot, si: number ){
    const sp = u.series[si].points;
    return cssColor( sp._stroke, sp._fill );
}

// a bubble's hover point is as big as the hovered marker
function cursorPointSize( u: uPlot, si: number ){
    const s   = u.series[si];
    const idx = u.cursor.idxs?.[si];

    return ( idx === undefined ? undefined : s.xy?.size?.[idx] ) ?? s.points.size;
}

const leftTop: uPlot.Cursor.LeftTop = [ 0, 0 ];

// identity cursor.move, returning one shared tuple
function cursorMove( _u: uPlot, left: number, top: number ): uPlot.Cursor.LeftTop{
    leftTop[0] = left;
    leftTop[1] = top;
    return leftTop;
}

export type CursorDefaults = Filled<uPlot.Cursor, 'show' | 'x' | 'y' | 'move' | 'points' | 'left' | 'top'> & {
    focus: Filled<uPlot.Cursor.Focus, 'alpha' | 'dist'>;
    hover: Filled<uPlot.Cursor.Hover, 'skip' | 'bias'>;
    sync : Filled<uPlot.Cursor.Sync, 'setSeries' | 'matchSeries' | 'x'> & { filters: Filled<uPlot.Cursor.Sync.Filters, 'pub' | 'sub'> };
};

// the focus distance: along y; a scatter point's in both directions
function focusDist( u: uPlot, si: number, di: number, valPos: number, curPos: number ): number{
    const xy = u.series[si].xy;

    if( xy === undefined ) return valPos - curPos;

    const key   = u.series[0].scale;
    const along = u.valToPos( xy.x[di], key ) - ( u.scales[key].ori == 'horizontal' ? u.cursor.left : u.cursor.top );

    return sqrt( along * along + ( valPos - curPos ) ** 2 );
}

export const cursorOpts: CursorDefaults = {
    show  : true,
    x     : true,
    y     : true,
    move  : cursorMove,
    points: {
        one   : false,
        show  : cursorPointShow,
        size  : cursorPointSize,
        width : 0,
        stroke: cursorPointStroke,
        fill  : cursorPointFill,
    },
    focus : {
        dist : focusDist,
        prox : -1,
        alpha: 0.3,
    },
    hover : {
        skip: new Set(),
        prox: undefined,
        bias: 0,
    },
    sync  : {
        key        : undefined,
        setSeries  : false,
        x          : false,
        filters    : { pub: retTrue, sub: retTrue },
        matchSeries: ( _self, _src, srcSeriesIdx ) => srcSeriesIdx,
    },
    left   : -10,
    top    : -10,
    idx    : undefined,
    dataIdx: undefined,
    idxs   : undefined,
    event  : undefined,
};

// ---- axes ----

// default colors come from the chart's theme (CSS, see theme.ts)
const themeText   = ( u: uPlot ) => u.theme.text;
const themeGrid   = ( u: uPlot ) => u.theme.grid;
const themeTicks  = ( u: uPlot ) => u.theme.ticks;
const themeBorder = ( u: uPlot ) => u.theme.border;

const grid: Filled<uPlot.Axis.Grid, 'show' | 'stroke' | 'width' | 'filter'>             = { show: true, stroke: themeGrid, width: 2, filter: retArg1 };
const ticks: Filled<uPlot.Axis.Ticks, 'show' | 'stroke' | 'width' | 'filter' | 'size'> = { show: true, stroke: themeTicks, width: 2, filter: retArg1, size: 10 };
const border: Filled<uPlot.Axis.Border, 'show' | 'stroke' | 'width'>                   = { show: false, stroke: themeBorder, width: 2 };

const font      = '12px system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"';
const labelFont = "bold " + font;

export type AxisDefaults = Filled<uPlot.Axis, 'show' | 'scale' | 'side' | 'size' | 'gap' | 'font' | 'lineGap' | 'stroke' | 'labelSize' | 'labelGap'
                                             | 'labelFont' | 'space' | 'rotate' | 'alignTo'> & { grid: typeof grid; ticks: typeof ticks; border: typeof border };

export const xAxisOpts: AxisDefaults = {
    show     : true,
    scale    : "x",
    stroke   : themeText,
    space    : 50,
    gap      : 5,
    alignTo  : 'inside',
    size     : AXIS_SIZE,
    labelGap : 0,
    labelSize: 30,
    labelFont,
    side     : 'bottom',
    grid,
    ticks,
    border,
    font,
    lineGap  : 1.5, // line height as a multiple of the font size
    rotate   : 0,
};

export const yAxisOpts: AxisDefaults = assign( {}, xAxisOpts, {
    scale: "y",
    space: 30,
    side : 'left',
} );

// ---- series ----

/** Default point diameter for a line of `width` css px. */
export function ptDia( width: number ): number{
    return roundDec( 3 + ( width || 1 ) * 2, 3 );
}

// points are drawn only while they'd stay at least `points.space` apart
function seriesPointsShow( u: uPlot, si: number ){
    const { scale, idxs } = u.series[0];

    if( idxs[1] < idxs[0] ) return false;

    const xData = u._data[0];
    const head  = u.head;
    const mask  = u.mask;
    const p0    = u.valToPos( xData[head + idxs[0] & mask], scale, true );
    const p1    = u.valToPos( xData[head + idxs[1] & mask], scale, true );

    return idxs[1] - idxs[0] <= abs( p1 - p0 ) / ( u.series[si].points.space * u.pxRatio );
}

// default points.filter: while the points are hidden as too dense, the samples alone between gaps still get one
function isolatedPoints( u: uPlot, si: number, show: boolean, gaps?: number[][] ): number[] | undefined{
    const { idxs } = u.series[0];

    if( show || gaps === undefined || u.series[si].points.show !== seriesPointsShow || idxs[1] < idxs[0] ) return undefined;

    return isolatedIdxs( u._data[si], u.head, u.mask, u.count, idxs[0], idxs[1], gaps.length > 0, u.series[si] );
}

// default gaps refiner: keep the null gaps as found
const gaps = ( _u: uPlot, _seriesIdx: number, _idx0: number, _idx1: number, nullGaps: uPlot.Series.Gaps ) => nullGaps;

export type SeriesDefaults = Filled<uPlot.Series, 'show' | 'alpha' | 'scale' | 'idxs'>;

export const xSeriesOpts: SeriesDefaults = {
    show  : true,
    alpha : 1,
    scale : "x",
    auto  : false,
    sorted: 1,
    min   : inf,
    max   : -inf,
    idxs  : [ 0, 0 ],
};

export const ySeriesOpts: SeriesDefaults = {
    scale   : "y",
    auto    : true,
    sorted  : 0,
    show    : true,
    spanGaps: false,
    gaps,
    alpha   : 1,
    points  : {
        show  : seriesPointsShow,
        filter: isolatedPoints,
    },
    values  : undefined,
    min     : inf,
    max     : -inf,
    idxs    : [ 0, 0 ],
};


// ---- scales ----

export type ScaleDefaults = Filled<uPlot.Scale, 'time' | 'auto' | 'hold' | 'distr' | 'log' | 'asinh' | 'dir' | 'ori'>;

export const xScaleOpts: ScaleDefaults = {
    time : FEAT_TIME,
    auto : true,
    hold : true,
    distr: 'linear',
    log  : 10,
    asinh: 1,
    min  : undefined,
    max  : undefined,
    dir  : 1,
    ori  : 'horizontal',
};

export const yScaleOpts: ScaleDefaults = assign( {}, xScaleOpts, {
    time: false,
    ori : 'vertical',
} );

/** Merges each user config over the x (index 0) or y defaults; axes always get at least an x and a y. */
export function withDefaults<T extends object, D extends T>( items: readonly ( T | undefined )[], xDefaults: D, yDefaults: D, atLeastXY = false ): ( T & D )[]{
    const all = atLeastXY ? [ items[0], items[1] ].concat( items.slice( 2 ) ) : items;
    return all.map( ( o, i ) => withDefault( o, i, xDefaults, yDefaults ) );
}

export function withDefault<T extends object, D extends T>( o: T | undefined, i: number, xDefaults: D, yDefaults: D ): T & D{
    return assign( {}, i == 0 ? xDefaults : yDefaults, o );
}
