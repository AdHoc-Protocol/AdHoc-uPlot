import { abs, clamp, floor, inf, max, min } from '../math';
import { fnOrSelf, retArg0 } from '../utils';
import { column } from '../column';
import { bandOf, Chunks, colMax, colMin, columns, colX, Geom, rectH, rectV, seriesY, type Arr, type RectOp } from './utils';
import type { uPlot } from '../uPlot';

// a bar color from disp.fill / disp.stroke
type Color = CanvasRenderingContext2D['fillStyle'];

/** Per-bar colors: path chunks per distinct color, and the chunks each slot's bar goes into (undefined: no bar there). */
interface ColorPaths{
    byColor: Map<Color, Path2D[]>;
    atSlot: ( Chunks | undefined )[];
}

/**
 * Bars from `fillTo` (or the lower band edge) to each value. Width = narrowest gap between neighbouring x values ×
 * `size[0]`, clamped to [size[2], size[1]] css px. `disp` overrides x / size / y / colors per bar from callbacks;
 * its arrays are indexed by physical ring slot, like the data.
 *
 * Bars closer than 1 device px are merged per pixel column into rects covering what the column's bars cover (from the
 * baseline to the extreme values on both sides of it; band and y0 / y1 spans are joined where they overlap). Corner
 * radii are dropped there. Bars stay one by one when something needs each of them: `each` (it always gets every drawn
 * bar's own box), `disp` x0 / size / fill / stroke, or a non-linear x scale.
 */
