// Numeric axes: tick increments, splits for linear / log / asinh scales, label filters & formatting, plus the
// instance-free layout helpers (increment search, DPR font scaling, automatic side padding).

import { abs, ceil, floor, fixedDec, guessDec, incrRoundUp, log10, log2, max, min, pow, round, roundDec } from './math';
import { closestIdx } from './data';
import { memoKey } from './utils';
import type { uPlot } from './uPlot';

// ---- increments ----

/** Increments base^exp × mult for exp in [minExp, maxExp), recording each one's decimal precision in fixedDec. */
export function genIncrs( base: number, minExp: number, maxExp: number, mults: number[] ): number[]{
    const incrs   = [];
    const multDec = mults.map( guessDec );

    for( let exp = minExp; exp < maxExp; exp++ ){
        const expa = abs( exp );
        const mag  = roundDec( pow( base, exp ), expa );

        for( let i = 0; i < mults.length; i++ ){
            const dec  = ( 0 <= exp ? 0 : expa ) + ( multDec[i] <= exp ? 0 : multDec[i] );
            // base 10 via the exponent literal: exact, unlike mult * 10 ** exp
            const incr = base == 10 ? +`${ mults[i] }e${ exp }` : roundDec( mults[i] * mag, dec );

            incrs.push( incr );
            fixedDec.set( incr, dec );
        }
    }

    return incrs;
}

const isWhole   = ( v: number ) => v % 1 === 0;
const niceMults = [ 1, 2, 2.5, 5 ];

/** 1e-32 … 0.5 */
const decIncrs = genIncrs( 10, -32, 0, niceMults );
/** 1 … 5e31 */
const oneIncrs = genIncrs( 10, 0, 32, niceMults );
/** integer-only increments, for counts and ordinal indices */
export const wholeIncrs: number[] = oneIncrs.filter( isWhole );
export const numIncrs: number[]   = decIncrs.concat( oneIncrs );

/** Sub-second increments for time axes: whole ms when timestamps are in ms, else fractions of a second. */
export function subSecIncrs( ms: number ): number[]{
    return ms == 1 ?
           genIncrs( 10, 0, 3, niceMults ).filter( isWhole ) :
           genIncrs( 10, -3, 0, niceMults );
}

/**
 * The first increment from `incrs` that leaves at least `minSpace` px between ticks across `dim` px, skipping
 * ones too fine for float64 at this magnitude, into `out` as [incr, space px] - [0, 0] if none fits.
 */
export function findIncr( minVal: number, maxVal: number, incrs: number[], dim: number, minSpace: number, out: [ number, number ] ): [ number, number ]{
    // digits before the decimal point, negative for tiny ranges: with an increment's decimals, the significant digits
    const mag       = max( abs( minVal ), abs( maxVal ) );
    const intDigits = mag == 0 ? 1 : floor( log10( mag ) ) + 1;
    const delta     = maxVal - minVal;

    out[0] = out[1] = 0;

    for( let i = closestIdx( minSpace / dim * delta, incrs ); i < incrs.length; i++ ){
        const incr  = incrs[i];
        const space = dim * incr / delta;

        if( minSpace <= space && intDigits + ( incr < 5 ? fixedDec.get( incr ) ?? guessDec( incr ) : 0 ) <= 17 ){
            out[0] = incr;
            out[1] = space;
            break;
        }
    }

    return out;
}

// ---- splits ----

/** Multiples of `incr` within [scaleMin, scaleMax]; `forceMin` starts exactly at scaleMin (ordinal indices). */
export function numAxisSplits( _u: uPlot, _axisIdx: number, scaleMin: number, scaleMax: number, incr: number, _space: number, forceMin?: boolean, out: number[] = [] ): number[]{
    let n = 0;

    // user incrs given as a function aren't in fixedDec
    const numDec = fixedDec.get( incr ) ?? guessDec( incr );

    for( let val = forceMin ? scaleMin : roundDec( incrRoundUp( scaleMin, incr ), numDec ); val <= scaleMax; ){
        out[n++] = Object.is( val, -0 ) ? 0 : val;

        const next = roundDec( val + incr, numDec );

        // an increment absorbed by float64 at this magnitude would loop forever
        if( next <= val ) break;

        val = next;
    }

    out.length = n;
    return out;
}

/** 1, 2, … 9 × each power of the base from scaleMin's magnitude up to scaleMax. */
export function logAxisSplits( u: uPlot, axisIdx: number, scaleMin: number, scaleMax: number, _incr?: number, _space?: number, _forceMin?: boolean, out: number[] = [] ): number[]{
    let n = 0;

    // no magnitude to start from: the loop would never advance
    if( !( 0 < scaleMin ) ){
        out.length = 0;
        return out;
    }

    const logBase = u.scales[u.axes[axisIdx].scale].log || 10;

    let incr    = exactIncr( pow( logBase, floor( ( logBase == 10 ? log10 : log2 )( scaleMin ) ) ), logBase );
    let split   = incr;
    let nextMag = exactIncr( incr * logBase, logBase );

    do{
        if( split >= scaleMin ) out[n++] = split;

        split += incr;

        if( logBase == 10 && !fixedDec.has( split ) ) split = roundDec( split, fixedDec.get( incr ) );

        if( split >= nextMag ){
            incr    = split;
            nextMag = exactIncr( incr * logBase, logBase );
        }
    }while( split <= scaleMax );

    out.length = n;
    return out;
}

