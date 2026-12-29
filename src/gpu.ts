// Series lines through WebGPU: each chart has a second canvas over its own, and every line of a frame - of all the
// charts - goes to the GPU in one submission. A segment is an instanced quad cut to a capsule, antialiased by
// multisampling: coverage from the pixel's distance would add up where neighbouring segments overlap and harden the
// edges. The vertices are the ones the line builders wrote for canvas 2D (see paths/utils LinePaths).

import { placeTag } from './dom';
import { ceil, floor, max, min } from './math';
import { noop } from './utils';

const SHADER = `
struct Line { color: vec4f, size: vec2f, shift: f32, r: f32 };
@group(0) @binding(0) var<uniform> line: Line;
struct Vert { @builtin(position) pos: vec4f, @location(0) @interpolate(perspective, sample) p: vec2f, @location(1) @interpolate(flat) len: f32 };
@vertex fn vs( @builtin(vertex_index) v: u32, @location(0) a: vec2f, @location(1) b: vec2f ) -> Vert {
    var d = b - a;
    let len = length( d );
    d = select( vec2f( 1, 0 ), d / len, len > 0. );
    let e = line.r + 1.;
    let p = vec2f( select( len + e, -e, ( v & 1u ) == 0u ), select( e, -e, ( v & 2u ) == 0u ) );
    let at = a + d * p.x + vec2f( -d.y, d.x ) * p.y + line.shift;
    return Vert( vec4f( at.x / line.size.x * 2. - 1., 1. - at.y / line.size.y * 2., 0, 1 ), p, len );
}
@fragment fn fs( f: Vert ) -> @location(0) vec4f {
    if( length( vec2f( max( max( -f.p.x, f.p.x - f.len ), 0. ), f.p.y ) ) > line.r ){ discard; }
    return line.color;
}`;

const SAMPLES = 4;

// bytes between the uniforms of two lines: WebGPU's alignment of a dynamic offset
const SLOT = 256;
const UNI  = SLOT / 4;

interface Gpu{
    device: GPUDevice,
    format: GPUTextureFormat,
    pipeline: GPURenderPipeline,
    layout: GPUBindGroupLayout,
}

let gpu: Gpu | undefined;
let asked = false;

// charts to repaint once the device is there, or gone
const charts = new Set<() => void>();

/**
 * For a chart that would draw through WebGPU now: asks for the device on the first one; `repaint` runs when it arrives
 * and when it's lost. The request waits for the frame on screen: starting WebGPU holds up canvas work for ~100 ms,
 * which would else be the page's first charts.
 */
export function gpuWatch( repaint: () => void ): void{
    charts.add( repaint );

    if( asked ) return;

    asked = true;
    requestAnimationFrame( askAfterFrame );
}

// a task queued from an animation frame runs once that frame is painted
function askAfterFrame(){ setTimeout( ask ); }

function ask(){ void start().catch( noop ); }

export function gpuUnwatch( repaint: () => void ): void{ charts.delete( repaint ); }

let off         = false;
let unavailable = false;

/** Whether charts too small to gain from it are drawn this way too (tests). */
export let gpuSmallToo = false;

export function gpuReady(): boolean{ return gpu !== undefined && !off; }

/** Whether no chart can be drawn this way: switched off, or the browser has no WebGPU on a graphics processor. */
export function gpuOff(): boolean{ return off || unavailable; }

/** Bench hook: false draws every chart by canvas 2D (pixel checks read the chart's canvas), 'all' small ones too. */
export function setGpu( use: boolean | 'all' ): void{
    off         = use === false;
    gpuSmallToo = use === 'all';
}

function repaintAll(){ for( const repaint of charts ) repaint(); }

async function start(){
    if( typeof navigator == 'undefined' || !( 'gpu' in navigator ) ){
        unavailable = true;
        return;
    }

    // no adapter, or one that rasterizes on the CPU: canvas 2D does better
    const adapter = await navigator.gpu.requestAdapter();

    if( adapter === null || adapter.info.isFallbackAdapter ){
        unavailable = true;
        return;
    }

    const device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule( { code: SHADER } );
    const layout = device.createBindGroupLayout( { entries: [ { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true } } ] } );
    // the two ends of a segment: one vertex buffer read from two offsets a vertex apart
    const end = ( shaderLocation: number ): GPUVertexBufferLayout => ( { arrayStride: 8, stepMode: 'instance', attributes: [ { shaderLocation, offset: 0, format: 'float32x2' } ] } );

    gpu = {
        device, format, layout,
        pipeline: device.createRenderPipeline( {
            layout     : device.createPipelineLayout( { bindGroupLayouts: [ layout ] } ),
            vertex     : { module, buffers: [ end( 0 ), end( 1 ) ] },
            fragment   : { module, targets: [ { format } ] },
            primitive  : { topology: 'triangle-strip' },
            multisample: { count: SAMPLES },
        } ),
    };

    void device.lost.then( () => {
        gpu   = undefined;
        asked = false;
        vertexBuffer = uniformBuffer = undefined;
        pool.clear();
        repaintAll();

        if( charts.size > 0 ){
            asked = true;
            void start().catch( noop );
        }
    } );

    repaintAll();
}

