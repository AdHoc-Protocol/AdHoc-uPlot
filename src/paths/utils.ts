// Shared machinery of the path builders: build geometry, value → px, pixel-column summaries of dense data,
// gap finding / clipping, fill & band closing, and the orientation-aware drawing primitives behind `orient()`.

import { abs, fround, incrRound, max, min, round, sqrt } from '../math';
import { FEAT_MAX_GAP } from '../feats';
import { retArg0 } from '../utils';
import { hasValue } from '../data';
import { column, mixedColumns, releaseColumns } from '../column';
import { mmIndex, type MinMaxIndex, mmNextGap, mmOut, mmQuery } from '../minMaxIndex';
import type { uPlot } from '../uPlot';

export const BAND_CLIP_FILL   = 1;
export const BAND_CLIP_STROKE = 2;

export type Arr = ArrayLike<number | null | undefined>;

// series si's x / y column: the shared x and its own y, or its own xy columns
export function seriesX( u: uPlot, si: number ): Arr{
    return u.series[si].xy?.x ?? u._data[0];
}

export function seriesY( u: uPlot, si: number ): Arr{
    return u.series[si].xy?.y ?? u._data[si];
}

// ---- orientation-aware primitives (public, via orient()) ----

export type MoveToOp        = ( p: Path2D, x: number, y: number ) => void;
export type LineToOp        = ( p: Path2D, x: number, y: number ) => void;
export type RectOp          = ( p: Path2D, x: number, y: number, w: number, h: number, endRad?: number, baseRad?: number ) => void;
export type ArcOp           = ( p: Path2D, x: number, y: number, r: number, startAngle: number, endAngle: number ) => void;
export type BezierCurveToOp = ( p: Path2D, cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number ) => void;

// dataX / dataY are the raw columns (ring buffers: logical i at [(u.head + i) & u.mask]; null, NaN and
// series.gapValue are gaps)
export type OrientCallback<T = unknown> = (
    series: uPlot.Series.Resolved,
    dataX: Arr,
    dataY: Arr,
    scaleX: uPlot.Scale.Resolved,
    scaleY: uPlot.Scale.Resolved,
    valToPosX: uPlot.ValToPos,
    valToPosY: uPlot.ValToPos,
    xOff: number,
    yOff: number,
    xDim: number,
    yDim: number,
    moveTo: MoveToOp,
    lineTo: LineToOp,
    rect: RectOp,
    arc: ArcOp,
    bezierCurveTo: BezierCurveToOp,
) => T;

/**
 * Calls `cb` with the series' raw data, its scales and plot box (canvas px) swapped into x / y roles, plus drawing
 * primitives that swap coordinates back for vertical charts - so one builder serves both orientations.
 * Arrays are raw ring buffers: read logical index i at `[(u.head + i) & u.mask]`.
 */
export function orient<T>( u: uPlot, seriesIdx: number, cb: OrientCallback<T> ): T{
    const series = u.series[seriesIdx];
    const sx     = u.scales[u.series[0].scale];
    const sy     = u.scales[series.scale];
    const dx     = seriesX( u, seriesIdx );
    const dy     = seriesY( u, seriesIdx );
    const { left, top, width, height } = u.bbox;

    return sx.ori == 'horizontal' ?
           cb( series, dx, dy, sx, sy, u.valToPosH, u.valToPosV, left, top, width, height, moveToH, lineToH, rectH, arcH, bezierCurveToH ) :
           cb( series, dx, dy, sx, sy, u.valToPosV, u.valToPosH, top, left, height, width, moveToV, lineToV, rectV, arcV, bezierCurveToV );
}

// ---- build geometry ----

// Geoms holding a chart's series, data and position functions since their last build
const resolved = new Set<Geom>();

/** Drops them (on destroy): builders are often shared between charts and would keep a destroyed one alive. */
export function releaseGeoms(): void{
    for( const g of resolved ) g.release();

    resolved.clear();
    releaseColumns();
    pxScratch = new Float32Array( 0 );
}

/**
 * The `orient()` view of one series for one build, resolved in place: each builder factory owns one, so builds
 * allocate nothing for it. `kx`/`bx` (`ky`/`by`) make value → px affine for linear and ordinal scales
 * (px = k * v + b); k is NaN for log / asinh / custom scales, which go through valToPos.
 */
export class Geom{
    series!: uPlot.Series.Resolved;
    dataX!: Arr;
    dataY!: Arr;
    scaleX!: uPlot.Scale.Resolved;
    scaleY!: uPlot.Scale.Resolved;
    valToPosX!: uPlot.ValToPos;
    valToPosY!: uPlot.ValToPos;
    pxRound!: ( v: number ) => number;
    xOff = 0;
    yOff = 0;
    xDim = 0;
    yDim = 0;
    /** x runs horizontally */
    hz   = true;
    /** logical index step that walks the screen left → right (top → bottom when vertical) */
    dir  = 1;
    head = 0;
    mask = 0;
    /** the series' gapValue (NaN: none) and maxGap (Infinity: none) */
    gap: number    = NaN;
    maxGap: number = Infinity;
    kx   = 0;
    bx   = 0;
    ky   = 0;
    by   = 0;

    resolve( u: uPlot, seriesIdx: number ): this{
        resolved.add( this );

        const series  = u.series[seriesIdx];
        const sx      = u.scales[u.series[0].scale];
        const sy      = u.scales[series.scale];
        const bb      = u.bbox;
        const hz      = sx.ori == 'horizontal';

        this.series    = series;
        this.dataX     = seriesX( u, seriesIdx );
        this.dataY     = seriesY( u, seriesIdx );
        this.scaleX    = sx;
        this.scaleY    = sy;
        this.valToPosX = hz ? u.valToPosH : u.valToPosV;
        this.valToPosY = hz ? u.valToPosV : u.valToPosH;
        this.xOff      = hz ? bb.left : bb.top;
        this.yOff      = hz ? bb.top : bb.left;
        this.xDim      = hz ? bb.width : bb.height;
        this.yDim      = hz ? bb.height : bb.width;
        this.hz        = hz;
        this.dir       = sx.dir * ( hz ? 1 : -1 );
        this.head      = u.head;
        this.mask      = u.mask;
        this.pxRound   = series.pxRound;
        this.gap       = series.gapValue;
        this.maxGap    = series.maxGap;

        // value → px is affine for linear & ordinal scales: dim * (v - _min) / (_max - _min), mirrored when the
        // axis runs against its natural direction (h: right, v: up)
        const kx = this.xDim / ( sx._max - sx._min );
        const ky = this.yDim / ( sy._max - sy._min );
        const fx = hz == ( sx.dir == -1 );
        const fy = hz != ( sy.dir == -1 );
        const lx = sx.distr == 'linear' || sx.distr == 'ordinal';
        const ly = sy.distr == 'linear' || sy.distr == 'ordinal';

        this.kx = lx ? ( fx ? -kx : kx ) : NaN;
        this.bx = fx ? this.xOff + this.xDim + sx._min * kx : this.xOff - sx._min * kx;
        this.ky = ly ? ( fy ? -ky : ky ) : NaN;
        this.by = fy ? this.yOff + this.yDim + sy._min * ky : this.yOff - sy._min * ky;

        return this;
    }

