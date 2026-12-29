import { PI, roundDec } from '../math';
import { BAND_CLIP_FILL, BAND_CLIP_STROKE, Chunks, Geom, rectH } from './utils';
import type { uPlot } from '../uPlot';

/** Point markers: a circle per value (or per index in `filtIdxs`), clipped to the plot box grown by a diameter. */
export function points(){
    const g = new Geom();

    return ( u: uPlot, seriesIdx: number, idx0: number, idx1: number, filtIdxs?: number[] | undefined ): uPlot.Series.Points.Paths => {
        g.resolve( u, seriesIdx );

        const pts     = g.series.points;
        const ptWidth = pts.width;
        const ptSize  = pts.size;
        const width   = roundDec( ptWidth * u.pxRatio, 3 );
        const rad     = ( ptSize - ptWidth ) / 2 * u.pxRatio;
        const dia     = roundDec( rad * 2, 3 );
        const chunks  = new Chunks();
        const clip    = new Path2D();
        const bb      = u.bbox;

        rectH( clip, bb.left - dia, bb.top - dia, bb.width + dia * 2, bb.height + dia * 2 );

        const ys = g.values( idx0, idx1 );

        if( filtIdxs !== undefined )
            for( const i of filtIdxs ) addPoint( g, ys, chunks, i, rad );
        else
            for( let i = idx0; i <= idx1; i++ ) addPoint( g, ys, chunks, i, rad );

        return {
            stroke: width > 0 ? chunks.paths : undefined,
            fill  : chunks.paths,
            clip,
            flags: BAND_CLIP_FILL | BAND_CLIP_STROKE,
        };
    };
}

function addPoint( g: Geom, ys: Geom['dataY'], chunks: Chunks, i: number, rad: number ){
    const p = g.head + i & g.mask;
    const v = ys[p];

    if( v == null || v !== v ) return;

    const x    = g.pxX( g.dataX[p] as number );
    const y    = g.pxY( v );
    const path = chunks.next();

    if( g.hz ){
        path.moveTo( x + rad, y );
        path.arc( x, y, rad, 0, PI * 2 );
    }else{
        path.moveTo( y, x + rad );
        path.arc( y, x, rad, 0, PI * 2 );
    }
}
