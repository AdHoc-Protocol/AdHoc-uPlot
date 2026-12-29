// Time axes: increments from milliseconds to centuries, splits aligned to calendar boundaries (DST-aware),
// rollover-aware tick labels and the legend's time formatter.

import { FEAT_TIME } from './feats';
import { floor, incrRoundUp, inf, round, roundDec } from './math';
import { subSecIncrs } from './axis';
import { floorSOP, fmtDate, PERIOD_DAY, PERIOD_MONTH, PERIOD_YEAR } from './date';
import { LEGEND_DISP } from './strings';
import { memoKey } from './utils';
import type { uPlot } from './uPlot';

/** A time label config (rows of [min incr, template, rollover templates…, mode]) rather than one label per tick. */
export const isStampCfg = ( v: uPlot.Axis.StaticValues | uPlot.Axis.TimeValuesConfig ): v is uPlot.Axis.TimeValuesConfig => Array.isArray( v[0] );

type DateFmt = ( d: Date ) => string;

/** A TimeStamp with its templates compiled to formatters (rollover ones combined with the default per mode). */
type CompiledStamp = [ minIncr: number, dflt: DateFmt, year: DateFmt | undefined, month: DateFmt | undefined, day: DateFmt | undefined, hour: DateFmt | undefined, minute: DateFmt | undefined, second: DateFmt | undefined ];

// format fragments
const NL      = "\n";
const yyyy    = "{YYYY}";
const NLyyyy  = NL + yyyy;
const md      = "{M}/{D}";
const NLmd    = NL + md;
const NLmdyy  = NLmd + "/{YY}";
const aa      = "{aa}";
const hmm     = "{h}:{mm}";
const hmmaa   = hmm + aa;
const NLhmmaa = NL + hmmaa;
const ss      = ":{ss}";
const _       = undefined;

/** A split generator: the callback form of uPlot.Axis.Splits. */
type SplitsFn = Exclude<uPlot.Axis.Splits, number[]>;

/** Time axis helpers for one timestamp unit (1 s = 1e3 * ms): increments, label stamps, calendar-snapped splits. */
interface TimeAxisKit{
    incrs: number[];
    stamps: uPlot.Axis.TimeValuesConfig;
    splitsFor: ( tzDate: uPlot.LocalDateFromUnix ) => SplitsFn;
}

// ticks and their labels need a few dozen dates and strings per chart: enough for a few screens of panning
const TICK_MEMO = 256;

// the splits and labels of one tzDate share its dates: the same timestamps come back frame after frame
const dateMemos = new WeakMap<uPlot.LocalDateFromUnix, uPlot.LocalDateFromUnix>();

function datesOf( tzDate: uPlot.LocalDateFromUnix ){
    let dateAt = dateMemos.get( tzDate );

    if( dateAt === undefined ) dateMemos.set( tzDate, dateAt = memoKey( tzDate, TICK_MEMO ) );

    return dateAt;
}

