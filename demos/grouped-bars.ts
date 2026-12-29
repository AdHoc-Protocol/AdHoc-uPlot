import uPlot, { bars } from '../src/index';
import { distr, Justify } from './lib/distr.ts';

const SPACE_BETWEEN = Justify.SpaceBetween;

function pointWithin(
    px: number, py: number,
    rl: number, rt: number,
    rr: number, rb: number
) {
    return px >= rl && px <= rr && py >= rt && py <= rb;
}

interface QuadtreeItem {
    x: number;
    y: number;
    w: number;
    h: number;
    sidx: number;
    didx: number;
}

class Quadtree {
    o: QuadtreeItem[];
    q: Quadtree[] | null; // <--- This was the cause of your error
    x: number;
    y: number;
    w: number;
    h: number;
    l: number;

    constructor(x: number, y: number, w: number, h: number, l: number = 0) {
        this.x = x;
        this.y = y;
        this.w = w;
        this.h = h;
        this.l = l;
        this.o = [];
        this.q = null;
    }

    split() {
        const subW = this.w / 2;
        const subH = this.h / 2;

        this.q = [
            new Quadtree(this.x, this.y, subW, subH, this.l + 1),
            new Quadtree(this.x + subW, this.y, subW, subH, this.l + 1),
            new Quadtree(this.x, this.y + subH, subW, subH, this.l + 1),
            new Quadtree(this.x + subW, this.y + subH, subW, subH, this.l + 1)
        ];
    }

    add(item: QuadtreeItem) {
        if (pointWithin(item.x, item.y, this.x, this.y, this.x + this.w, this.y + this.h))
            if (this.o.length < 8 || this.l > 4) this.o.push(item);
            else {
                if (!this.q)
                    this.split();

                // Now TypeScript knows 'child' is a Quadtree, so .add() is valid
                this.q!.forEach(child => {
                    if (
                        item.x + item.w >= child.x &&
                        item.x <= child.x + child.w &&
                        item.y + item.h >= child.y &&
                        item.y <= child.y + child.h
                    ) child.add(item);
                });
            }
    }

    get(x: number, y: number, w: number, h: number, cb: (item: QuadtreeItem) => void) {
        this.o.forEach(item => {
             cb(item);
        });

        if (this.q)
            this.q.forEach(child => {
                if (
                    x + w >= child.x &&
                    x <= child.x + child.w &&
                    y + h >= child.y &&
                    y <= child.y + child.h
                ) child.get(x, y, w, h, cb);
             });
    }

    clear() {
        this.o.length = 0;
        this.q = null;
    }
}
// ==========================================
// PLUGIN TYPES
// ==========================================

export interface SeriesBarsPluginOptions {
    ori: uPlot.Orientation;
    dir: number; // 1 or -1
    radius?: number;
    stacked?: boolean;
    ignore?: number[]; // Series indices to ignore
    disp?: uPlot.Series.BarsPathBuilderOpts['disp'];
}

interface BarLayout {
    offs: number[];
    size: number[];
}

// ==========================================
// THE PLUGIN
// ==========================================