// ---- the frame being collected: all layers share the staging arrays ----

let vertices = new Float32Array( 0 );
let uniforms = new Float32Array( 0 );
let used     = 0; // floats of `vertices`
let lines    = 0; // slots of `uniforms`

let vertexBuffer: GPUBuffer | undefined;
let uniformBuffer: GPUBuffer | undefined;
let bindGroup: GPUBindGroup | undefined;

const queued: ( LineLayer | undefined )[] = [];
let waiting = 0; // layers in `queued` this frame

// what a frame would else allocate anew: the submitted list and the dynamic offset of a draw
const commands: GPUCommandBuffer[] = [];
const offset = new Uint32Array( 1 );

// per draw: uniform slot, first float of its vertices, segments, and the box it's clipped to
const DRAW = 7;

// A multisampled picture lives only within its pass (cleared, resolved, discarded), so layers of one size share one:
// 16 bytes a device px, else once per chart
interface Samples{
    texture: GPUTexture,
    view: GPUTextureView,
    key: number,
    users: number,
}

const pool = new Map<number, Samples>();

function takeSamples( { device, format }: Gpu, width: number, height: number ): Samples{
    const key = width * 65536 + height;
    let s     = pool.get( key );

    if( s === undefined ){
        const texture = device.createTexture( { size: [ width, height ], format, sampleCount: SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT } );
        pool.set( key, s = { texture, view: texture.createView(), key, users: 0 } );
    }

    s.users++;
    return s;
}

function grown( a: Float32Array<ArrayBuffer>, need: number ): Float32Array<ArrayBuffer>{
    const to = new Float32Array( max( need, 2 * a.length ) );
    to.set( a );
    return to;
}

// a buffer of `data`'s size: the old one while it's big enough
function bufferFor( device: GPUDevice, old: GPUBuffer | undefined, data: Float32Array, usage: number ): GPUBuffer{
    if( old !== undefined && old.size >= data.byteLength ) return old;

    old?.destroy();

    return device.createBuffer( { size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST } );
}

function submit(){
    if( gpu !== undefined && waiting > 0 ){
        const { device, pipeline, layout } = gpu;

        vertexBuffer = bufferFor( device, vertexBuffer, vertices, GPUBufferUsage.VERTEX );

        const uni = bufferFor( device, uniformBuffer, uniforms, GPUBufferUsage.UNIFORM );

        if( uni !== uniformBuffer ){
            uniformBuffer = uni;
            bindGroup     = device.createBindGroup( { layout, entries: [ { binding: 0, resource: { buffer: uni, size: 32 } } ] } );
        }

        if( used > 0 ) device.queue.writeBuffer( vertexBuffer, 0, vertices, 0, used );
        if( lines > 0 ) device.queue.writeBuffer( uni, 0, uniforms, 0, lines * UNI );

        const encoder = device.createCommandEncoder();

        for( let i = 0; i < waiting; i++ ) queued[i]!.encode( encoder, pipeline, vertexBuffer, bindGroup! );

        commands[0] = encoder.finish();
        device.queue.submit( commands );
    }

    // not emptied: its storage would be allocated again in the next frame
    queued.fill( undefined );
    waiting = used = lines = 0;
}

const colors = new Map<string, Float32Array>();

/** 0..1 components of a `#rrggbb` color. */
export function rgbOf( hex: string ): Float32Array{
    let rgb = colors.get( hex );

    if( rgb === undefined ) colors.set( hex, rgb = Float32Array.of( parseInt( hex.slice( 1, 3 ), 16 ) / 255, parseInt( hex.slice( 3, 5 ), 16 ) / 255, parseInt( hex.slice( 5, 7 ), 16 ) / 255 ) );

    return rgb;
}

/** The lines of one chart, on a canvas over its own. */
export class LineLayer{
    readonly can: HTMLCanvasElement = placeTag( "canvas" );

    private context: GPUCanvasContext | null = null;
    private device: GPUDevice | undefined    = undefined;
    // the multisampled picture, resolved into the canvas
    private samples: Samples | undefined     = undefined;
    // the pass of this layer, made with its samples; only the canvas view differs between frames
    private pass: GPURenderPassDescriptor | undefined = undefined;
    private target: GPURenderPassColorAttachment | undefined = undefined;
    private draws                            = new Int32Array( 16 * DRAW );
    private count                            = 0;
    private dirty                            = false;

    constructor( after: HTMLElement ){
        this.can.style.cssText = "position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none";
        after.after( this.can );
    }