    /** dataY for reading logical range [idx0, idx1] in a per-point loop (see column()): gap values are NaN there. */
    values( idx0: number, idx1: number ): Arr{
        return column( this.dataY, this, this.head, this.mask, idx0, idx1 );
    }

    /** `gap` under the name column() asks for. */
    get gapValue(): number{ return this.gap; }

    /** Forgets the chart it was last resolved for. */
    release(): void{
        this.series    = this.dataX = this.dataY = this.scaleX = this.scaleY = undefined!;
        this.valToPosX = this.valToPosY = undefined!;
    }

    /** x value → canvas px, unrounded */
    posX( v: number ): number{
        return this.kx === this.kx ? this.kx * v + this.bx : this.valToPosX( v, this.scaleX, this.xDim, this.xOff );
    }

    /** y value → canvas px, unrounded */
    posY( v: number ): number{
        return this.ky === this.ky ? this.ky * v + this.by : this.valToPosY( v, this.scaleY, this.yDim, this.yOff );
    }

    pxX( v: number ): number{ return this.pxRound( this.posX( v ) ); }

    pxY( v: number ): number{ return this.pxRound( this.posY( v ) ); }

    /** Appends (x, y) in this geometry's orientation. */
    lineTo( p: Path2D, x: number, y: number ): void{
        this.hz ? p.lineTo( x, y ) : p.lineTo( y, x );
    }

    /** Appends (x, y) to the line being built (see newLine), in this geometry's orientation. */
    vertex( x: number, y: number ): void{
        this.hz ? addVertex( x, y ) : addVertex( y, x );
    }
}

/**
 * Closed shapes (markers, bars) split over Path2D chunks of at most 256: Skia rasterizes one path of thousands of
 * subpaths superlinearly (20K circles: ~2.3 s as one path, ~60 ms in chunks).
 */
export class Chunks{
    readonly paths: Path2D[] = [];
    private n = 0;

    /** The path for the next shape. */
    next(): Path2D{
        if( ( this.n++ & 255 ) == 0 ) this.paths.push( new Path2D() );

        return this.paths[this.paths.length - 1];
    }
}

// ---- line vertices ----

/**
 * Segments per chunk of a wide stroke. Skia's Ganesh and software rasterizers take superlinear time for one long,
 * self-overlapping stroke wider than a device px (6000 noisy vertices at 2 px: ~120 ms; ~4 ms in chunks).
 */
export const STROKE_CHUNK = 64;

/** Whether the series' line also gets stroke chunks: wider than a device px and not dashed (chunks restart dashes). */
export function chunkStroke( series: uPlot.Series.Resolved, pxRatio: number ): boolean{
    return series.width * pxRatio > 1 && series.dash === undefined;
}

/** What a line's vertices are: a polyline, or the knots of a monotone cubic on a horizontal / vertical chart. */
export const LINE          = 0;
export const CURVE         = 1;
export const CURVE_SWAPPED = 2;

export type LineKind = typeof LINE | typeof CURVE | typeof CURVE_SWAPPED;

// A series' vertex buffer, kept between builds: canvas x, y pairs
interface LineStore{
    v: Float32Array<ArrayBuffer>;
    /** the paths that still read `v` */
    owner: LinePaths | undefined;
    /** a dropped LinePaths, for the line being written */
    spare: LinePaths | undefined;
}

const stores = new WeakMap<uPlot.Series.Resolved, LineStore>();

// the line being written
let store: LineStore;
let verts: Float32Array<ArrayBuffer>;
let vertLen = 0;

/**
 * Starts the series' next line; returns its vertex buffer, with room for `cap` vertices, for loops that write it
 * directly. The paths of the previous line that are still to be drawn from the buffer take their Path2D first.
 */
export function newLine( series: uPlot.Series.Resolved, cap = 0 ): Float32Array<ArrayBuffer>{
    let s = stores.get( series );

    if( s === undefined ) stores.set( series, s = { v: new Float32Array( max( 2 * cap, 256 ) ), owner: undefined, spare: undefined } );

    const owner = s.owner;

    // a drawn line that its series has dropped is never read again: its object takes the next line
    if( owner !== undefined && ( !owner.drawn || series._paths === owner ) ){
        owner.seal();
        s.spare = undefined;
    }else
        s.spare = owner ?? s.spare;

    s.owner = undefined;

    if( s.v.length < 2 * cap ) s.v = new Float32Array( 2 * cap );

    store   = s;
    verts   = s.v;
    vertLen = 0;

    return verts;
}

/** Ends a direct write of `len` numbers into newLine()'s buffer. */
export function setLineLength( len: number ): void{ vertLen = len; }

function addVertex( x: number, y: number ){
    if( vertLen == verts.length ){
        const grown = new Float32Array( 2 * vertLen );
        grown.set( verts );
        verts = store.v = grown;
    }

    verts[vertLen++] = x;
    verts[vertLen++] = y;
}

// A vertex read passed to lineTo as it is gets boxed into a heap number per coordinate in Chrome (~32 B a vertex,
// megabytes a second on live charts); through any inlined function it doesn't. Measured, don't remove.
const unboxed = ( v: number ) => v;

// Appends the polyline through the pairs [from, end) of `v` (the first lineTo of an empty path only moves)
function traceLine( p: Path2D, v: Float32Array, from: number, end: number ){
    for( let i = from; i < end; i += 2 ) p.lineTo( unboxed( v[i] ), unboxed( v[i + 1] ) );
}

// traceLine() for the context: a loop shared with Path2D would have a polymorphic lineTo, which costs
function ctxLine( p: CanvasRenderingContext2D, v: Float32Array, from: number, end: number ){
    for( let i = from; i < end; i += 2 ) p.lineTo( unboxed( v[i] ), unboxed( v[i + 1] ) );
}