export function seriesBarsPlugin(opts: SeriesBarsPluginOptions) {
    let pxRatio: number;
    let font: string;

    const { ignore = [] } = opts;

    const radius = opts.radius ?? 0;

    function setPxRatio() {
        pxRatio = window.devicePixelRatio;
        font = Math.round(10 * pxRatio) + "px Arial";
    }

    setPxRatio();

    // Note: 'dppxchange' is not a standard DOM event, usually handled via matchMedia.
    // Keeping as-is from source, but casting to string for TS.
    window.addEventListener('dppxchange' as string, setPxRatio);

    const ori = opts.ori;
    const hz  = ori == 'horizontal';
    const dir = opts.dir;
    const stacked = opts.stacked;

    const groupWidth = 0.9;
    const groupDistr = SPACE_BETWEEN;

    const barWidth = 1;
    const barDistr = SPACE_BETWEEN;

    function distrTwo(groupCount: number, barCount: number, barSpread: boolean = true, _groupWidth: number = groupWidth): BarLayout[] {
        const out: BarLayout[] = Array.from({ length: barCount }, () => ({
            offs: Array(groupCount).fill(0),
            size: Array(groupCount).fill(0),
        }));

        distr(groupCount, _groupWidth, groupDistr, null, (groupIdx, groupOffPct, groupDimPct) => {
            distr(barCount, barWidth, barDistr, null, (barIdx, barOffPct, barDimPct) => {
                out[barIdx].offs[groupIdx] = groupOffPct + (barSpread ? (groupDimPct * barOffPct) : 0);
                out[barIdx].size[groupIdx] = groupDimPct * (barSpread ? barDimPct : 1);
            });
        });

        return out;
    }

    let barsPctLayout: (BarLayout | null)[];

    // We assume bars exists (it is part of standard uPlot but sometimes requires uPlot's internal types)
    const barsBuilder = bars({
        radius,
        disp: {
            x0: {
                unit: 'fraction',
                // discr: false, (unary, discrete, continuous)
                values: (u: uPlot, seriesIdx: number, idx0: number, idx1: number) => barsPctLayout[seriesIdx]!.offs,
            },
            size: {
                unit: 'fraction',
                // discr: true,
                values: (u: uPlot, seriesIdx: number, idx0: number, idx1: number) => barsPctLayout[seriesIdx]!.size,
            },
            ...opts.disp,
            /*
                // e.g. variable size via scale (will compute offsets from known values)
                x1: {
                    units: 1,
                    values: (u, seriesIdx, idx0, idx1) => bucketEnds[idx],
                },
            */
        },
        each: (u: uPlot, seriesIdx: number, dataIdx: number, lft: number, top: number, wid: number, hgt: number) => {
            // we get back raw canvas coords (included axes & padding). translate to the plotting area origin
            lft -= u.bbox.left;
            top -= u.bbox.top;
            qt.add({ x: lft, y: top, w: wid, h: hgt, sidx: seriesIdx, didx: dataIdx });
        },
    });

    function drawPoints(u: uPlot, sidx: number, i0: number, i1: number) {
        u.ctx.save();

        u.ctx.font = font;
        u.ctx.fillStyle = "#e6e6e6";

        uPlot.orient(u, sidx, (series, dataX, dataY, scaleX, scaleY, valToPosX, valToPosY, xOff, yOff, xDim, yDim, moveTo, lineTo, rect) => {
            const _dir = dir * (hz ? 1 : -1);

            // Ensure layout exists for this series
            const layout = barsPctLayout[sidx];
            if (!layout) return;

            const wid = Math.round(layout.size[0] * xDim);

            layout.offs.forEach((offs, ix) => {
                const val = dataY[ix];
                if( val == null ) return;

                const x0 = xDim * offs;
                const lft = Math.round(xOff + (_dir == 1 ? x0 : xDim - x0 - wid));
                const barWid = Math.round(wid);

                // valToPosY can return number or undefined, cast to number for math
                const yPos = valToPosY(val, scaleY, yDim, yOff) as number;

                const x = hz ? Math.round(lft + barWid / 2) : Math.round(yPos);
                const y = hz ? Math.round(yPos) : Math.round(lft + barWid / 2);

                u.ctx.textAlign = hz ? "center" : val >= 0 ? "left" : "right";
                u.ctx.textBaseline = !hz ? "middle" : val >= 0 ? "bottom" : "top";

                u.ctx.fillText(String(val), x, y);
            });
        });

        u.ctx.restore();
    }

   function range(_u: uPlot, [, dataMax]: uPlot.Range.Extents): uPlot.Range.MinMax {
        // no data: a default range
        if (Number.isNaN(dataMax)) return [0, 100];

        return [0, uPlot.rangeNum(0, dataMax, 0.05, true)[1]];
    }

    let qt: Quadtree;

    return {
        hooks: {
            init: (u: uPlot) => {
                // u.root is HTMLElement
                const cursors = u.root.querySelectorAll('.u-cursor-pt');
                for (let i = 0; i < cursors.length; i++) (cursors[i] as HTMLElement).style.borderRadius = 'unset';
            },
            drawClear: (u: uPlot) => {
                qt = qt || new Quadtree(0, 0, u.bbox.width, u.bbox.height);

                qt.clear();

                // force-clear the path cache to cause drawBars() to rebuild new quadtree
                u.series.forEach(s => {
                    s._paths = undefined;
                });

                const dataLen = u.data[0] ? u.data[0].length : 0;
                const seriesCount = u.series.length - 1 - ignore.length;

                barsPctLayout = [null, ...distrTwo(dataLen, seriesCount, !stacked, groupWidth)];
            },
        },
        opts: (u: uPlot, uOpts: uPlot. Options) => {
            const yScaleOpts: uPlot.Scale = {
                range,
                ori: hz ? 'vertical' : 'horizontal',
            };

            // hovered
            let hRect: QuadtreeItem | null;

            // Using uPlot.assign to merge options
            uPlot.assign(uOpts, {
                cursor: {
                    x: false,
                    y: false,
                    dataIdx: (u: uPlot, seriesIdx: number) => {
                        if (seriesIdx == 1) {
                            hRect = null;

                            const cx = u.cursor.left! * pxRatio;
                            const cy = u.cursor.top! * pxRatio;

                            qt.get(cx, cy, 1, 1, o => {
                                if (pointWithin(cx, cy, o.x, o.y, o.x + o.w, o.y + o.h))
                                    hRect = o;
                            });
                        }

                        return hRect && seriesIdx == hRect.sidx ? hRect.didx : undefined;
                    },
                    points: {
                        fill: "rgba(255,255,255, 0.3)",
                        bbox: (u: uPlot, seriesIdx: number) => {
                            const isHovered = hRect && seriesIdx == hRect.sidx;

                            return {
                                left: isHovered && hRect ? hRect.x / pxRatio : -10,
                                top: isHovered && hRect ? hRect.y / pxRatio : -10,
                                width: isHovered && hRect ? hRect.w / pxRatio : 0,
                                height: isHovered && hRect ? hRect.h / pxRatio : 0,
                            };
                        }
                    }
                },
                scales: {
                    x: {
                        time: false,
                        distr: 'ordinal',
                        ori,
                        dir,
                        // auto: true,
                        range: (u: uPlot) => {
                            let min = 0;
                            // Ensure data exists
                            let max = Math.max(1, (u.data[0] ? u.data[0].length : 1) - 1);

                            let pctOffset = 0;

                            distr(u.data[0]!.length, groupWidth, groupDistr, 0, (di, lftPct, widPct) => {
                                pctOffset = lftPct + widPct / 2;
                            });

                            const rn = max - min;

                            if (pctOffset == 0.5)
                                min -= rn;
                            else {
                                const upScale = 1 / (1 - pctOffset * 2);
                                const offset = (upScale * rn - rn) / 2;

                                min -= offset;
                                max += offset;
                            }

                            return [min, max];
                        }
                    },
                    rend: yScaleOpts,
                    size: yScaleOpts,
                    mem: yScaleOpts,
                    inter: yScaleOpts,
                    toggle: yScaleOpts,
                }
            });

            if (!hz) uOpts.padding = [0, undefined, 0, undefined];

            // Ensure axes array exists
            uOpts.axes = uOpts.axes || [];
            if (!uOpts.axes[0]) uOpts.axes[0] = {};

            uPlot.assign(uOpts.axes[0], {
                splits: (u: uPlot, axisIdx: number) => {
                    const _dir = dir * (hz ? 1 : -1);
                    // Access internal _data structure if necessary, but usually data[0] is preferable unless specifically looking for alignment
                    const splits = Array.from( u._data[0] );
                    return _dir == 1 ? splits : splits.reverse();
                },
                values: (u: uPlot) => u.data[0],
                gap: 15,
                size: hz ? 40 : 150,
                labelSize: 20,
                grid: { show: false },
                ticks: { show: false },

                side: hz ? 'bottom' : 'left',
            });

            uOpts.series!.forEach((s, i) => {
                if (i > 0 && !ignore.includes(i))
                    uPlot.assign(s, {
                        // pxAlign: false,
                        // stroke: "rgba(255,107,107,0.5)",
                        paths: barsBuilder,
                        points: {
                            show: drawPoints
                        }
                    });
            });
        }
    };
}