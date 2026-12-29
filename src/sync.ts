// Cursor sync groups: charts sharing a key relay cursor moves, double-click resets and series toggles to each other.

/** Anything that receives sync events (a uPlot instance). */
export interface SyncablePlot{
    /**
     * Receives an event: `mousemove` - cursor (x, y) in the sender's css px over its plot of size (w, h) and its hovered
     * index i; `dblclick` - scale reset; `xrange` - the sender's x range [x, y] after a pan / zoom gesture (charts with
     * `cursor.sync.x`); `setSeries` - series i (undefined: all) with `opts` { show, focus }.
     */
    pub( type: string, client: SyncablePlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: object ): void;
}

export interface SyncGroup{
    key: string | undefined;
    plots: SyncablePlot[];
    sub: ( plot: SyncablePlot ) => void;
    unsub: ( plot: SyncablePlot ) => void;
    /** Relays an event from `self` to every other plot in the group. */
    pub: ( type: string, self: SyncablePlot, x: number, y: number, w: number, h: number, i: number | undefined, opts?: object ) => void;
}

/** Active groups by key. */
const syncs: Record<string, SyncGroup> = {};

/** The group for `key`, created on first use; an undefined key gets a private, unregistered group. */
export function _sync( key: string | undefined ): SyncGroup{
    let group = key !== undefined ? syncs[key] : undefined;

    if( group === undefined ){
        const plots: SyncablePlot[] = [];

        group = {
            key,
            plots,
            sub( plot ){
                plots.push( plot );
            },
            unsub( plot ){
                const i = plots.indexOf( plot );

                if( i >= 0 ) plots.splice( i, 1 );
            },
            pub( type, self, x, y, w, h, i, opts ){
                for( let j = 0; j < plots.length; j++ ) if( plots[j] !== self ) plots[j].pub( type, self, x, y, w, h, i, opts );
            },
        };

        if( key !== undefined ) syncs[key] = group;
    }

    return group;
}