// Each chunk of a polyline but the first restarts 1 px back along the previous one's last segment, so the join at the
// seam is drawn.
function leadIn( p: CanvasPath, v: Float32Array, i: number ){
    const x  = v[i];
    const y  = v[i + 1];
    const dx = v[i - 2] - x;
    const dy = v[i - 1] - y;
    const t  = min( 1, 1 / sqrt( dx * dx + dy * dy ) );

    if( dx != 0 || dy != 0 ) p.moveTo( x + dx * t, y + dy * t );
}

// slope at an interior knot from the secant slopes either side; 0 at extrema
function knotSlope( d0: number, d1: number, dx0: number, dx1: number ){
    if( d0 === 0 || d1 === 0 || ( d0 > 0 ) !== ( d1 > 0 ) ) return 0;

    const m = 3 * ( dx0 + dx1 ) / ( ( 2 * dx1 + dx0 ) / d0 + ( dx1 + 2 * dx0 ) / d1 );

    return isFinite( m ) ? m : 0;
}

// Cubic Béziers of segments [from, to) through n knots, after a moveTo to the first one's start; slopes are computed one
// knot ahead. End knots take their secant slope, 0 when infinite (knots sharing a px column): its × dx would be NaN.
// `swap`: the pairs are (y, x), for vertical charts.
function traceCurve( p: CanvasPath, v: Float32Array, n: number, swap: boolean, from: number, to: number ){
    const ox = swap ? 1 : 0;
    const oy = 1 - ox;

    let x0 = v[2 * from + ox];
    let y0 = v[2 * from + oy];

    p.moveTo( v[2 * from], v[2 * from + 1] );

    if( n == 2 ){
        p.lineTo( v[2], v[3] );
        return;
    }

    let x1 = v[2 * from + 2 + ox];
    let y1 = v[2 * from + 2 + oy];
    let dx = x1 - x0;
    let d  = ( y1 - y0 ) / dx;
    let m0 = isFinite( d ) ? d : 0;

    if( from > 0 ){
        const px = x0 - v[2 * from - 2 + ox];

        m0 = knotSlope( ( y0 - v[2 * from - 2 + oy] ) / px, d, px, dx );
    }

    for( let i = from; i < to; i++ ){
        let m1  = 0;
        let x2  = 0;
        let y2  = 0;
        let dxN = 0;
        let dN  = 0;

        if( i < n - 2 ){
            x2  = v[2 * i + 4 + ox];
            y2  = v[2 * i + 4 + oy];
            dxN = x2 - x1;
            dN  = ( y2 - y1 ) / dxN;
            m1  = knotSlope( d, dN, dx, dxN );
        }else if( isFinite( d ) )
            m1 = d;

        const c1x = x0 + dx / 3;
        const c1y = y0 + m0 * dx / 3;
        const c2x = x1 - dx / 3;
        const c2y = y1 - m1 * dx / 3;

        swap ?
        p.bezierCurveTo( c1y, c1x, c2y, c2x, y1, x1 ) :
        p.bezierCurveTo( c1x, c1y, c2x, c2y, x1, y1 );

        m0 = m1;
        x0 = x1;
        y0 = y1;
        x1 = x2;
        y1 = y2;
        dx = dxN;
        d  = dN;
    }
}

/**
 * The paths of a line-like builder, over the vertices of the series' line: the stroke Path2D and the chunks of a wide
 * one are built when first read. The first stroke of a new line doesn't need either: it goes to the context straight
 * from the vertices (`direct` / `trace`), which costs about half; a line drawn again gets its Path2D.
 */
export class LinePaths implements uPlot.Series.Paths{
    clip: Path2D | undefined                                   = undefined;
    band: Path2D | [ yMinClip: Path2D, yMaxClip: Path2D ] | undefined = undefined;
    gaps: uPlot.Series.Gaps | undefined                        = undefined;
    readonly flags: number = BAND_CLIP_FILL;
    /** stroked by uPlot at least once */
    drawn = false;

    // undefined once sealed
    private v: Float32Array<ArrayBuffer> | undefined;
    private len: number;
    private kind: LineKind;
    private wide: boolean;
    private whole: Path2D | undefined  = undefined;
    private parts: Path2D[] | undefined = undefined;
    private chunked                    = false;
    private area: Path2D | undefined   = undefined;
    // where the fill closes the line: its end and start x, the baseline y (canvas px)
    private toX = 0;
    private frX = 0;
    private baseY = 0;
    private hz = true;

    constructor( v: Float32Array<ArrayBuffer>, len: number, kind: LineKind, wide: boolean ){
        this.v    = v;
        this.len  = len;
        this.kind = kind;
        this.wide = wide;
    }

    /** The canvas px points of a straight line, `pointsLength` numbers; undefined for a curve, or once sealed. */
    vertices(): Float32Array | undefined{ return this.kind == LINE ? this.v : undefined; }

    get pointsLength(): number{ return this.len; }

    /** Makes a dropped line's object the paths of a new one. */
    reset( v: Float32Array<ArrayBuffer>, len: number, kind: LineKind, wide: boolean ): this{
        this.v     = v;
        this.len   = len;
        this.kind  = kind;
        this.wide  = wide;
        this.whole = this.parts = this.area = this.clip = this.band = this.gaps = undefined;
        this.drawn = this.chunked = false;

        return this;
    }

    get stroke(): Path2D{
        let p = this.whole;

        if( p === undefined ) this.emit( p = this.whole = new Path2D() );

        return p;
    }

    // a builder wrapping a line may put its own path in: then nothing is derived from the vertices
    set stroke( p: Path2D ){
        this.whole = p;
        this.parts = this.v = undefined;
        this.wide  = false;
    }

    /** The line in chunks, when it is wide (see chunkStroke). */
    get chunks(): Path2D[] | undefined{
        if( !this.wide ) return undefined;

        let parts = this.parts;

        if( parts === undefined ){
            parts = this.parts = [];

            for( let i = 0, n = this.chunkCount(); i < n; i++ ){
                const p = new Path2D();
                this.emitChunk( p, i );
                parts.push( p );
            }
        }

        return parts;
    }

    /** The line closed down to its baseline; built when first read (uPlot does for a filled series or a band). */
    get fill(): Path2D{
        let p = this.area;

        if( p === undefined ){
            p = this.area = new Path2D( this.stroke );
            this.hz ? p.lineTo( this.toX, this.baseY ) : p.lineTo( this.baseY, this.toX );
            this.hz ? p.lineTo( this.frX, this.baseY ) : p.lineTo( this.baseY, this.frX );
        }

        return p;
    }