function timeAxisKit( ms: number ): TimeAxisKit{
    const s  = ms * 1e3;
    const m  = s * 60;
    const h  = m * 60;
    const d  = h * 24;
    const mo = d * 30;
    const y  = d * 365;

    const incrs = subSecIncrs( ms ).concat( [
        s, s * 5, s * 10, s * 15, s * 30,
        m, m * 5, m * 10, m * 15, m * 30,
        h, h * 2, h * 3, h * 4, h * 6, h * 8, h * 12,
        d, d * 2, d * 3, d * 4, d * 5, d * 6, d * 7, d * 8, d * 9, d * 10, d * 15,
        mo, mo * 2, mo * 3, mo * 4, mo * 6,
        y, y * 2, y * 5, y * 10, y * 25, y * 50, y * 100,
    ] );

    // @formatter:off
    const stamps: uPlot.Axis.TimeValuesConfig = [
    //   incr     default        year                  month  day                   hour  min      sec  mode
        [y,       yyyy,          _,                    _,     _,                    _,    _,       _,   1],
        [d * 28,  "{MMM}",       NLyyyy,               _,     _,                    _,    _,       _,   1],
        [d,       md,            NLyyyy,               _,     _,                    _,    _,       _,   1],
        [h,       "{h}" + aa,    NLmdyy,               _,     NLmd,                 _,    _,       _,   1],
        [m,       hmmaa,         NLmdyy,               _,     NLmd,                 _,    _,       _,   1],
        [s,       ss,            NLmdyy + " " + hmmaa, _,     NLmd + " " + hmmaa,   _,    NLhmmaa, _,   1],
        [ms,      ss + ".{fff}", NLmdyy + " " + hmmaa, _,     NLmd + " " + hmmaa,   _,    NLhmmaa, _,   1],
    ];
    // @formatter:on

    // splits written so far into the array being filled
    let count = 0;

    // adds split if it's within the range; false once past it (or when the increment stops advancing / is NaN)
    function step( splits: number[], split: number, incr: number, scaleMin: number, scaleMax: number ){
        if( !( split <= scaleMax ) ) return false;
        if( split >= scaleMin ) splits[count++] = split;
        return split < split + incr;
    }

    // `from`: scaleMin to the date's precision, a whole ms
    function fillPlain( splits: number[], dayStart: number, from: number, incr: number, scaleMin: number, scaleMax: number ){
        let split = dayStart + incrRoundUp( from - dayStart, incr );

        while( step( splits, split, incr, scaleMin, scaleMax ) ) split += incr;
    }

    /** Splits snapped to calendar boundaries: midnights, month / year starts, whole hours across DST shifts. */
    function splitsFor( tzDate: uPlot.LocalDateFromUnix ): SplitsFn{
        // (scaleMin doesn't come back, it goes to tzDate)
        const dateAt = datesOf( tzDate );

        // the day that held the start of the last sub-hour splits: a live window stays in it for hours, so no dates are
        // made. Only where tzDate keeps the instant (a custom one may shift it)
        let dayFrom = NaN;
        let dayTo   = NaN;

        return ( _u: uPlot, _axisIdx: number, scaleMin: number, scaleMax: number, incr: number, _space?: number, _forceMin?: boolean, splits: number[] = [] ) => {
            count = 0;

            // seconds / minutes / hour: plain arithmetic from a midnight
            const plain = incr <= h;

            if( plain && dayFrom <= scaleMin && scaleMin < dayTo ){
                fillPlain( splits, dayFrom, roundDec( round( scaleMin / ms ) * ms, 3 ), incr, scaleMin, scaleMax );
                splits.length = count;
                return splits;
            }

            const isYr    = incr >= y;
            const isMo    = incr >= mo && incr < y;
            const isDays  = incr >= d && incr < mo;
            const isHours = incr > h && incr < d;

            const minDate    = tzDate( scaleMin );
            const minStartTs = roundDec( floorSOP( minDate, isYr || isMo ? PERIOD_YEAR : isDays ? PERIOD_MONTH : PERIOD_DAY ).getTime() * ms, 3 );

            if( plain ){
                if( minDate.getTime() === round( scaleMin / ms ) ){
                    // no day is shorter than 23 hours
                    dayFrom = minStartTs;
                    dayTo   = minStartTs + 23 * h;
                }

                fillPlain( splits, minStartTs, roundDec( minDate.getTime() * ms, 3 ), incr, scaleMin, scaleMax );
            }else if( isDays ){
                const incrDays = incr / d;

                let prev = -inf;

                for( let split = minStartTs + incr * floor( ( minDate.getDate() - 1 ) / incrDays ); ; split += incr ){
                    let date   = dateAt( split );
                    const mins = date.getHours() * 60 + date.getMinutes();

                    // crossed a DST shift (of an hour, or a fraction or multiple of one): snap to midnight - unless the shift
                    // skipped midnight itself (the day then starts later), where stepping back lands on the previous day
                    if( mins != 0 ){
                        const snapped = split + ( mins >= 720 ? 1440 - mins : -mins ) * m;
                        const sDate   = dateAt( snapped );

                        if( mins >= 720 || sDate.getDate() == date.getDate() ){
                            split = snapped;
                            date  = sDate;
                        }
                    }

                    // stepped into the next month off the day grid: restart from its 1st
                    if( ( date.getDate() - 1 ) % incrDays > 0 ){
                        split = floorSOP( date, PERIOD_MONTH ).getTime() * ms;

                        // and drop the previous tick if the two would crowd (e.g. the 31st and the 1st)
                        if( split > prev && split - splits[count - 1]! < incr * 0.7 ) count--;
                    }

                    // never step back: a zone's calendar quirk mustn't loop forever
                    if( split <= prev || !step( splits, split, incr, scaleMin, scaleMax ) ) break;

                    prev = split;
                }
            }else if( isMo || isYr ){
                // months / years differ in length: step by an over-long increment, then snap to the period start
                const subDays  = isMo ? 32 : 366;
                const period   = isMo ? PERIOD_MONTH : PERIOD_YEAR;
                const fullIncr = ( isMo ? incr / mo : incr / y ) * subDays * d;

                // multiples of the increment in years (2000, 2005, …): k 365-day years back stay within that January;
                // months count from January
                const first = isYr ? minStartTs - minDate.getFullYear() % ( incr / y ) * 365 * d : minStartTs;

                for( let split = first; ; split += fullIncr ){
                    split = floorSOP( dateAt( split ), period ).getTime() * ms;

                    if( !step( splits, split, fullIncr, scaleMin, scaleMax ) ) break;
                }
            }else if( isHours ){
                const incrHours = incr / h;

                for( let split = minStartTs + incr * floor( minDate.getHours() / incrHours ); ; split += incr ){
                    // missed the hour grid across a DST shift: step back or forward an hour onto it
                    if( dateAt( split ).getHours() % incrHours > 0 )
                        split += dateAt( split - h ).getHours() % incrHours == 0 ? -h : h;

                    if( !step( splits, split, incr, scaleMin, scaleMax ) ) break;
                }
            }

            splits.length = count;
            return splits;
        };
    }

    return { incrs, stamps, splitsFor };
}