export function bars( {
    align  = 0,
    size   = [ 0.6, inf, 1 ],
    gap    = 0,
    radius = 0,
    disp   = {},
    each,
}: uPlot.Series.BarsPathBuilderOpts = {} ): uPlot.Series.PathBuilder{
    // [value end, baseline end] radii
    const radiusFn  = fnOrSelf( typeof radius == 'number' ? [ radius, 0 ] satisfies uPlot.Series.BarsPathBuilderRadii : radius );
    const gapFactor = 1 - size[0];
    const maxWidCss = size[1] ?? inf;
    const minWidCss = size[2] ?? 1;
    const g         = new Geom();

    // scratch of one build, kept for the next: x values from fractions, each slot's color chunks
    const xAt: ( number | undefined )[]         = [];
    const fillSlots: ( Chunks | undefined )[]   = [];
    const strokeSlots: ( Chunks | undefined )[] = [];
    const colorChunks                           = new Map<Color, Chunks>();

    return ( u, seriesIdx, idx0, idx1 ) => {
        g.resolve( u, seriesIdx );

        const { pxRatio } = u;
        const { series, scaleX, scaleY, valToPosX, valToPosY, xOff, xDim, yOff, yDim, head, mask, hz } = g;
        const { x0: dispX0, size: dispSize, y0: dispY0, y1: dispY1 } = disp;

        const extraGap = gap * pxRatio;
        const radii    = radiusFn( u, seriesIdx );
        const dirX     = scaleX.dir * ( hz ? 1 : -1 );
        const rect     = hz ? rectH : rectV;

        const band   = bandOf( u, seriesIdx );
        const fillTo = series.fillTo( u, seriesIdx, band?.dir ?? 0 );
        let fillToY  = series.pxRound( valToPosY( fillTo, scaleY, yDim, yOff ) );

        // x positions and a uniform bar width may come from callbacks (bars then start at their x)
        const dispSized  = dispX0 !== undefined && dispSize !== undefined;
        const barAlign   = dispSized ? 1 : align;
        const dataX: Arr = !dispSized ? g.dataX :
                           dispX0.unit == 'fraction' ? fromFractions( dispX0.values( u, seriesIdx, idx0, idx1 ), u, scaleX.key, xOff, xDim, xAt ) :
                           dispX0.values( u, seriesIdx, idx0, idx1 );

        // y spans: up from the band's lower series, between two callback values, or from fillTo
        const yCallbacks         = band === undefined && dispY0 !== undefined && dispY1 !== undefined;
        // (column() copies hold NaN or null for gap values)
        const dataY: Arr              = yCallbacks ? dispY1.values( u, seriesIdx, idx0, idx1 ) : g.dataY;
        const dataY0: Arr | undefined = band !== undefined ? column( seriesY( u, band.series[1] ), u.series[band.series[1]], u.head, u.mask, idx0, idx1, 1 ) :
                                        yCallbacks ? dispY0.values( u, seriesIdx, idx0, idx1 ) : undefined;

        let strokeWidth = series.pxRound( series.width * pxRatio );

        // whether dense bars may merge: nothing needs them one by one, and spacing under 1 px leaves no room for a stroke
        const mergeable = !dispSized && each === undefined && disp.fill === undefined && g.kx === g.kx &&
                          idx1 - idx0 >= xDim && ( strokeWidth == 0 || strokeWidth >= 0.5 );

        // (a mergeable build only needs to know that the spacing is under 1 px, not how far under)
        const colWid  = colWidth( dataX, g.dataY, idx0, idx1, head, mask, valToPosX, scaleX, xDim, xOff, mergeable ? 1 : 0 );
        const dispWid = dispSized ? dispWidth( dispSize, u, seriesIdx, idx0, idx1, xDim, xOff, scaleX, valToPosX ) : 0;
        const rawGap  = dispSized ? colWid - dispWid + extraGap : colWid * gapFactor + extraGap;
        const gapPx   = rawGap < 1 ? 0 : rawGap;
        const inset   = gapPx > 0;

        if( strokeWidth >= ( dispSized ? dispWid : colWid - rawGap ) / 2 ) strokeWidth = 0;

        // with tight gaps, snapping makes the gap widths visibly uneven
        const snap   = gapPx < 5 ? retArg0 : series.pxRound;
        const barWid = snap( clamp( colWid - gapPx - ( inset ? strokeWidth : 0 ), minWidCss * pxRatio, maxWidCss * pxRatio ) );

        // left edge offset from the x position, by alignment (0 centered, ±1 to one side) and stroke inset
        const xShift = ( barAlign == 0 ? barWid / 2 : barAlign == dirX ? 0 : barWid ) -
                       barAlign * dirX * ( ( barAlign == 0 ? extraGap / 2 : 0 ) + ( inset ? strokeWidth / 2 : 0 ) );

        // path chunks for all bars, or per color when colors come per bar
        const fills   = disp.fill !== undefined && ( strokeWidth == 0 || disp.stroke !== undefined ) ? colorPaths( disp.fill.values( u, seriesIdx, idx0, idx1 ), fillSlots, colorChunks ) : undefined;
        const strokes = fills !== undefined && disp.stroke !== undefined && strokeWidth > 0 ? colorPaths( disp.stroke.values( u, seriesIdx, idx0, idx1 ), strokeSlots, colorChunks ) : undefined;
        const chunks  = new Chunks();

        const radVal     = ( hz ? radii[0] : radii[1] ) * barWid;
        const radBase    = ( hz ? radii[1] : radii[0] ) * barWid;
        const halfStroke = floor( strokeWidth / 2 );

        const merged = mergeable && strokeWidth == 0 && colWid < 1;

        if( merged ){
            // a column's rect is centered on its pixel; bars are bucketed by their centers
            const wid   = max( barWid, 1 );
            const shift = barWid / 2 - xShift;

            if( dataY0 === undefined )
                mergeColumns( g, idx0, idx1, shift, wid, fillToY, snap, chunks, rect );
            else
                mergeSpans( g, idx0, idx1, yCallbacks ? dataY : g.values( idx0, idx1 ), dataY0, fillTo, shift, wid, snap, chunks, rect );
        }else{
            // the loop reads a copy with no gap values in it (callback values have none)
            const ys = yCallbacks ? dataY : g.values( idx0, idx1 );

            for( let i = dirX == 1 ? idx0 : idx1; i >= idx0 && i <= idx1; i += dirX ){
                const p = head + i & mask;
                const y = ys[p];

                if( y == null || y !== y ) continue;

                if( dataY0 !== undefined ){
                    let y0 = dataY0[p] ?? 0;

                    if( y0 !== y0 ) y0 = 0;

                    if( y - y0 == 0 ) continue;

                    fillToY = valToPosY( y0, scaleY, yDim, yOff );
                }

                const yPos = valToPosY( y, scaleY, yDim, yOff );
                const lft  = snap( valToPosX( dataX[p] as number, scaleX, xDim, xOff ) - xShift );
                const btm  = snap( max( yPos, fillToY ) );
                const top  = snap( min( yPos, fillToY ) );
                const hgt  = btm - top; // includes the stroke

                if( y == fillTo ) continue;

                // negative bars round their baseline end
                const rv   = y < 0 ? radBase : radVal;
                const rb   = y < 0 ? radVal : radBase;
                const rTop = top + halfStroke;
                const rHgt = max( 0, hgt - strokeWidth );

                if( fills === undefined )
                    rect( chunks.next(), lft, rTop, barWid, rHgt, rv, rb );
                else{
                    const sp = strokes?.atSlot[p];
                    const fp = fills.atSlot[p];

                    if( sp ) rect( sp.next(), lft, rTop, barWid, rHgt, rv, rb );
                    if( fp ) rect( fp.next(), lft, rTop, barWid, rHgt, rv, rb );
                }

                // each() gets the bar box in screen order: (left, top, width, height)
                if( each !== undefined )
                    hz ?
                    each( u, seriesIdx, i, lft - strokeWidth / 2, top, barWid + strokeWidth, hgt ) :
                    each( u, seriesIdx, i, top, lft - strokeWidth / 2, hgt, barWid + strokeWidth );
            }
        }

        const stroked = strokeWidth > 0;
        const paths: uPlot.Series.Paths = {
            stroke: !stroked ? undefined : fills === undefined ? chunks.paths : strokes?.byColor ?? undefined,
            fill  : fills === undefined ? chunks.paths : fills.byColor,
            clip  : undefined,
            band  : undefined,
            flags : 0,
        };

        if( !stroked && fills === undefined ){
            // no stroke: fill with the stroke color (bars look solid), or the fill if there's no line
            paths._fill  = ( series.width == 0 ? series._fill : series._stroke ?? series._fill ) ?? undefined;
            paths._width = 0;
        }

        return paths;
    };
}