    set fill( p: Path2D ){ this.area = p; }

    /** Sets where `fill` closes the line. */
    closeAt( frX: number, toX: number, baseY: number, hz: boolean ): void{
        this.frX   = frX;
        this.toX   = toX;
        this.baseY = baseY;
        this.hz    = hz;
    }

    /** Takes what the vertex buffer is about to lose. */
    seal(): void{
        void this.stroke;
        void this.chunks;
        this.v = undefined;
    }

    /**
     * Marks a stroke of the line, in chunks or whole; true when `trace()` should draw it: the first one, with the
     * Path2D(s) not built for something else.
     */
    direct( chunked: boolean ): boolean{
        const first = !this.drawn;

        this.drawn   = true;
        this.chunked = chunked;

        return first && this.v !== undefined && ( chunked ? this.parts : this.whole ) === undefined;
    }

    /** Strokes the line from its vertices with the context's current style (see direct). */
    trace( ctx: CanvasRenderingContext2D ): void{
        if( this.kind == LINE ){
            const v    = this.v!;
            const len  = this.len;
            const step = this.chunked ? 2 * STROKE_CHUNK : len;

            for( let i = 0, end = this.chunked ? len - 2 : min( len, 1 ); i < end; i += step ){
                ctx.beginPath();
                if( i != 0 ) leadIn( ctx, v, i );
                ctxLine( ctx, v, i, min( len, i + step + 2 ) );
                ctx.stroke();
            }

            return;
        }

        if( !this.chunked ){
            ctx.beginPath();
            this.emit( ctx );
            ctx.stroke();
            return;
        }

        for( let i = 0, n = this.chunkCount(); i < n; i++ ){
            ctx.beginPath();
            this.emitChunk( ctx, i );
            ctx.stroke();
        }
    }

    private emit( p: CanvasPath | Path2D ){
        const v = this.v!;
        const n = this.len >> 1;

        if( this.kind == LINE ) traceLine( p as Path2D, v, 0, this.len );
        else if( n > 1 ) traceCurve( p, v, n, this.kind == CURVE_SWAPPED, 0, n - 1 );
    }

    private chunkCount(){
        const n = this.len >> 1;

        return n < 2 ? 0 : Math.ceil( ( n - 1 ) / STROKE_CHUNK );
    }

    private emitChunk( p: CanvasPath, c: number ){
        const v    = this.v!;
        const from = c * STROKE_CHUNK;

        if( this.kind == LINE ){
            if( from != 0 ) leadIn( p, v, 2 * from );
            traceLine( p as Path2D, v, 2 * from, min( this.len, 2 * ( from + STROKE_CHUNK ) + 2 ) );
        }
        else{
            const n = this.len >> 1;

            traceCurve( p, v, n, this.kind == CURVE_SWAPPED, from, min( from + STROKE_CHUNK, n - 1 ) );
        }
    }
}

// ---- pixel columns of dense data ----

// Column summaries, shared by every build (builds run one at a time). Per column: x in px, the logical index
// of its first point and the y values where the line enters and leaves it plus its min & max (values, not px).
export let colX: Float64Array<ArrayBuffer>   = new Float64Array( 1024 );
export let colIdx: Float64Array<ArrayBuffer> = new Float64Array( 1024 );
export let colIn: Float64Array<ArrayBuffer>  = new Float64Array( 1024 );
export let colOut: Float64Array<ArrayBuffer> = new Float64Array( 1024 );
export let colMin: Float64Array<ArrayBuffer> = new Float64Array( 1024 );
export let colMax: Float64Array<ArrayBuffer> = new Float64Array( 1024 );

// colIn … colMax as scans fill them; after a build from kept columns the exported ones are the series' own
let ownIn = colIn, ownOut = colOut, ownMin = colMin, ownMax = colMax;

/** whether the last `columns()` run met a gap */
export let colGap = false;

// x in px for non-affine scales (log x), indexed like the data: pixels need no more than 4 bytes
let pxScratch = new Float32Array( 0 );

/** Average points per pixel column from which the block min/max index beats a straight scan. */
let IDX_PTS_PER_COL = 16;

/** Bench hook: moves the index threshold (Infinity disables the index). */
export function setIdxThreshold( v: number ): void{ IDX_PTS_PER_COL = v; }

/**
 * Buckets the values of logical range [idx0, idx1] (trimmed to values at both ends) into pixel columns and fills
 * the col* arrays in screen order. Returns the column count. Columns without values are skipped. Very dense affine
 * ranges come from the block index (galloping on x) instead of a scan; both give the same columns.
 *
 * On affine x the columns are anchored to the data, not to the window: a sample's column is its rounded px from
 * x = 0 plus one whole-px offset, at most 1 px from where a full-resolution line would put it. So a scrolling
 * window keeps its columns and moves them; bucketed by screen px, the samples of a dense line regroup at every
 * step and its spikes and edges shimmer.
 */
export function columns( g: Geom, idx0: number, idx1: number, keep = false ): number{
    const span = idx1 - idx0 + 1;
    const cap  = min( span, round( g.xDim ) + 4 );

    if( colX.length < cap ){
        colX   = new Float64Array( cap );
        colIdx = new Float64Array( cap );
        ownIn  = new Float64Array( cap );
        ownOut = new Float64Array( cap );
        ownMin = new Float64Array( cap );
        ownMax = new Float64Array( cap );
    }

    colIn  = ownIn;
    colOut = ownOut;
    colMin = ownMin;
    colMax = ownMax;

    let xs: Arr = g.dataX;
    let kx      = g.kx;
    let bx      = g.bx;

    if( kx !== kx ){
        // non-affine x: convert the range to px once, at the same physical slots
        if( pxScratch.length < xs.length ) pxScratch = new Float32Array( xs.length );

        for( let i = idx0; i <= idx1; i++ ){
            const p      = g.head + i & g.mask;
            pxScratch[p] = g.valToPosX( xs[p] as number, g.scaleX, g.xDim, g.xOff );
        }

        xs = pxScratch;
        kx = 1;
        bx = 0;
    }else{
        // kx without the float noise of the window's width, which far from x = 0 would move columns by many px
        const x0 = xs[g.head + ( g.dir == 1 ? idx0 : idx1 ) & g.mask] as number;
        const ka = fround( kx );

        bx = round( ( kx - ka ) * x0 + bx );
        kx = ka;

    }

    affine[0] = kx;
    affine[1] = bx;

    return keep && g.dir == 1 && g.kx === g.kx ? columnsKept( g, idx0, idx1, span ) : columnsRange( g, xs, idx0, idx1, span );
}