/** Time axis kits for timestamps in ms (`ms: 1`) and in seconds (`ms: 1e-3`, the default). */
export const timeKitMs: TimeAxisKit = FEAT_TIME && timeAxisKit( 1 );
export const timeKitS: TimeAxisKit  = FEAT_TIME && timeAxisKit( 1e-3 );

/** Compiles a stamp config's templates into formatters (rollover formats prefixed with the default in mode 1). */
export function compileStamps( stamps: uPlot.Axis.TimeValuesConfig, fmt: uPlot.DateFormatterFactory ): CompiledStamp[]{
    return stamps.map( s => {
        // a rollover format replaces the default (mode 0) or is appended to it (mode 1)
        const roll = ( tpl: string | undefined ) => tpl === undefined ? undefined : fmt( s[8] == 0 ? tpl : s[1] + tpl );

        return [ s[0], fmt( s[1] ), roll( s[2] ), roll( s[3] ), roll( s[4] ), roll( s[5] ), roll( s[6] ), roll( s[7] ) ];
    } );
}

// the first stamp whose min incr `incr` reaches, else the finest
function stampFor( stamps: CompiledStamp[], incr: number ){
    for( let i = 0; i < stamps.length; i++ ) if( incr >= stamps[i][0] ) return stamps[i];

    return stamps[stamps.length - 1];
}

/**
 * Tick labels from compiled stamps: the format of the coarsest unit that rolled over since the previous tick. The same
 * tick timestamps come back frame after frame: their dates, and their labels per format, are kept.
 */
