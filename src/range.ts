// Scale ranges: padding / soft & hard limits for linear scales, magnitude snapping for log & asinh,
// and the default range functions picked per scale kind.

import { abs, ceil, floor, incrRoundDn, incrRoundUp, inf, log10, log2, max, min, pow, roundDec, sign } from './math';
import { noRange } from './utils';
import type { uPlot } from './uPlot';

/** Snaps [min, max] out to whole powers of `base` (`fullMags`) or to the next multiple within the magnitude, into `out`. */
export function rangeLog( min: number, max: number, base: number, fullMags: boolean ): [ number, number ];
export function rangeLog<T extends uPlot.Range.MinMax>( min: number, max: number, base: number, fullMags: boolean, out: T ): T;
export function rangeLog( min: number, max: number, base: number, fullMags: boolean, out: uPlot.Range.MinMax = [ 0, 0 ] ): uPlot.Range.MinMax{
    if( base == 2 ) fullMags = true;

    const minSign = sign( min );
    const maxSign = sign( max );

    // flat range: widen by one factor of the base
    if( min == max )
        if( minSign == -1 ){
            min *= base;
            max /= base;
        }else{
            min /= base;
            max *= base;
        }

    const logFn = base == 10 ? log10 : log2;

    const minLogAbs = logFn( abs( min ) );
    const maxLogAbs = logFn( abs( max ) );

    const minExp = minSign == 1 ? floor( minLogAbs ) : ceil( minLogAbs );
    const maxExp = maxSign == 1 ? ceil( maxLogAbs ) : floor( maxLogAbs );

    let minIncr = pow( base, minExp );
    let maxIncr = pow( base, maxExp );

    // 10 ** -5 = 0.000009999999999999999
    if( base == 10 ){
        if( minExp < 0 ) minIncr = roundDec( minIncr, -minExp );
        if( maxExp < 0 ) maxIncr = roundDec( maxIncr, -maxExp );
    }

    if( fullMags ){
        min = minIncr * minSign;
        max = maxIncr * maxSign;
    }else{
        min = incrRoundDn( min, pow( base, floor( minLogAbs ) ), false );
        max = incrRoundUp( max, pow( base, floor( maxLogAbs ) ), false );
    }

    out[0] = min;
    out[1] = max;
    return out;
}

/** rangeLog that keeps an exact zero edge (asinh scales are linear through 0). */
export function rangeAsinh( min: number, max: number, base: number, fullMags: boolean ): [ number, number ];
export function rangeAsinh<T extends uPlot.Range.MinMax>( min: number, max: number, base: number, fullMags: boolean, out: T ): T;
export function rangeAsinh( min: number, max: number, base: number, fullMags: boolean, out: uPlot.Range.MinMax = [ 0, 0 ] ): uPlot.Range.MinMax{
    const minMax = rangeLog( min, max, base, fullMags, out );

    if( min == 0 ) minMax[0] = 0;
    if( max == 0 ) minMax[1] = 0;

    return minMax;
}

/** Default fraction of the data span added on each side of an auto-ranged linear scale. */
export const rangePad = 0.1;

// the default side of a range config: the data padded by rangePad
export const autoLimit: uPlot.Range.Limit = { mode: 'within-pad', pad: rangePad };

// reused for the `rangeNum(min, max, pad, extra)` shorthand
const padLimit: uPlot.Range.Limit   = { pad: 0, soft: undefined, mode: 'never' };
const padConfig: uPlot.Range.Config = { min: padLimit, max: padLimit };

/**
 * Linear range around [dataMin, dataMax]: padded, snapped to a tenth of the span's magnitude and clamped by
 * soft / hard limits. Either a full config, or a padding fraction (`extra` adds a soft 0 limit on each side).
 * The range goes into `out` (a range function's own tuple), else into a new one.
 */
export function rangeNum( dataMin: number, dataMax: number, cfg: number | uPlot.Range.Config, extra?: boolean ): [ number, number ];
export function rangeNum<T extends uPlot.Range.MinMax>( dataMin: number, dataMax: number, cfg: number | uPlot.Range.Config, extra: boolean | undefined, out: T ): T;
export function rangeNum( dataMin: number, dataMax: number, cfg: number | uPlot.Range.Config, extra?: boolean, out: uPlot.Range.MinMax = [ 0, 0 ] ): uPlot.Range.MinMax{
    out[0] = dataMin;
    out[1] = dataMax;
    rangeIn( out as uPlot.Range.Extents, cfg, extra );
    return out;
}

