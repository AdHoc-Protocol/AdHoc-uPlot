// Functional and object helpers.

/** The callback member of a value-or-callback option type. */
export type FnOf<T> = Extract<NonNullable<T>, ( ...args: never[] ) => unknown>;

/** A value-or-callback option as its callback; a value becomes a callback returning it. */
export function fnOrSelf<T>( v: T ): FnOf<T>;
export function fnOrSelf( v: unknown ){
    return typeof v == "function" ? v : () => v;
}

export const noop     = (): void => {};
export const retArg0  = <T>( _0: T ): T => _0;
export const retArg1  = <T, U>( _0: T, _1: U ): U => _1;
export const retUndef = ( _: unknown ): undefined => undefined;
export const retTrue  = ( _: unknown ): true => true;

// shared empties: no allocation when a default is needed
export const EMPTY_ARR: never[]                                  = [];
export const noRange: [ number | undefined, number | undefined ] = [ undefined, undefined ];

/** Throws a uPlot error: for states the types can't rule out but the runtime never reaches. */
export function fail( msg: string ): never{
    throw new Error( "uPlot: " + msg );
}

/** The own enumerable keys of o, typed as its keys. */
export function keysOf<T extends object>( o: T ): ( keyof T )[]{
    return Object.keys( o ) as ( keyof T )[];
}

export const isUndef = ( v: unknown ): v is undefined => v === undefined;
export const isStr   = ( v: unknown ): v is string => typeof v == 'string';

export const microTask: typeof queueMicrotask = queueMicrotask;

/**
 * `fn` remembered per key: labels of ticks and hovered values, which come back frame after frame. Cleared whole at `max`
 * entries; the keys come in runs, so a full cache is a stale one.
 */
export function memoKey<K, T>( fn: ( k: K ) => T, max = 1024 ): ( k: K ) => T{
    const m = new Map<K, T>();

    return k => {
        let v = m.get( k );

        if( v === undefined ){
            if( m.size >= max ) m.clear();
            m.set( k, v = fn( k ) );
        }

        return v;
    };
}

/** An object viewed by key. */
type AnyObject = Record<string, unknown>;

/** Plain object (`{}` literal or `Object.create(null)`), not arrays, class instances or DOM nodes. */
function isObj( v: unknown ): v is AnyObject{
    if( v == null ) return false;

    const c = ( v as object ).constructor;

    return c === undefined || c === Object;
}

/** Deep copy of plain objects and arrays; other values, typed arrays (they hold data) among them, returned as-is. */
export function copy<T>( o: T ): T{
    if( Array.isArray( o ) ){
        // arrays of primitives (the common case) copy shallowly
        const first = o.find( v => v != null );

        if( Array.isArray( first ) || isObj( first ) ){
            const out = Array( o.length );
            for( let i = 0; i < o.length; i++ ) out[i] = copy( o[i] );
            return out as T;
        }

        return o.slice() as T;
    }

    if( isObj( o ) ){
        const out: AnyObject = {};

        for( const k in o )
            if( Object.hasOwn( o, k ) && k !== "__proto__" ) out[k] = copy( o[k] );

        return out as T;
    }

    return o;
}

// a merge source; null / undefined ones are skipped
type Src = object | undefined;

/** Deep-merges copies of `sources` into `targ` (nested plain objects merge, everything else replaces). */
export function assign<T extends object, A extends Src>( targ: T, a: A ): T & NonNullable<A>;
export function assign<T extends object, A extends Src, B extends Src>( targ: T, a: A, b: B ): T & NonNullable<A> & NonNullable<B>;
export function assign<T extends object, A extends Src, B extends Src, C extends Src>( targ: T, a: A, b: B, c: C ): T & NonNullable<A> & NonNullable<B> & NonNullable<C>;
export function assign( targ: object, ...sources: Src[] ): object{
    const t = targ as AnyObject;

    for( const src of sources ){
        if( src === undefined ) continue;

        const s = src as AnyObject;

        for( const key in s )
            if( Object.hasOwn( s, key ) && key !== "__proto__" ){
                const tv = t[key];
                const sv = s[key];

                if( isObj( tv ) && isObj( sv ) )
                    assign( tv, sv );
                else
                    t[key] = copy( sv );
            }
    }

    return targ;
}