// base 10 magnitudes from the generated list, which holds them exactly (10 ** -24 = 1.0000000000000001e-24)
function exactIncr( v: number, logBase: number ){
    return logBase == 10 ? numIncrs[closestIdx( v, numIncrs )] : v;
}

/** Log splits on each side of the linear zone [-linthresh, linthresh], plus 0. */
export function asinhAxisSplits( u: uPlot, axisIdx: number, scaleMin: number, scaleMax: number, _incr?: number, _space?: number, _forceMin?: boolean, out: number[] = [] ): number[]{
    const linthresh = u.scales[u.axes[axisIdx].scale].asinh || 1;
    const zero      = scaleMax >= 0 && scaleMin <= 0;

    let n = 0;

    // the negative side mirrored, 0, the positive side; a side that doesn't reach past the zone keeps its edge
    if( scaleMin < -linthresh ){
        const neg = logAxisSplits( u, axisIdx, max( linthresh, -scaleMax ), -scaleMin, 0, 0, false, sideSplits );

        for( let i = neg.length - 1; i >= 0; i-- ) out[n++] = -neg[i]!;
    }else
        out[n++] = -linthresh;

    if( zero ) out[n++] = 0;

    if( scaleMax > linthresh ){
        const pos = logAxisSplits( u, axisIdx, max( linthresh, scaleMin ), scaleMax, 0, 0, false, sideSplits );

        for( let i = 0; i < pos.length; i++ ) out[n++] = pos[i]!;
    }else
        out[n++] = linthresh;

    out.length = n;
    return out;
}

const sideSplits: number[] = [];

// ---- label filters (log scales): keep the leading digits that fit, drop the rest (undefined) ----

const LEAD_ALL   = /./;
const LEAD_12357 = /[12357]/;
const LEAD_125   = /[125]/;
const LEAD_1     = /1/;

// labels of log scales are filtered every frame: the leading digits of their splits are kept
const leadDigit = memoKey( ( v: number ) => v.toExponential()[v < 0 ? 1 : 0] );

// keeps every `keepMod`th split whose leading digit matches `lead` (asinh keeps its 0)
// keeps the splits whose leading digit matches, one of every keepMod of them counted from the start (or the end)
function keepLeading( splits: number[], distr: uPlot.Scale.Distr | undefined, lead: RegExp, keepMod: number, fromEnd: boolean, out: ( number | undefined )[] ){
    const n = splits.length;

    for( let i = 0; i < n; i++ ){
        const v = splits[i]!;

        out[i] = distr == 'asinh' && v == 0 || ( fromEnd ? n - 1 - i : i ) % keepMod == 0 && lead.test( leadDigit( v ) ) ? v : undefined;
    }

    out.length = n;
    return out;
}

export function log10AxisValsFilt( u: uPlot, splits: number[], axisIdx: number, _space?: number, _incr?: number, out: ( number | undefined )[] = [] ): ( number | undefined )[]{
    const axis     = u.axes[axisIdx];
    const scaleKey = axis.scale;
    const minSpace = axis._space;
    const distr    = u.scales[scaleKey].distr;
    const pos      = ( v: number ) => u.valToPos( v, scaleKey );
    const _10      = pos( 10 );

    // the densest leading-digit set whose ticks within one decade keep minSpace apart
    const lead = pos( 9 ) - _10 >= minSpace ? LEAD_ALL :
                 pos( 7 ) - _10 >= minSpace ? LEAD_12357 :
                 pos( 5 ) - _10 >= minSpace ? LEAD_125 :
                 LEAD_1;

    if( lead == LEAD_1 ){
        const magSpace = abs( pos( 1 ) - _10 );

        // even one label per decade doesn't fit: thin decades, counting down from the max
        if( magSpace < minSpace ) return keepLeading( splits, distr, lead, ceil( minSpace / magSpace ), true, out );
    }

    return keepLeading( splits, distr, lead, 1, false, out );
}

export function log2AxisValsFilt( u: uPlot, splits: number[], axisIdx: number, _space?: number, _incr?: number, out: ( number | undefined )[] = [] ): ( number | undefined )[]{
    const axis     = u.axes[axisIdx];
    const scaleKey = axis.scale;
    const minSpace = axis._space;
    const magSpace = abs( u.valToPos( 1, scaleKey ) - u.valToPos( 2, scaleKey ) );

    return magSpace < minSpace ?
           keepLeading( splits, 'log', LEAD_ALL, ceil( minSpace / magSpace ), true, out ) :
           splits;
}

// ---- labels ----

const numFormatter  = new Intl.NumberFormat();
export const fmtNum = ( val: number ): string => numFormatter.format( val );

// tick values repeat across frames and charts: their labels are kept
const numLabel = memoKey( fmtNum );