// bar width from disp.size: a fraction of the plot, or a width in x-scale units (linear scales)
function dispWidth( dispSize: uPlot.Series.BarsPathBuilderFacet, u: uPlot, seriesIdx: number, idx0: number, idx1: number, xDim: number, xOff: number, scaleX: uPlot.Scale.Resolved, valToPosX: uPlot.ValToPos ): number{
    const size0 = dispSize.values( u, seriesIdx, idx0, idx1 )[0] ?? 0;

    return dispSize.unit == 'fraction' ? size0 * xDim : valToPosX( size0, scaleX, xDim, xOff ) - valToPosX( 0, scaleX, xDim, xOff );
}

// dense bars from one baseline: per pixel column, from the lowest to the highest of its values and the baseline
function mergeColumns( g: Geom, idx0: number, idx1: number, shift: number, wid: number, baseY: number, snap: ( v: number ) => number, chunks: Chunks, rect: RectOp ): void{
    const bx = g.bx;

    // columns() buckets by rounded px: shifted so that a column holds the bar centers within one pixel
    g.bx = bx + shift - 0.5;

    const n = columns( g, idx0, idx1 );

    g.bx = bx;

    for( let k = 0; k < n; k++ ){
        const a   = g.posY( colMin[k] );
        const b   = g.posY( colMax[k] );
        const top = snap( min( a, b, baseY ) );
        const hgt = snap( max( a, b, baseY ) ) - top;

        if( hgt > 0 ) rect( chunks.next(), colX[k] + 0.5 - wid / 2, top, wid, hgt );
    }
}