    /** Starts the chart's next frame, `width` × `height` device px; false when the canvas can't take one. */
    open( width: number, height: number ): boolean{
        const { can } = this;

        if( gpu === undefined || width == 0 || height == 0 ) return false;

        // a texture past the device's limit would fail the submit of every chart of the frame
        const limit = gpu.device.limits.maxTextureDimension2D;

        if( width > limit || height > limit ) return false;

        if( can.width != width || can.height != height ){
            can.width  = width;
            can.height = height;
        }

        if( this.device !== gpu.device ){
            this.context ??= can.getContext( "webgpu" );

            if( this.context === null ) return false;

            this.context.configure( { device: gpu.device, format: gpu.format, alphaMode: 'premultiplied' } );
            this.device = gpu.device;
            this.drop();
        }

        if( this.samples?.key !== width * 65536 + height ){
            this.drop();
            this.samples = takeSamples( gpu, width, height );
            this.target  = { view: this.samples.view, loadOp: 'clear', storeOp: 'discard' };
            this.pass    = { colorAttachments: [ this.target ] };
        }

        if( vertices.length == 0 ){
            vertices = new Float32Array( 1 << 14 );
            uniforms = new Float32Array( 16 * UNI );
        }

        can.style.display = "";
        this.count        = 0;

        if( !this.dirty ){
            this.dirty        = true;
            queued[waiting++] = this;

            if( waiting == 1 ) queueMicrotask( submit );
        }

        return true;
    }

    /**
     * Takes a polyline of `len / 2` canvas px points, `rgb` in 0..1, `width` px wide and shifted by `shift`; returns its
     * slot for clip(), which draws it.
     */
    line( v: Float32Array, len: number, rgb: Float32Array, width: number, shift: number ): number{
        // the whole array at once where little of it lies past the line (the next one is written over that)
        const whole = v.length <= len + ( len >> 2 );
        const room  = used + ( whole ? v.length : len );

        if( vertices.length < room ) vertices = grown( vertices, room );
        if( uniforms.length < ( lines + 1 ) * UNI ) uniforms = grown( uniforms, ( lines + 1 ) * UNI );

        if( whole ) vertices.set( v, used );
        else for( let i = 0; i < len; i++ ) vertices[used + i] = v[i]!;

        const u = lines * UNI;

        uniforms.set( rgb, u );
        uniforms[u + 3] = 1;
        uniforms[u + 4] = this.can.width;
        uniforms[u + 5] = this.can.height;
        uniforms[u + 6] = shift;
        uniforms[u + 7] = width / 2;

        this.first = used;
        this.segs  = ( len >> 1 ) - 1;
        used      += len;

        return lines++;
    }

    // the last line()'s vertices
    private first = 0;
    private segs  = 0;

    /** Draws the last line() within a canvas px box; several boxes draw it in pieces (breaks at gaps). */
    clip( slot: number, left: number, top: number, right: number, bottom: number ): void{
        const x = max( 0, floor( left ) );
        const y = max( 0, floor( top ) );
        const w = min( this.can.width, ceil( right ) ) - x;
        const h = min( this.can.height, ceil( bottom ) ) - y;

        if( w <= 0 || h <= 0 || this.segs <= 0 ) return;

        const at = this.count * DRAW;

        if( at == this.draws.length ){
            const to = new Int32Array( 2 * at );
            to.set( this.draws );
            this.draws = to;
        }

        const d = this.draws;

        d[at]     = slot;
        d[at + 1] = this.first;
        d[at + 2] = this.segs;
        d[at + 3] = x;
        d[at + 4] = y;
        d[at + 5] = w;
        d[at + 6] = h;
        this.count++;
    }

    /** (called for each opened layer when the frame is submitted) */
    encode( encoder: GPUCommandEncoder, pipeline: GPURenderPipeline, buffer: GPUBuffer, group: GPUBindGroup ): void{
        if( !this.dirty || this.context === null || this.target === undefined ) return;

        this.dirty = false;

        this.target.resolveTarget = this.context.getCurrentTexture().createView();

        const pass = encoder.beginRenderPass( this.pass! );
        const d    = this.draws;

        pass.setPipeline( pipeline );

        for( let at = 0, end = this.count * DRAW; at < end; at += DRAW ){
            const from = d[at + 1]! * 4;

            offset[0] = d[at]! * SLOT;
            pass.setBindGroup( 0, group, offset, 0, 1 );
            pass.setVertexBuffer( 0, buffer, from );
            pass.setVertexBuffer( 1, buffer, from + 8 );
            pass.setScissorRect( d[at + 3]!, d[at + 4]!, d[at + 5]!, d[at + 6]! );
            pass.draw( 4, d[at + 2]! );
        }

        pass.end();
    }

    private drop(){
        const s = this.samples;

        if( s !== undefined && --s.users == 0 ){
            s.texture.destroy();

            if( pool.get( s.key ) === s ) pool.delete( s.key );
        }

        this.samples = undefined;
        this.target  = undefined;
        this.pass    = undefined;
    }

    /** Hides the canvas and releases its bitmaps; open() allocates them again. */
    hide(): void{
        const { can } = this;

        this.dirty = false;
        this.drop();

        if( can.width == 0 ) return;

        can.style.display = "none";
        can.width = can.height = 0;
    }
}