// x px = affine[0] * x + affine[1] of the columns being built (as arguments the two would be boxed)
const affine = new Float64Array( 3 );

// columns of [idx0, idx1], from the block index where the whole window (`span` points) is dense enough for it
function columnsRange( g: Geom, xs: Arr, idx0: number, idx1: number, span: number ): number{
    const iFr = g.dir == 1 ? idx0 : idx1;
    const iTo = g.dir == 1 ? idx1 + 1 : idx0 - 1;

    // (a non-affine x comes converted, not as the column: always scanned)
    if( xs === g.dataX && span >= g.xDim * IDX_PTS_PER_COL * ( mixedColumns() ? 4 : 1 ) ){
        const ix = mmIndex( g.dataY, span, false, g );

        if( ix !== undefined ) return columnsIdx( xs, g.dataY, ix, iFr, iTo, g.dir, g.head, g.mask );
    }

    return columnsScan( xs, g.values( idx0, idx1 ), iFr, iTo, g.dir, g.head, g.mask );
}

// ---- columns kept between builds ----

// The columns of a series' last build. A column's samples don't change while the window scrolls (columns are anchored
// to the data), and it holds values, not y px: only those the window's edges may have cut or grown are read again, the
// rest are moved within these arrays. `k`: a column's px without the window's offset.
interface Kept{
    ys: Arr,
    written: number,
    gap: number,
    kx: number,
    n: number,
    /** no column after this one had a gap in what was read for it (-Infinity: none anywhere) */
    gapK: number,
    k: Float64Array<ArrayBuffer>,
    vin: Float64Array<ArrayBuffer>,
    vout: Float64Array<ArrayBuffer>,
    vmin: Float64Array<ArrayBuffer>,
    vmax: Float64Array<ArrayBuffer>,
}

const kept    = new WeakMap<object, Kept>();
// per data array, how often it was rewritten
const rewrites = new WeakMap<object, number>();

/** The client may have rewritten any slot of `arr`: what was kept from it is stale. */
export function columnsForget( arr: object ): void{ rewrites.set( arr, ( rewrites.get( arr ) ?? 0 ) + 1 ); }

// the first logical index in [lo, hi] whose column is affine[2] or later, else hi + 1
function firstIn( g: Geom, lo: number, hi: number ): number{
    const xs = g.dataX;
    const kx = affine[0];
    const bx = affine[1];
    const at = affine[2] - 0.5;

    hi++;

    while( lo < hi ){
        const mid = ( lo + hi ) >> 1;

        if( kx * ( xs[g.head + mid & g.mask] as number ) + bx >= at ) hi = mid;
        else lo = mid + 1;
    }

    return lo;
}

// columns() of an ascending window on affine x, reading what the series' last build didn't; colIdx isn't filled
function columnsKept( g: Geom, idx0: number, idx1: number, span: number ): number{
    const kx      = affine[0];
    const bx      = affine[1];
    const xs      = g.dataX;
    const ys      = g.dataY;
    const written = rewrites.get( ys ) ?? 0;

    let c = kept.get( g.series );

    // the columns this build can come to (see columns())
    const need = min( span, round( g.xDim ) + 4 );

    if( c !== undefined && c.ys === ys && c.written === written && c.kx === kx && ( c.gap === g.gap || c.gap !== c.gap && g.gap !== g.gap ) && 2 < c.n && need <= c.k.length ){
        const k0 = round( kx * ( xs[g.head + idx0 & g.mask] as number ) + bx ) - bx;
        const k1 = round( kx * ( xs[g.head + idx1 & g.mask] as number ) + bx ) - bx;
        const ck = c.k;
        // kept whole: past the first column of the window and of the last build, short of the last one of each
        const lo = max( k0, ck[0] );
        const kl = min( ck[c.n - 1], k1 );

        if( lo < kl ){
            let from = 0;

            while( ck[from] <= lo ) from++;

            let to = from;

            while( ck[to] < kl ) to++;

            const n0 = to - from;

            // the head: what's left of the first column kept, or of the tail
            affine[2] = ( n0 > 0 ? ck[from] : kl ) + bx;

            const nh   = columnsRange( g, xs, idx0, firstIn( g, idx0, idx1 ) - 1, span );
            const gapH = colGap;

            if( n0 > 0 && from != nh ) keptMove( c, nh, from, to );

            for( let i = 0; i < nh; i++ ) keptStore( c, i, i, bx );

            affine[2]  = kl + bx;
            const nt   = columnsRange( g, xs, firstIn( g, idx0, idx1 ), idx1, span );
            const n    = nh + n0 + nt;

            for( let i = 0; i < nt; i++ ) keptStore( c, nh + n0 + i, i, bx );

            c.n    = n;
            c.gapK = colGap ? k1 : max( gapH ? kl : -Infinity, min( c.gapK, k1 ) );

            colIn  = c.vin;
            colOut = c.vout;
            colMin = c.vmin;
            colMax = c.vmax;

            for( let i = 0; i < n; i++ ) colX[i] = c.k[i] + bx;

            colGap = c.gapK >= k0;
            return n;
        }
    }

    const n = columnsRange( g, xs, idx0, idx1, span );

    if( c === undefined || c.k.length < need ){
        const cap = need;

        c = { ys, written, gap: g.gap, kx, n, gapK: 0, k: new Float64Array( cap ), vin: new Float64Array( cap ), vout: new Float64Array( cap ), vmin: new Float64Array( cap ), vmax: new Float64Array( cap ) };
        kept.set( g.series, c );
    }else{
        c.ys      = ys;
        c.written = written;
        c.gap     = g.gap;
        c.kx      = kx;
        c.n       = n;
    }

    c.gapK = colGap ? colX[n - 1] - bx : -Infinity;

    for( let i = 0; i < n; i++ ) keptStore( c, i, i, bx );

    return n;
}

// puts column `i` of the last scan at kept position `at`
function keptStore( c: Kept, at: number, i: number, bx: number ){
    c.k[at]    = colX[i] - bx;
    c.vin[at]  = colIn[i];
    c.vout[at] = colOut[i];
    c.vmin[at] = colMin[i];
    c.vmax[at] = colMax[i];
}

