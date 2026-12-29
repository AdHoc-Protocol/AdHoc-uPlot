import { PI, roundDec } from '../math';
import { Chunks, Geom } from './utils';
import type { uPlot } from '../uPlot';

/**
 * Markers of a series with its own columns (`series.xy`): a circle per point, its diameter in css px from `xy.size`, else
 * `points.size`. With a `palette`, each is filled with the color `xy.color` indexes.
 */
export function scatter( opts?: { palette?: CanvasRenderingContext2D['fillStyle'][] } ){
    const g       = new Geom();
    const palette = opts?.palette;

    return ( u: uPlot, seriesIdx: number ): uPlot.Series.Paths | undefined => {
        g.resolve( u, seriesIdx );

        const series = g.series;
        const xy     = series.xy;

        if( xy === undefined ) return undefined;

        const { x, y, size, color } = xy;
        const dia                   = series.points.size;
        const toRad                 = u.pxRatio / 2;
        const all                   = new Chunks();
        const byColor: Chunks[]     = [];

        for( let i = 0; i < x.length; i++ ){
            const px  = g.posX( x[i] );
            const py  = g.posY( y[i] );
            const rad = ( size === undefined ? dia : size[i] ) * toRad;

            // negated: also skips NaN
            if( !( px + rad >= g.xOff && px - rad <= g.xOff + g.xDim && py + rad >= g.yOff && py - rad <= g.yOff + g.yDim && rad > 0 ) ) continue;

            const chunks = palette === undefined || color === undefined ? all : byColor[color[i]] ??= new Chunks();
            const path   = chunks.next();
            const cx     = g.hz ? px : py;
            const cy     = g.hz ? py : px;

            path.moveTo( cx + rad, cy );
            path.arc( cx, cy, rad, 0, PI * 2 );
        }

        const width = roundDec( series.width * u.pxRatio, 3 );

        if( palette === undefined || color === undefined )
            return { stroke: width > 0 ? all.paths : undefined, fill: all.paths };

        const fill            = new Map<CanvasRenderingContext2D['fillStyle'], Path2D[]>();
        const stroke: Path2D[] = [];

        byColor.forEach( ( chunks, c ) => {
            fill.set( palette[c], chunks.paths );
            stroke.push( ...chunks.paths );
        } );

        return { stroke: width > 0 ? stroke : undefined, fill };
    };
}
