// Date formatting from {TOKEN} templates, and time zone support: a Date whose calendar getters read
// the wall clock of another IANA zone, plus snapping to the start of a day / month / year.

import { FEAT_TIME } from './feats';

/** Localized month and weekday names used by the formatter. */
interface DateNames{
    MMMM: string[];
    MMM: string[];
    WWWW: string[];
    WWW: string[];
}

const MONTHS   = [ "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December" ];
const WEEKDAYS = [ "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" ];

const short3 = ( name: string ) => name.slice( 0, 3 );

const engNames: DateNames = {
    MMMM: MONTHS,
    MMM : FEAT_TIME && MONTHS.map( short3 ),
    WWWW: WEEKDAYS,
    WWW : FEAT_TIME && WEEKDAYS.map( short3 ),
};

// Period constants used for axis splitting and alignment
export const PERIOD_DAY   = 3;
export const PERIOD_MONTH = 4;
export const PERIOD_YEAR  = 5;

const zeroPad2 = ( n: number ) => ( n < 10 ? '0' : '' ) + n;
const zeroPad3 = ( n: number ) => ( n < 10 ? '00' : n < 100 ? '0' : '' ) + n;

// days before each month in a common year
const DAYS_BEFORE = [ 0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334 ];

const isLeap = ( y: number ) => y % 4 == 0 && ( y % 100 != 0 || y % 400 == 0 );

/** Day of the year (1-366). */
function getDayOfYear( date: Date ){
    const m = date.getMonth();
    return DAYS_BEFORE[m] + ( m > 1 && isLeap( date.getFullYear() ) ? 1 : 0 ) + date.getDate();
}

const isPm = ( d: Date ) => d.getHours() >= 12;

type SubFn = ( d: Date, names: DateNames ) => string | number;

// template token → value
const SUBS: Record<string, SubFn> = {
    YYYY: d => d.getFullYear(),
    YY  : d => ( d.getFullYear() + '' ).slice( 2 ),
    MMMM: ( d, n ) => n.MMMM[d.getMonth()],
    MMM : ( d, n ) => n.MMM[d.getMonth()],
    MM  : d => zeroPad2( d.getMonth() + 1 ),
    M   : d => d.getMonth() + 1,
    DD  : d => zeroPad2( d.getDate() ),
    D   : d => d.getDate(),
    WWWW: ( d, n ) => n.WWWW[d.getDay()],
    WWW : ( d, n ) => n.WWW[d.getDay()],
    HH  : d => zeroPad2( d.getHours() ),
    H   : d => d.getHours(),
    h   : d => {
        const h = d.getHours();
        return h == 0 ? 12 : h > 12 ? h - 12 : h;
    },
    AA  : d => isPm( d ) ? 'PM' : 'AM',
    aa  : d => isPm( d ) ? 'pm' : 'am',
    a   : d => isPm( d ) ? 'p' : 'a',
    mm  : d => zeroPad2( d.getMinutes() ),
    m   : d => d.getMinutes(),
    ss  : d => zeroPad2( d.getSeconds() ),
    s   : d => d.getSeconds(),
    fff : d => zeroPad3( d.getMilliseconds() ),
};

/**
 * Compiles a template into a formatter: the template is parsed once, formatting only concatenates.
 * Tokens: YYYY, YY, MMMM, MMM, MM, M, DD, D, WWWW, WWW, HH, H, h, AA, aa, a, mm, m, ss, s, fff - e.g.
 * `fmtDate("At {h}:{mm}{aa} on {MMM} {D}")` → "At 2:30pm on Oct 5". `names` localizes month / weekday names.
 */