// moves kept columns [from, to) to position `at`
function keptMove( c: Kept, at: number, from: number, to: number ){
    c.k.copyWithin( at, from, to );
    c.vin.copyWithin( at, from, to );
    c.vout.copyWithin( at, from, to );
    c.vmin.copyWithin( at, from, to );
    c.vmax.copyWithin( at, from, to );
}

// The two scans are module-level and take everything as arguments: no captured variables and no call sites in
// the loop, so V8 keeps the state in registers (each of those costs ~1.5× here).

function columnsScan( xs: Arr, ys: Arr, iFr: number, iTo: number, dir: number, head: number, mask: number ){
    const kx = affine[0], bx = affine[1];
    const cx = colX, cj = colIdx, ci = colIn, co = colOut, cn = colMin, cm = colMax;

    let n    = 0;
    let lim  = -Infinity; // px where the next column starts
    let col  = 0;
    let fr   = iFr;       // logical index where the current column starts
    let has  = false;     // the current column holds a value
    let gap  = false;
    let outY = 0;
    let minY = 0;
    let maxY = 0;

    // the open column's out / min / max live in locals and are stored when it closes
    for( let i = iFr; i != iTo; i += dir ){
        const p  = head + i & mask;
        const px = kx * ( xs[p] as number ) + bx;

        if( px >= lim ){
            if( has ){
                co[n] = outY;
                cn[n] = minY;
                cm[n] = maxY;
                n++;
            }

            col = round( px );
            lim = col + 0.5;
            fr  = i;
            has = false;
        }

        const y = ys[p];

        if( y == null || y !== y ){
            if( y !== undefined ) gap = true;
        }else if( has ){
            outY = y;
            if( y < minY ) minY = y;
            else if( y > maxY ) maxY = y;
        }else{
            cx[n] = col;
            cj[n] = fr;
            ci[n] = outY = minY = maxY = y;
            has   = true;
        }
    }

    if( has ){
        co[n] = outY;
        cn[n] = minY;
        cm[n] = maxY;
        n++;
    }

    colGap = gap;
    return n;
}

function columnsIdx( xs: Arr, ys: Arr, ix: MinMaxIndex, iFr: number, iTo: number, dir: number, head: number, mask: number ){
    const kx = affine[0], bx = affine[1];
    const cx = colX, cj = colIdx, ci = colIn, co = colOut, cn = colMin, cm = colMax;

    let n   = 0;
    let gap = false;
    let i   = iFr;

    const gv    = ix.gap;
    let   width = dir; // of the previous column, in logical steps: the guess for this one

    while( i != iTo ){
        const col = round( kx * ( xs[head + i & mask] as number ) + bx );
        const lim = col + 0.5;

        // lo: last index known inside the column; hi: first index known past it (or iTo)
        let lo = i;
        let hi = iTo;
        let k  = i + width;

        // evenly sampled x makes neighbouring columns equally wide: probe there first and gallop away from it
        if( dir == 1 ? k < iTo : k > iTo ){
            if( kx * ( xs[head + k & mask] as number ) + bx >= lim ){
                hi = k;

                for( let step = dir; ( k = hi - step, dir == 1 ? k > lo : k < lo ); step *= 2 ){
                    if( kx * ( xs[head + k & mask] as number ) + bx >= lim ) hi = k;
                    else{
                        lo = k;
                        break;
                    }
                }
            }else
                lo = k;
        }

        if( hi == iTo )
            for( let step = dir; ( k = lo + step, dir == 1 ? k < iTo : k > iTo ); step *= 2 ){
                if( kx * ( xs[head + k & mask] as number ) + bx >= lim ){
                    hi = k;
                    break;
                }

                lo = k;
            }

        // |hi - lo| > 1 without a call in the loop
        while( hi - lo > 1 || lo - hi > 1 ){
            const mid = ( lo + hi ) >> 1;

            if( kx * ( xs[head + mid & mask] as number ) + bx >= lim ) hi = mid;
            else lo = mid;
        }

        width = hi - i;

        mmQuery( ix, ys, head, mask, dir == 1 ? i : lo, dir == 1 ? lo : i );

        if( mmOut[2] ) gap = true;

        if( mmOut[0] <= mmOut[1] ){
            // the column holds values: its first and last are the nearest ones to each end
            let k = i;
            let y = ys[head + k & mask];

            while( y == null || y !== y || y === gv ) y = ys[head + ( k += dir ) & mask];

            ci[n] = y;

            k = lo;
            y = ys[head + k & mask];

            while( y == null || y !== y || y === gv ) y = ys[head + ( k -= dir ) & mask];

            co[n] = y;
            cn[n] = mmOut[0];
            cm[n] = mmOut[1];
            cx[n] = col;
            cj[n] = i;
            n++;
        }

        i = hi;
    }

    colGap = gap;
    return n;
}

/** Output of trimToValues. */
export const trimmed = { idx0: 0, idx1: 0 };

/** Trims logical range [idx0, idx1] to its first & last values into `trimmed`; false when it holds none. */
export function trimToValues( g: Geom, idx0: number, idx1: number ): boolean{
    const ys = g.dataY;
    const h  = g.head;
    const m  = g.mask;

    while( idx0 <= idx1 && !hasValue( ys[h + idx0 & m], g.gap ) ) idx0++;
    while( idx1 >= idx0 && !hasValue( ys[h + idx1 & m], g.gap ) ) idx1--;

    trimmed.idx0 = idx0;
    trimmed.idx1 = idx1;

    return idx0 <= idx1;
}

// ---- gaps ----

// null, NaN or the gap value; undefined is an alignment hole (see join), bridged rather than broken
const isGap = ( v: number | null | undefined, gap: number ) => v === null || v !== v || v === gap;

// each series' gaps list, filled again by every build
const gapLists = new WeakMap<uPlot.Series.Resolved, uPlot.Series.Gaps>();

/**
 * The gaps of one build: the runs of gap values unless the series spans them (`sawGap`: the builder's pass met one),
 * and the breaks past series.maxGap; undefined when the series has neither to show.
 */
export function seriesGaps( g: Geom, idx0: number, idx1: number, sawGap: boolean, align: number ): uPlot.Series.Gaps | undefined{
    const { spanGaps } = g.series;
    const timed        = FEAT_MAX_GAP && g.maxGap !== Infinity;

    if( spanGaps && !timed ) return undefined;

    let gaps = gapLists.get( g.series );

    if( gaps === undefined ) gapLists.set( g.series, gaps = [] );

    gaps.length = 0;

    if( !spanGaps && sawGap ) findGaps( g, idx0, idx1, align, mmIndex( g.dataY, idx1 - idx0 + 1, false, g ), gaps );

    return timed ? addTimeGaps( g, idx0, idx1, gaps ) : gaps;
}