/**
 * rangeNum over the extents in `mm`, in place. The per-commit form: fractional numbers passed as arguments would be
 * boxed by the call.
 */
export function rangeIn( mm: uPlot.Range.Extents, cfg: number | uPlot.Range.Config, extra?: boolean ): uPlot.Range.Extents{
    const dataMin = mm[0];
    const dataMax = mm[1];

    if( typeof cfg == 'number' ){
        padLimit.pad  = cfg;
        padLimit.soft = extra ? 0 : undefined;
        padLimit.mode = extra ? 'within-pad' : 'never';
        cfg           = padConfig;
    }

    const cmin = cfg.min;
    const cmax = cfg.max;

    let padMin        = cmin.pad ?? 0;
    let padMax        = cmax.pad ?? 0;
    const hardMin     = cmin.hard ?? -inf;
    const hardMax     = cmax.hard ?? inf;
    const softMin     = cmin.soft ?? inf;
    const softMax     = cmax.soft ?? -inf;
    const softMinMode = cmin.mode ?? 'never';
    const softMaxMode = cmax.mode ?? 'never';

    let delta       = dataMax - dataMin;
    const scalarMax = max( abs( dataMin ), abs( dataMax ) );
    const magDelta  = abs( log10( scalarMax ) - log10( delta ) );

    // flat data, or a span negligible against the magnitude
    if( delta < 1e-24 || 10 < magDelta ){
        delta = 0;

        if( dataMin == 0 || dataMax == 0 ){
            delta = 1e-24;

            // a zero edge shouldn't pad past an active soft limit
            if( softMinMode == 'beyond-pad' && softMin != inf ) padMin = 0;
            if( softMaxMode == 'beyond-pad' && softMax != -inf ) padMax = 0;
        }
    }

    const nonZeroDelta = delta || scalarMax || 1e3;
    const base         = pow( 10, floor( log10( nonZeroDelta ) ) );

    const newMin  = roundDec( incrRoundDn( dataMin - nonZeroDelta * ( delta == 0 ? ( dataMin == 0 ? .1 : 1 ) : padMin ), base / 10 ), 24 );
    const keptMin = dataMin >= softMin && ( softMinMode == 'always' || softMinMode == 'within-pad' && newMin <= softMin || softMinMode == 'beyond-pad' && softMin <= newMin ) ? softMin : inf;
    const minLim  = max( hardMin, newMin < keptMin && dataMin >= keptMin ? keptMin : min( keptMin, newMin ) );

    const newMax  = roundDec( incrRoundUp( dataMax + nonZeroDelta * ( delta == 0 ? ( dataMax == 0 ? .1 : 1 ) : padMax ), base / 10 ), 24 );
    const keptMax = dataMax <= softMax && ( softMaxMode == 'always' || softMaxMode == 'within-pad' && softMax <= newMax || softMaxMode == 'beyond-pad' && newMax <= softMax ) ? softMax : -inf;
    let maxLim    = min( hardMax, softMax < newMax && dataMax <= keptMax ? keptMax : max( keptMax, newMax ) );

    if( minLim == maxLim && minLim == 0 ) maxLim = 100;

    mm[0] = minLim;
    mm[1] = maxLim;
    return mm;
}

// ---- default range functions (scale.range when none is given) ----

/** Whether both extents are there (neither is NaN). */
export function isRange( data: uPlot.Range.Extents ): boolean{ return data[0] === data[0] && data[1] === data[1]; }

// x: exactly the data extent
export function rangeDataX( _u: uPlot, data: uPlot.Range.Extents ): uPlot.Range.MinMax{
    return data;
}

// y: padded with a soft 0 limit
export function rangePaddedY( _u: uPlot, data: uPlot.Range.Extents ): uPlot.Range.MinMax{
    return isRange( data ) ? rangeIn( data, rangePad, true ) : noRange;
}

export function rangeLogScale( u: uPlot, data: uPlot.Range.Extents, scaleKey: string ): uPlot.Range.MinMax{
    return isRange( data ) ? rangeLog( data[0], data[1], u.scales[scaleKey].log, true, data ) : noRange;
}

export function rangeAsinhScale( u: uPlot, data: uPlot.Range.Extents, scaleKey: string ): uPlot.Range.MinMax{
    return isRange( data ) ? rangeAsinh( data[0], data[1], u.scales[scaleKey].log, true, data ) : noRange;
}

/** Default `scale.clamp` for log scales: values <= 0 map to a tenth of the scale's min. */
export function clampScale( _u: uPlot, _val: number, scaleMin: number ): number{
    return scaleMin / 10;
}