// dense bars between two values each (band, y0 / y1): a column's spans that overlap are joined, so holes stay holes
function mergeSpans( g: Geom, idx0: number, idx1: number, ys: Arr, ys0: Arr, fillTo: number, shift: number, wid: number, snap: ( v: number ) => number, chunks: Chunks, rect: RectOp ): void{
    const { dataX: xs, head, mask } = g;

    // the open rect
    let col = NaN;
    let top = 0;
    let btm = 0;

    for( let i = idx0; i <= idx1; i++ ){
        const p = head + i & mask;
        const y = ys[p];

        if( y == null || y !== y || y === fillTo ) continue;

        let y0 = ys0[p] ?? 0;

        if( y0 !== y0 ) y0 = 0;

        if( y == y0 ) continue;

        const c  = floor( g.posX( xs[p] as number ) + shift );
        const a  = g.posY( y );
        const b  = g.posY( y0 );
        const lo = snap( min( a, b ) );
        const hi = snap( max( a, b ) );

        if( c === col && lo <= btm && hi >= top ){
            if( lo < top ) top = lo;
            if( hi > btm ) btm = hi;
            continue;
        }

        if( btm > top ) rect( chunks.next(), col + 0.5 - wid / 2, top, wid, btm - top );

        col = c;
        top = lo;
        btm = hi;
    }

    if( btm > top ) rect( chunks.next(), col + 0.5 - wid / 2, top, wid, btm - top );
}

// x values of positions given as fractions of the plot, into `out`
function fromFractions( pcts: readonly ( number | undefined )[], u: uPlot, key: string, xOff: number, xDim: number, out: ( number | undefined )[] ): Arr{
    out.length = pcts.length;

    for( let i = 0; i < pcts.length; i++ ){
        const pct = pcts[i];
        out[i]    = pct === undefined ? undefined : u.posToVal( xOff + pct * xDim, key, true );
    }

    return out;
}

// px width of the narrowest gap between neighbouring x values (with y data) in logical range [idx0, idx1]; the search
// ends at the first one under `enough`
function colWidth( dataX: Arr, dataY: Arr, idx0: number, idx1: number, head: number, mask: number, valToPosX: uPlot.ValToPos, scaleX: uPlot.Scale.Resolved, xDim: number, xOff: number, enough: number ): number{
    let colWid   = xDim;
    let minDelta = inf;
    let prev     = -1;

    for( let i = idx0; i <= idx1; i++ ){
        const p = head + i & mask;

        if( dataY[p] === undefined ) continue;

        if( prev > -1 ){
            const delta = abs( ( dataX[p] as number ) - ( dataX[prev] as number ) );

            if( delta < minDelta ){
                minDelta = delta;
                colWid   = abs( valToPosX( dataX[p] as number, scaleX, xDim, xOff ) - valToPosX( dataX[prev] as number, scaleX, xDim, xOff ) );

                if( colWid < enough ) break;
            }
        }

        prev = p;
    }

    return colWid;
}

// chunks per color, and in `atSlot` each slot's; `chunks` is scratch
function colorPaths( colors: readonly ( Color | undefined )[], atSlot: ( Chunks | undefined )[], chunks: Map<Color, Chunks> ): ColorPaths{
    const byColor = new Map<Color, Path2D[]>();

    atSlot.length = colors.length;
    chunks.clear();

    for( let i = 0; i < colors.length; i++ ){
        const c = colors[i];

        let ch = c === undefined ? undefined : chunks.get( c );

        if( c !== undefined && ch === undefined ){
            chunks.set( c, ch = new Chunks() );
            byColor.set( c, ch.paths );
        }

        atSlot[i] = ch;
    }

    return { byColor, atSlot };
}
