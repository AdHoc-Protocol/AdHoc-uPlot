// Math aliases (they minify to short local names) and the rounding / precision helpers scales and axes share.

const M: Math = Math;

export const PI: number            = M.PI;
export const abs: typeof M.abs     = M.abs;
export const floor: typeof M.floor = M.floor;
export const round: typeof M.round = M.round;
export const fround: typeof M.fround = M.fround;
export const ceil: typeof M.ceil   = M.ceil;
export const min: typeof M.min     = M.min;
export const max: typeof M.max     = M.max;
export const pow: typeof M.pow     = M.pow;
export const sqrt: typeof M.sqrt   = M.sqrt;
export const sign: typeof M.sign   = M.sign;
export const log10: typeof M.log10 = M.log10;
export const log2: typeof M.log2   = M.log2;
export const inf: number           = Infinity;

/** sinh / asinh with a linear zone of half-width `linthresh` around zero (asinh scales). */
export const sinh  = ( v: number, linthresh = 1 ): number => M.sinh( v ) * linthresh;
export const asinh = ( v: number, linthresh = 1 ): number => M.asinh( v / linthresh );

export function clamp( num: number, lo: number, hi: number ): number{
    return min( max( num, lo ), hi );
}

/** Rounds to `dec` decimals, nudged by an epsilon so values like 1.005 round up as written. */
export function roundDec( val: number, dec = 0 ): number{
    if( Number.isInteger( val ) ) return val;

    const p = 10 ** dec;

    return round( val * p * ( 1 + Number.EPSILON ) ) / p;
}

/** Known decimal precision of generated tick increments (e.g. 0.25 → 2), filled by genIncrs. */
export const fixedDec: Map<number, number> = new Map();

/** Decimal places of a number as written (0.25 → 2, 1.5e-7 → 8). */
export function guessDec( num: number ): number{
    const [ digits, exp = "0" ] = ( "" + num ).split( "e" );

    return max( 0, ( digits.split( "." )[1] ?? "" ).length - +exp );
}

// float noise like 0.30000000000000004 or 17999.204999999998: a run of 6+ zeros or nines after the point
const FLOAT_NOISE = /\.\d*?(?=9{6,}|0{6,})/gm;

/** Strips float noise: 17999.204999999998 → 17999.205. */
function fixFloat( val: number ): number{
    if( Number.isInteger( val ) || fixedDec.has( val ) ) return val;

    const str   = `${ val }`;
    const match = str.match( FLOAT_NOISE );

    if( match == null ) return val;

    if( str.indexOf( 'e-' ) != -1 ){
        const [ num, exp ] = str.split( 'e' );
        return +`${ fixFloat( +num ) }e${ exp }`;
    }

    return roundDec( val, match[0].length - 1 );
}

// num snapped to a multiple of incr by `snap` (round / ceil / floor of num / incr), stripping the float noise division introduces
function incrSnap( snap: ( v: number ) => number, num: number, incr: number, noNoise: boolean ){
    return noNoise ? fixFloat( snap( fixFloat( num / incr ) ) * incr ) : snap( num / incr ) * incr;
}

/** Rounds to the nearest multiple of `incr`. */
export function incrRound( num: number, incr: number, noNoise = true ): number{
    return incrSnap( roundDec, num, incr, noNoise );
}

export function incrRoundUp( num: number, incr: number, noNoise = true ): number{
    return incrSnap( ceil, num, incr, noNoise );
}

export function incrRoundDn( num: number, incr: number, noNoise = true ): number{
    return incrSnap( floor, num, incr, noNoise );
}