export function numAxisVals( _u: uPlot, splits: ( number | undefined )[], _axisIdx?: number, _space?: number, incr?: number, out: uPlot.Axis.StaticValues = [] ): uPlot.Axis.StaticValues{
    // increments Intl's 3 decimals can't tell apart
    if( incr !== undefined && 0 < incr && incr < 1e-3 ) return fineVals( splits, incr, out );

    for( let i = 0; i < splits.length; i++ ){
        const v = splits[i];
        out[i]  = v === undefined ? "" : numLabel( v );
    }

    out.length = splits.length;
    return out;
}

const fineFormat = memoKey( ( dec: number ) => new Intl.NumberFormat( undefined, { maximumFractionDigits: dec } ) );

// labels to the increment's precision; values that are tiny themselves in exponent notation (1.5e-20)
function fineVals( splits: ( number | undefined )[], incr: number, out: uPlot.Axis.StaticValues ){
    const fmt = fineFormat( min( fixedDec.get( incr ) ?? guessDec( incr ), 20 ) );
    const mag = floor( log10( incr ) );

    for( let i = 0; i < splits.length; i++ ){
        const v = splits[i];

        out[i] = v === undefined ? "" :
                 v == 0 || abs( v ) >= 1e-3 ? fmt.format( v ) :
                 Number( v.toPrecision( min( 17, max( 1, floor( log10( abs( v ) ) ) - mag + 2 ) ) ) ).toExponential();
    }

    out.length = splits.length;
    return out;
}

/**
 * A built-in label formatter that leaves `out` as it is while the tick values and the increment repeat, as they do in
 * most frames of a pan or a live tick: even a label found by its value costs an allocation (the number as a map key).
 * Only for formatters whose labels depend on nothing else; one per axis (what each of its buffers holds is kept).
 */
export function memoVals( fmt: uPlot.Axis.DynamicValues ): uPlot.Axis.DynamicValues{
    const held = new WeakMap<uPlot.Axis.StaticValues, { splits: ( number | undefined )[], incr: number }>();

    return ( u, splits, axisIdx, space, incr, out ) => {
        let h = held.get( out );

        if( h === undefined )
            held.set( out, h = { splits: [], incr: NaN } );
        else if( incr === h.incr && sameVals( splits, h.splits ) )
            return out;

        h.splits.length = splits.length;
        for( let i = 0; i < splits.length; i++ ) h.splits[i] = splits[i];

        h.incr = incr;
        return fmt( u, splits, axisIdx, space, incr, out );
    };
}

function sameVals( a: ( number | undefined )[], b: ( number | undefined )[] ){
    if( a.length != b.length ) return false;

    for( let i = 0; i < a.length; i++ ) if( a[i] !== b[i] ) return false;

    return true;
}

// ---- fonts ----

/** Axis font as [canvas font with px scaled by DPR, scaled px, css px]. */
export type ScaledFont = [ string, number, number ];

export function scaleFont( font: string, pxRatio: number ): ScaledFont{
    let px    = 0;
    let cssPx = 0;

    font = font.replace( /(\d+)px/, ( _, p1 ) => {
        cssPx = +p1;
        px    = round( cssPx * pxRatio );
        return px + 'px';
    } );

    return [ font, px, cssPx ];
}

/** Re-scales an axis's canvas fonts after a DPR change. */
export function rescaleFonts( axis: uPlot.Axis.Resolved, pxRatio: number ): void{
    if( !axis.show ) return;

    rescaleFont( axis._font, pxRatio );
    rescaleFont( axis._labelFont, pxRatio );
}

function rescaleFont( f: ScaledFont, pxRatio: number ){
    const px = round( f[2] * pxRatio );

    f[0] = f[0].replace( /[0-9.]+px/, px + 'px' );
    f[1] = px;
}

// ---- sides ----

// per-side arrays (padding, sidesWithAxes) go top, right, bottom, left: an index's bit 0 says vertical (right, left),
// and (i + 1) & 2 says the side grows outward in +px (right, bottom)
export const SIDE_TOP    = 0;
export const SIDE_RIGHT  = 1;
export const SIDE_BOTTOM = 2;
export const SIDE_LEFT   = 3;

export const SIDE_IDX: Readonly<Record<uPlot.Axis.Side, number>> = { top: SIDE_TOP, right: SIDE_RIGHT, bottom: SIDE_BOTTOM, left: SIDE_LEFT };
export const SIDES: readonly uPlot.Axis.Side[] = [ 'top', 'right', 'bottom', 'left' ];

// ---- padding ----

/** Default axis size (css px) of both x and y axes. */
export const AXIS_SIZE = 50;

/**
 * Default side padding: room for the edge labels of a perpendicular axis when this side has no axis of its own
 * (a third of the default axis size top/bottom, half of it left/right).
 */
export function autoPadSide( _u: uPlot, side: uPlot.Axis.Side, sidesWithAxes: readonly boolean[] ): number{
    const i       = SIDE_IDX[side];
    const hasPerp = sidesWithAxes[i + 1 & 3] || sidesWithAxes[i + 3 & 3];

    return hasPerp && !sidesWithAxes[i] ? round( AXIS_SIZE / ( i & 1 ? 2 : 3 ) ) : 0;
}