export function timeAxisVals( tzDate: uPlot.LocalDateFromUnix, stamps: CompiledStamp[] ): uPlot.Axis.DynamicValues{
    const dateAt   = datesOf( tzDate );
    const labelers = new Map<DateFmt, ( ts: number ) => string>();

    function labeler( stamp: DateFmt ){
        let at = labelers.get( stamp );

        if( at === undefined ) labelers.set( stamp, at = memoKey( ( ts: number ) => stamp( dateAt( ts ) ), TICK_MEMO ) );

        return at;
    }

    // what the last call on each output labelled: as a window scrolls, most ticks stay, and their labels with them
    const last = new WeakMap<object, { incr: number, splits: ( number | undefined )[], labels: ( string | undefined )[] }>();

    return ( _u, splits, _axisIdx, _space, incr, out ) => {
        const s = stampFor( stamps, incr );

        let was = last.get( out );

        if( was === undefined ) last.set( out, was = { incr, splits: [], labels: [] } );

        const old = was.incr == incr ? was.splits.length : 0;

        was.incr = incr;

        // the index in the last call's ticks of the current one, and whether the previous tick's date parts are read
        let j     = 0;
        let dated = false;

        let prevYear = NaN;
        let prevMnth = NaN;
        let prevDate = NaN;
        let prevHour = NaN;
        let prevMins = NaN;
        let prevSecs = NaN;

        for( let i = 0; i < splits.length; i++ ){
            const split = splits[i];

            if( split === undefined ){
                out[i] = undefined;
                continue;
            }

            while( j < old && was.splits[j]! < split ) j++;

            // a label depends on its tick and the one before it
            if( j < old && was.splits[j] === split && ( i == 0 ? j == 0 : 0 < j && splits[i - 1] !== undefined && was.splits[j - 1] === splits[i - 1] ) ){
                out[i] = was.labels[j];
                dated  = false;
                continue;
            }

            let k = i - 1;

            while( !dated && 0 <= k && splits[k] === undefined ) k--;

            if( !dated && 0 <= k ){
                const date = dateAt( splits[k]! );
                prevYear   = date.getFullYear();
                prevMnth   = date.getMonth();
                prevDate   = date.getDate();
                prevHour   = date.getHours();
                prevMins   = date.getMinutes();
                prevSecs   = date.getSeconds();
            }

            dated = true;

            const date = dateAt( split );
            const year = date.getFullYear();
            const mnth = date.getMonth();
            const day  = date.getDate();
            const hour = date.getHours();
            const mins = date.getMinutes();
            const secs = date.getSeconds();

            const stamp = (
                year != prevYear && s[2] ||
                mnth != prevMnth && s[3] ||
                day  != prevDate && s[4] ||
                hour != prevHour && s[5] ||
                mins != prevMins && s[6] ||
                secs != prevSecs && s[7] ||
                s[1]
            );

            prevYear = year;
            prevMnth = mnth;
            prevDate = day;
            prevHour = hour;
            prevMins = mins;
            prevSecs = secs;

            out[i] = labeler( stamp )( split );
        }

        out.length = splits.length;

        // (copied once every tick is read: the loop looks back at the old ones)
        was.splits.length = was.labels.length = splits.length;

        for( let i = 0; i < splits.length; i++ ){
            was.splits[i] = splits[i];
            was.labels[i] = out[i] as string | undefined;
        }

        return out;
    };
}

/** Tick labels from one fixed template, kept per timestamp. */
export function timeAxisVal( tzDate: uPlot.LocalDateFromUnix, tpl: string ): uPlot.Axis.DynamicValues{
    const stamp   = fmtDate( tpl );
    const labelAt = memoKey( ( ts: number ) => stamp( tzDate( ts ) ), TICK_MEMO );

    return ( _u, splits, _axisIdx, _space, _incr, out ) => {
        for( let i = 0; i < splits.length; i++ ){
            const split = splits[i];
            out[i]      = split === undefined ? undefined : labelAt( split );
        }

        out.length = splits.length;
        return out;
    };
}

/** Default legend template for time x values. */
export const TIME_SERIES_TPL = '{YYYY}-{MM}-{DD} {h}:{mm}{aa}';

/** Legend formatter for time values, kept per value: the cursor passes the same points again and again. */
export function timeSeriesVal( tzDate: uPlot.LocalDateFromUnix, stamp: DateFmt ){
    const labelAt = memoKey( ( ts: number ) => stamp( tzDate( ts ) ), TICK_MEMO );

    return ( _u: uPlot, rawValue: number | null | undefined, _seriesIdx: number, dataIdx: number | undefined ): string =>
        dataIdx === undefined ? LEGEND_DISP : rawValue == null || rawValue !== rawValue ? "" : labelAt( rawValue );
}