/**
 * Adds a gap between neighbouring values further apart in x than g.maxGap. The search gallops over the ascending x
 * column: samples within maxGap of a value can't hide a break, so it costs ~ x span / maxGap steps, not one per point.
 * Breaks under 1 px can't be seen and are not looked for, which bounds the steps by the plot width.
 * [idx0, idx1] starts and ends on values.
 */
function addTimeGaps( g: Geom, idx0: number, idx1: number, gaps: uPlot.Series.Gaps ): uPlot.Series.Gaps{
    const { dataX: xs, dataY: ys, head, mask, gap: gv } = g;
    const reach = g.kx === g.kx ? max( g.maxGap, 1 / abs( g.kx ) ) : g.maxGap;
    const found = gaps.length;

    for( let i = idx0; i < idx1; ){
        const x   = xs[head + i & mask] as number;
        const lim = x + reach;

        // lo: the last index known within reach; hi: the first known past it
        let lo = i;
        let hi = idx1 + 1;

        for( let step = 1; lo + step <= idx1; step *= 2 ){
            if( ( xs[head + lo + step & mask] as number ) > lim ){
                hi = lo + step;
                break;
            }

            lo += step;
        }

        while( hi - lo > 1 ){
            const mid = ( lo + hi ) >> 1;

            if( ( xs[head + mid & mask] as number ) > lim ) hi = mid;
            else lo = mid;
        }

        let k = lo;

        while( k > i && !hasValue( ys[head + k & mask], gv ) ) k--;

        if( k == i ){
            // no value within reach: break up to the next one
            k = lo + 1;

            while( k < idx1 && !hasValue( ys[head + k & mask], gv ) ) k++;

            const a = g.pxX( x );
            const b = g.pxX( xs[head + k & mask] as number );

            if( a != b ) gaps.push( [ min( a, b ), max( a, b ) ] );
        }

        i = k;
    }

    return gaps.length == found ? gaps : mergeGaps( gaps );
}

// sorts gaps by their start and joins overlapping ones, in place
function mergeGaps( gaps: uPlot.Series.Gaps ): uPlot.Series.Gaps{
    gaps.sort( byFrom );

    let n = 0;

    for( let i = 1; i < gaps.length; i++ ){
        const last = gaps[n];
        const next = gaps[i];

        if( next[0] <= last[1] ) last[1] = max( last[1], next[1] );
        else gaps[++n] = next;
    }

    gaps.length = n + 1;

    return gaps;
}

const byFrom = ( a: [ number, number ], b: [ number, number ] ) => a[0] - b[0];

/**
 * Pixel ranges of the gap value runs in logical range [idx0, idx1], walked in screen order. The range must start
 * and end on values (see trimToValues), so every run has neighbours. `align` widens a run to its neighbouring
 * values: <= 0 on the leading side, >= 0 on the trailing side. Overlapping runs merge. With a block min/max index,
 * clean blocks and superblocks are skipped whole, so a huge mostly-clean range costs ~ length / 1024.
 */
export function findGaps( g: Geom, idx0: number, idx1: number, align: number, ix: MinMaxIndex | undefined = undefined, gaps: uPlot.Series.Gaps = [] ): uPlot.Series.Gaps{
    const { dataX: xs, dataY: ys, head, mask, dir, gap: gv } = g;
    const stop = dir == 1 ? idx1 + 1 : idx0 - 1;

    for( let i = dir == 1 ? idx0 : idx1; ; i += dir ){
        i = ix === undefined ? nextGap( ys, gv, head, mask, i, stop, dir ) : mmNextGap( ix, ys, head, mask, i, stop, dir );

        if( i == stop ) break;

        const fr = i;

        while( isGap( ys[head + i + dir & mask], gv ) ) i += dir;

        const frPx = g.pxX( xs[head + ( align <= 0 ? fr - dir : fr ) & mask] as number );
        const toPx = g.pxX( xs[head + ( align >= 0 ? i + dir : i ) & mask] as number );

        if( !( toPx >= frPx ) ) continue;

        const last = gaps[gaps.length - 1];

        if( last !== undefined && frPx <= last[1] )
            last[1] = max( last[1], toPx );
        else
            gaps.push( [ frPx, toPx ] );
    }

    return gaps;
}

// the first logical index from i walking in dir (up to stop, exclusive) whose value is a gap, else stop;
// argument-only so the scan stays in registers
function nextGap( ys: Arr, gv: number, head: number, mask: number, i: number, stop: number, dir: number ){
    for( ; i != stop; i += dir ){
        const v = ys[head + i & mask];

        if( v === null || v !== v || v === gv ) return i;
    }

    return stop;
}

// how far the gaps clip's pieces reach past the plot: it only cuts at gaps, the bounds clip limits strokes at the edges
const BEYOND = 1e3;

/** The clip that hides a series' gaps: the plot (and beyond) minus each gap's [from, to) px along x. */
export function clipGaps( gaps: uPlot.Series.Gaps, ori: uPlot.Orientation, plotLft: number, plotTop: number, plotWid: number, plotHgt: number ): Path2D | undefined{
    if( gaps.length == 0 ) return undefined;

    const clip = new Path2D();
    const rect = ori == 'horizontal' ? rectH : rectV;
    const top  = plotTop - BEYOND;
    const hgt  = plotHgt + 2 * BEYOND;
    const end  = plotLft + plotWid + BEYOND;

    let from = plotLft - BEYOND;

    for( const g of gaps ){
        if( g[1] <= g[0] ) continue;

        if( g[0] > from ) rect( clip, from, top, g[0] - from, hgt );

        from = g[1];
    }

    if( end > from ) rect( clip, from, top, end - from, hgt );

    return clip;
}

/** Adds a gap, extending the previous one when it starts at the same px. */
export function addGap( gaps: uPlot.Series.Gaps, fromX: number, toX: number ): void{
    const prev = gaps[gaps.length - 1];

    if( prev && prev[0] == fromX )
        prev[1] = toX;
    else
        gaps.push( [ fromX, toX ] );
}

// ---- fill, gaps clip & band clips ----