export function fmtDate( tpl: string, names: DateNames = engNames ): ( d: Date ) => string{
    const parts: ( string | SubFn )[] = [];

    // an unknown token, and a brace that opens none, stay as written
    for( const match of tpl.matchAll( /\{([a-z]+)\}|[^{]+|\{/gi ) )
        parts.push( match[1] !== undefined && Object.hasOwn( SUBS, match[1] ) ? SUBS[match[1]] : match[0] );

    return ( d: Date ) => {
        let out = '';

        for( let i = 0; i < parts.length; i++ ){
            const part = parts[i];
            out += typeof part == 'string' ? part : part( d, names );
        }

        return out;
    };
}

const LOCAL_TZ = new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** A Date reading the wall clock of `tz`: a native Date for the local zone, else a (slower) DateZoned. */
export function tzDate( dateOrTs: number | string | Date, tz: string = LOCAL_TZ ): Date{
    return !tz || tz === LOCAL_TZ ? new Date( dateOrTs ) : new DateZoned( dateOrTs ).setTimeZone( tz );
}

// per zone: its offset formatter and the offsets of the UTC days that hold one offset from start to end
interface Zone{
    format: ( ts: number ) => string;
    days: Map<number, number>;
}

const zones = new Map<string, Zone>();

const DAY_MS = 864e5;

// days kept per zone, cleared whole when full
const MAX_DAYS = 1024;

function zoneOf( tz: string ){
    let zone = zones.get( tz );

    if( zone === undefined ){
        // 'longOffset' prints the zone's offset: "…, GMT+05:00"
        const formatter = new Intl.DateTimeFormat( "en-US", { hour: 'numeric', timeZoneName: 'longOffset', timeZone: tz } );
        zones.set( tz, zone = { format: formatter.format.bind( formatter ), days: new Map() } );
    }

    return zone;
}

// A zero offset prints as a bare "GMT", negative ones may use "−" (U+2212), and local mean time (before the zone's
// standard time, ~1900) has seconds: "GMT−04:56:02".
const OFFSET_RE = /GMT(?:([+\-\u2212])(\d+):(\d+)(?::(\d+))?)?/;

// minutes from the zone's wall clock to UTC at instant ts (GMT+01:00 → -60), as Date.getTimezoneOffset counts
function readOffset( zone: Zone, ts: number ){
    const str = zone.format( ts );
    const m   = OFFSET_RE.exec( str );

    if( m == null ) throw new Error( "uPlot.tzDate: unexpected date format: " + str );

    return m[1] === undefined ? 0 : ( m[1] == '+' ? -1 : 1 ) * ( 60 * +m[2] + +m[3] + ( m[4] === undefined ? 0 : +m[4] / 60 ) );
}

// Intl costs microseconds and zoned dates are made every pan frame: a day whose ends agree (nearly all of them; no
// zone changes its offset twice within one) is asked once, a day with a change in it instant by instant
function offsetAt( tz: string, ts: number ){
    const zone = zoneOf( tz );
    const day  = Math.floor( ts / DAY_MS );

    let off = zone.days.get( day );

    if( off === undefined ){
        const first = readOffset( zone, day * DAY_MS );

        if( zone.days.size >= MAX_DAYS ) zone.days.clear();

        zone.days.set( day, off = first == readOffset( zone, day * DAY_MS + DAY_MS - 1 ) ? first : NaN );
    }

    return off === off ? off : readOffset( zone, ts );
}

/**
 * A Date whose calendar getters read the wall clock of a time zone: the UTC getters of a second Date shifted by the
 * zone's offset at this instant.
 */
class DateZoned extends Date{
    public tz: string | undefined = undefined;
    // undefined until a zone is set
    #wall: Date | undefined       = undefined;
    #off                          = 0;

    constructor( value: number | string | Date | DateZoned ){
        super( value );

        if( !( value instanceof DateZoned ) ) return;

        this.tz    = value.tz;
        this.#wall = value.#wall;
        this.#off  = value.#off;
    }

    setTimeZone( tz: string ): DateZoned{
        this.tz = tz || LOCAL_TZ;

        const ts = this.getTime();

        this.#off  = tz === 'UTC' || tz === 'Etc/UTC' ? 0 : offsetAt( this.tz, ts );
        this.#wall = new Date( ts - this.#off * 60e3 );

        return this;
    }

    override getFullYear(){ return this.#wall === undefined ? super.getFullYear() : this.#wall.getUTCFullYear(); }

    override getMonth(){ return this.#wall === undefined ? super.getMonth() : this.#wall.getUTCMonth(); }

    override getDate(){ return this.#wall === undefined ? super.getDate() : this.#wall.getUTCDate(); }

    override getHours(){ return this.#wall === undefined ? super.getHours() : this.#wall.getUTCHours(); }

    override getMinutes(){ return this.#wall === undefined ? super.getMinutes() : this.#wall.getUTCMinutes(); }

    override getSeconds(){ return this.#wall === undefined ? super.getSeconds() : this.#wall.getUTCSeconds(); }

    override getMilliseconds(){ return this.#wall === undefined ? super.getMilliseconds() : this.#wall.getUTCMilliseconds(); }

    override getDay(){ return this.#wall === undefined ? super.getDay() : this.#wall.getUTCDay(); }

    // minutes from the zone's wall clock to UTC, as the native getter (GMT+01:00 → -60, GMT−05:00 → 300)
    override getTimezoneOffset(){ return this.#wall === undefined ? super.getTimezoneOffset() : this.#off; }
}

function zonedAt( ts: number, tz: string ){
    return new DateZoned( ts ).setTimeZone( tz );
}

/** Snaps a date to the start of its day / month / year in its zone, landing on midnight across DST shifts. */
export function floorSOP( dz: Date, per: number ): Date{
    // a plain Date is local time: the native one reads it without formatting and parsing a zoned string
    const tz   = dz instanceof DateZoned ? dz.tz || LOCAL_TZ : undefined;
    const days = per === PERIOD_MONTH ? dz.getDate() - 1 : per === PERIOD_YEAR ? getDayOfYear( dz ) - 1 : 0;

    // assuming 24 h days
    const start = dz.getTime() - (
        dz.getMilliseconds() +
        dz.getSeconds() * 1e3 +
        dz.getMinutes() * 60e3 +
        dz.getHours() * 3600e3 +
        days * 24 * 3600e3
    );

    const result = tz === undefined ? new Date( start ) : zonedAt( start, tz );
    const mins   = result.getHours() * 60 + result.getMinutes();

    if( mins == 0 ) return result;

    // a DST shift on the way landed beside midnight (an hour, or half of one): move to the nearest one
    const midnight = start + ( mins > 720 ? 1440 - mins : -mins ) * 60e3;

    const snapped  = tz === undefined ? new Date( midnight ) : zonedAt( midnight, tz );

    // midnight itself skipped: the day starts at the time landed on, the one before it belongs to the previous day
    return mins <= 720 && snapped.getHours() >= 12 ? result : snapped;
}