/** Default fill baseline: the band edge's scale limit, the low end of a log scale, else 0. */
export function seriesFillTo( u: uPlot, seriesIdx: number, bandFillDir: number ): number{
    const scale = u.scales[u.series[seriesIdx].scale];
    const lo    = scale.min ?? NaN;   // (paths are built for ranged scales only)
    const hi    = scale.max ?? NaN;

    return bandFillDir == -1 ? lo :
           bandFillDir == 1 ? hi :
           scale.distr == 'log' ? ( scale.dir == 1 ? lo : hi ) :
           0;
}

/**
 * The band a series is the upper edge of: the first one declared. Its dir decides where the series fills to (one fill
 * can't serve two opposite bands); lines, areas and bars all use this.
 */
export function bandOf( u: uPlot, seriesIdx: number ): uPlot.Band.Resolved | undefined{
    const bands = u.bands;

    for( let i = 0; i < bands.length; i++ ) if( bands[i].series[0] == seriesIdx ) return bands[i];

    return undefined;
}

/** Clip direction when the series is the lower edge of bands: -1 / 1 for one direction, 2 for both, 0 for none. */
function bandClipDir( u: uPlot, seriesIdx: number ){
    let dirs = 0;

    const bands = u.bands;

    for( let i = 0; i < bands.length; i++ ) if( bands[i].series[1] == seriesIdx ) dirs |= bands[i].dir == 1 ? 1 : 2;

    return dirs == 1 ? -1 : dirs == 2 ? 1 : dirs == 3 ? 2 : 0;
}

// the stroke closed off towards the y limit at `yLimit`: the inverse of the band fill below / above it
function clipBandLine( g: Geom, stroke: Path2D, frX: number, frY: number, toX: number, yLimit: number ): Path2D{
    const clip = new Path2D( stroke );

    g.lineTo( clip, toX, yLimit );
    g.lineTo( clip, frX, yLimit );
    g.lineTo( clip, frX, frY );

    return clip;
}

/**
 * Shared tail of the line-like builders: the paths of the line written since newLine() (of `kind`), the fill closed down
 * to `fillTo`, gaps refined into a clip path and band clips. `frX`/`toX` are the screen-ordered first / last stroke x in
 * px, `frY` the first stroke y; `gaps` is undefined when the series spans gaps.
 */
export function finishPaths( u: uPlot, seriesIdx: number, g: Geom, frX: number, frY: number, toX: number, idx0: number, idx1: number, gaps: uPlot.Series.Gaps | undefined, kind: LineKind = LINE ): LinePaths{
    const series  = g.series;
    const wide    = chunkStroke( series, u.pxRatio );
    const spare   = store.spare;
    const paths   = store.owner = spare === undefined ? new LinePaths( verts, vertLen, kind, wide ) : spare.reset( verts, vertLen, kind, wide );
    const fillDir = bandOf( u, seriesIdx )?.dir ?? 0;
    const clipDir = bandClipDir( u, seriesIdx );

    paths.closeAt( frX, toX, g.pxY( series.fillTo( u, seriesIdx, fillDir ) ), g.hz );

    if( gaps !== undefined ){
        const bb      = u.bbox;
        const refined = paths.gaps = series.gaps( u, seriesIdx, idx0, idx1, gaps );

        paths.clip = g.hz ?
                     clipGaps( refined, 'horizontal', bb.left, bb.top, bb.width, bb.height ) :
                     clipGaps( refined, 'vertical', bb.top, bb.left, bb.height, bb.width );
    }

    if( clipDir != 0 ){
        // (paths are built for ranged scales only)
        const yMax = g.pxY( g.scaleY.max ?? NaN );
        const yMin = g.pxY( g.scaleY.min ?? NaN );
        const stroke = paths.stroke;

        paths.band = clipDir == 2 ?
                     [ clipBandLine( g, stroke, frX, frY, toX, yMin ), clipBandLine( g, stroke, frX, frY, toX, yMax ) ] :
                     clipBandLine( g, stroke, frX, frY, toX, clipDir == 1 ? yMax : yMin );
    }

    return paths;
}

// ---- px rounding & primitives ----

/** px rounding for `pxAlign`: 0 none, 1 whole px, other values snap to multiples of it. */
export function pxRoundGen( pxAlign: number ): ( x: number ) => number{
    return pxAlign == 0 ? retArg0 : pxAlign == 1 ? round : ( v: number ) => incrRound( v, pxAlign );
}

// corner radii for roundRect, reused: [topLeft, topRight, bottomRight, bottomLeft]
const radii = [ 0, 0, 0, 0 ];

// bar rects: `endRad` rounds the value end, `baseRad` the baseline end
function rect( ori: number ): RectOp{
    return ori == 0 ?
           ( p, x, y, w, h, endRad = 0, baseRad = 0 ) => {
               if( endRad == 0 && baseRad == 0 ) p.rect( x, y, w, h );
               else{
                   radii[0] = radii[1] = min( endRad, w / 2, h / 2 );
                   radii[2] = radii[3] = min( baseRad, w / 2, h / 2 );
                   p.roundRect( x, y, w, h, radii );
               }
           } :
           ( p, y, x, h, w, endRad = 0, baseRad = 0 ) => {
               if( endRad == 0 && baseRad == 0 ) p.rect( x, y, w, h );
               else{
                   radii[1] = radii[2] = min( endRad, w / 2, h / 2 );
                   radii[0] = radii[3] = min( baseRad, w / 2, h / 2 );
                   p.roundRect( x, y, w, h, radii );
               }
           };
}

const moveToH: MoveToOp               = ( p, x, y ) => { p.moveTo( x, y ); };
const moveToV: MoveToOp               = ( p, y, x ) => { p.moveTo( x, y ); };
const lineToH: LineToOp               = ( p, x, y ) => { p.lineTo( x, y ); };
const lineToV: LineToOp               = ( p, y, x ) => { p.lineTo( x, y ); };
export const rectH: RectOp = rect( 0 );
export const rectV: RectOp = rect( 1 );
const arcH: ArcOp                     = ( p, x, y, r, startAngle, endAngle ) => { p.arc( x, y, r, startAngle, endAngle ); };
const arcV: ArcOp                     = ( p, y, x, r, startAngle, endAngle ) => { p.arc( x, y, r, startAngle, endAngle ); };
const bezierCurveToH: BezierCurveToOp = ( p, c1x, c1y, c2x, c2y, x, y ) => { p.bezierCurveTo( c1x, c1y, c2x, c2y, x, y ); };
const bezierCurveToV: BezierCurveToOp = ( p, c1y, c1x, c2y, c2x, y, x ) => { p.bezierCurveTo( c1x, c1y, c2x, c2y, x, y ); };
