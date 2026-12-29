# AdHoc-uPlot

**A canvas chart for live and very large time series. Written in TypeScript, with ring buffers as the native data model.**

### ▶ [Open the live dashboard](https://adhoc-protocol.github.io/AdHoc-uPlot/demos/dashboard.html) · [All demos](https://adhoc-protocol.github.io/AdHoc-uPlot/demos/index.html)

![A dark dashboard with CPU, memory, network, disk and link state charts](docs/img/dashboard.png)

AdHoc-uPlot was made in the context of [AdHoc protocol](https://github.com/AdHoc-Protocol/AdHoc-protocol), a code generator
for binary protocols. A monitoring dashboard gets a stream of binary packs and must show them at once. This library is the
chart part of that task: the code that decodes a pack writes straight into the arrays that the chart draws.

You can also use the library without AdHoc protocol. It has no runtime dependencies.

AdHoc-uPlot started as a fork of [uPlot](https://github.com/leeoniya/uPlot) by Leon Sorokin, and uPlot is its inspiration.
Little of the original stayed unchanged. The data model, the interaction model, the public API and the source language are
different.

- [Live dashboard](https://adhoc-protocol.github.io/AdHoc-uPlot/demos/dashboard.html)
- [At a glance](#at-a-glance)
- [Measured against uPlot](#measured-against-uplot)
- [Live data in a ring buffer](#live-data-in-a-ring-buffer)
- [What the chart draws again](#what-the-chart-draws-again)
- [What is new](#what-is-new)
- [Quick start](#quick-start)
- [Use it with AdHoc protocol](#use-it-with-adhoc-protocol)
- [Move from uPlot](#move-from-uplot)
- [Development](#development)

## At a glance

| Speed, memory and size | uPlot 1.6.32 | AdHoc-uPlot | AdHoc-uPlot is |
|:--|--:|--:|:--|
| Zoom over 10 million points, one frame | 72 ms | 1.4 ms | **50 times faster** |
| Pan over 10 million points, one frame | 60 ms | 0.43 ms | **140 times faster** |
| New point on a stream (window of 131 072) | 4.6 ms | 0.39 ms | **12 times faster** |
| Memory allocated for that point | 5.2 MB | 2 KB | **2500 times less** |
| Dashboard of 32 live charts, JavaScript for one update | 22 ms | 4.8 ms | **4.6 times faster** |
| Script build, minified and gzip | 22 KB | 43 KB | 2 times larger |

| Features | uPlot 1.6.32 | AdHoc-uPlot |
|:--|:--|:--|
| Streaming | You shift or copy the arrays, then call `setData` | A ring buffer (`uPlot.Ring`) drawn in place |
| Series lines on the graphics processor (WebGPU) | No | By default, where the browser has it |
| Pan and zoom with mouse, pen, touch | Drag to zoom. Pan, wheel and touch are demo plugins | Built in |
| Smooth scrolling of a live window | Your code | Built in |
| Charts out of view | Drawn on every change | Not drawn. Far from view, they release their canvas |
| State timeline, heatmap, candles | Demo plugins | Built in |
| Light and dark themes | Colors in options | CSS custom properties |
| Unused chart types in your bundle | Included | Left out |
| Source | JavaScript with type declarations | Strict TypeScript |
| Unit tests | None | Yes, plus browser checks |

The library is larger than uPlot, and its API is not compatible. An application bundle that imports only the chart takes
37 KB after minification and gzip. See [Move from uPlot](#move-from-uplot).

## Measured against uPlot

![Ten million points in one chart, and 2000 of the same points](docs/img/million.png)

The numbers below are medians of five runs in Chrome 159 with a GPU canvas (NVIDIA RTX A2000, Windows 11). The device
pixel ratio is 1 where no other value is given. Each library has its default options, so AdHoc-uPlot draws large charts
with WebGPU. Absolute times change with the computer and its load, so compare the columns. To get the numbers on your
computer, run `npm run bench:uplot`.

### Zoom and pan over large data

One series, chart of 1200 x 600 px, `Float64Array` columns. The time of a frame is the JavaScript time on the main thread,
without the GPU raster. A zoom goes between 100% and 50% of the data. A pan moves a 50% window. Less time is better.

| Operation | Points | uPlot | AdHoc-uPlot | AdHoc-uPlot is |
|:--|--:|--:|--:|:--|
| Zoom | 166 000 | 1.8 ms | 0.47 ms | **3.7 times faster** |
| Zoom | 1 000 000 | 7.2 ms | 1.0 ms | **7 times faster** |
| Zoom | 10 000 000 | 72 ms | 1.4 ms | **50 times faster** |
| Pan | 1 000 000 | 4.6 ms | 0.33 ms | **14 times faster** |
| Pan | 10 000 000 | 60 ms | 0.43 ms | **140 times faster** |
| `redraw()` after the data changed | 10 000 000 | 123 ms | 52 ms | **2.4 times faster** |
| First render, until the pixels are read back | 10 000 000 | 117 ms | 65 ms | **1.8 times faster** |

The large gain applies to data that did not change. After a change, the chart must read the data again.
Up to 1 million points, the first render takes about the same time in both libraries.

### Streaming

Three series, one new point for each frame, the window is full. All the numbers are for one new point. Less is better.

| Cost | Window | uPlot, as in its demo | uPlot, its best way | AdHoc-uPlot | Against the best way of uPlot |
|:--|--:|--:|--:|--:|:--|
| CPU time | 8 192 | 1.4 ms | 1.3 ms | 0.37 ms | **3.5 times faster** |
| CPU time | 131 072 | 6.2 ms | 4.6 ms | 0.39 ms | **12 times faster** |
| Memory allocated | 8 192 | 1 MB | 513 KB | 1.9 KB | **270 times less** |
| Memory allocated | 131 072 | 13 MB | 5.2 MB | 2.1 KB | **2500 times less** |

- **As in its demo:** new arrays for each point, with `slice()` and `concat()`.
- **Its best way:** `push()` and `shift()`, or `subarray()` views of typed arrays.
- **AdHoc-uPlot:** a `uPlot.Ring` and `setData`.

With 131 072 points, `slice()` and `concat()` alone take about 1.7 ms. That is 4 times a full update of AdHoc-uPlot.

Less allocated memory means fewer garbage collection pauses. With the large window, uPlot made 1500 to 2000 collections
for 1000 points. AdHoc-uPlot made 2.

### A dashboard of live charts

32 charts of 300 x 150 px, three series in each. Each chart receives one new point, then all of them draw. uPlot gets
`subarray()` views of typed arrays, AdHoc-uPlot gets rings. The CPU time is the sum of all browser processes.

| Window of each chart | Pixel ratio | JavaScript, uPlot | JavaScript, AdHoc-uPlot | All CPU, uPlot | All CPU, AdHoc-uPlot |
|--:|--:|--:|--:|--:|--:|
| 511 points | 1 | 4.8 ms | 3.9 ms | 16 ms | 15 ms |
| 511 points | 2 | 6.1 ms | 3.4 ms | 39 ms | 35 ms |
| 8 191 points | 1 | 22 ms | 4.8 ms | 33 ms | **19 ms** |
| 8 191 points | 2 | 18 ms | 3.3 ms | 27 ms | **14 ms** |

With short windows, the browser does most of the work, and the two libraries cost about the same. With long windows,
AdHoc-uPlot uses about half of the CPU time.

### Memory: what is better and what is not

| Case | AdHoc-uPlot compared with uPlot |
|:--|:--|
| Memory allocated on a stream | **270 to 2500 times less** (see above) |
| A column of small integers with gaps | **4 times less** in Chrome: `Uint8Array` uses 1 byte for each value, a plain array with `null` uses 4 |
| 20 small charts, each with 3 series of 1000 points | about 1 MB more |
| Large data that does not change | **about 1.1 times more** |
| Memory of the GPU process, a large chart with WebGPU | **some tens of MB more** |

- **Small column types.** Set `series.gapValue` to mark a gap in an integer column. uPlot marks a gap only with `null`,
  which a typed array cannot hold.
- **Large data that does not change.** To zoom fast, the chart builds an index of minimum and maximum values. The index
  uses about 1 MB for each million points of one series. A `Float64Array` column of that length uses 8 MB.
- **Graphics processor.** WebGPU needs memory of its own. `gpu: false` draws on the 2D canvas only.

## Live data in a ring buffer

See it work: [**open the live dashboard**](https://adhoc-protocol.github.io/AdHoc-uPlot/demos/dashboard.html). CPU, memory and each disk write into rings, at up to
1000 samples per second. You can zoom, pan into older history and break the link.

[![The live dashboard: a ring for each disk, and a lost link leaves a gap](docs/img/live-dashboard.png)](https://adhoc-protocol.github.io/AdHoc-uPlot/demos/dashboard.html)

This is the largest difference from uPlot. uPlot is a fast chart for a set of data that you give to it. It has no streaming
data model. Its README says: "if you need 60fps performance with massive streaming datasets, uPlot can only get you so far".

uPlot has no way to add a point, and its arrays start at index 0. To show live data, you give it a new full window for each
new point. Its own demo [`sine-stream.html`](https://github.com/leeoniya/uPlot/blob/1.6.32/demos/sine-stream.html) does this:

```js
// uPlot: for each tick, new arrays without the oldest point and with the newest one
xs = xs.slice(1).concat(now);
ys = ys.slice(1).concat(value);
u.setData([xs, ys]);
```

So each tick has three costs. You move all the points. The old arrays or the old line become garbage. The chart reads the
full window again.

![uPlot copies the window for each new value, throws the old one away and reads all of it. AdHoc-uPlot writes one slot of a ring and updates one block of an index](docs/img/live-data.svg)

AdHoc-uPlot reads a **ring buffer**: typed columns with a fixed length that is a power of two, plus two numbers, `head` and
`count`. A new point goes into one free slot. Nothing moves, and no data array is made or thrown away. The index of minimum
and maximum values changes only for that slot.

`uPlot.Ring` keeps the columns, `head` and `count`. It is the one way to stream. Fill the free slot, publish the row, then
give the ring to the chart. The chart reads only the rows that are new since its last call:

```ts
const ring = new uPlot.Ring( 4096 );              // ring.x is the time column
const load = ring.column( Float32Array );

load[ring.next] = value;                          // fill the free slot
ring.append( time );                              // publish the row
u.setData( [ ring.x, load ], { ring, fit: false } );
```

For a block of history, use `ring.reserve( n )`, fill the slots `ring.at( i )` and call `ring.prepend()`. A ring holds one
row less than its capacity, and history does not push out newer rows. If you write into a row that is already published,
call `ring.changed()`.

Many calls in one task cause one update. When the view is at the newest point, it follows the data. When the user looks at
older data, the view stays. If you set the `onLoadRange` callback, the chart calls it when the view goes past the oldest or
the newest point. Then you can load more history.

### Where the gain comes from

![For one new value in a window of 131 072: 6.2 ms and 13 MB with uPlot, 0.39 ms and 2 KB with AdHoc-uPlot](docs/img/gain.svg)

The chart does not read the whole window to draw it. It keeps an index of minimum and maximum values, and it asks that index
for each pixel column. The same index makes zoom and pan over large data fast:

![For one pixel column uPlot reads about 8 300 points, AdHoc-uPlot about 50 values of the index](docs/img/index.svg)

## What the chart draws again

The canvas is cleared and drawn again for each new frame, as in uPlot. The savings are in the work before and around it:

- Many changes in one task become **one frame**. uPlot does this too.
- A chart that is not in view **does not draw** until it comes back.
- A mouse move changes only the cursor elements. It does not draw the canvas. uPlot does this too.
- The built-in formatters keep tick labels, so a pan does not format the same tick twice.
- With dense data, a line has at most four points for each pixel column. uPlot does this too.
- When a dense live line scrolls, the chart keeps the pixel columns that it has and reads only the new ones. The columns
  stay with their data, so spikes and edges do not shimmer.
- All charts of a page draw in one animation frame, and send their lines to the graphics processor together.
- A chart far from view releases its canvas, and draws again when it comes near.
- For large data that does not change, the chart asks an index for the minimum and maximum of a pixel column. It does not
  read every point. The chart uses the index from 16 points for each pixel column.

As a result, the cost of a zoom over such data depends mostly on the width of the chart, not on the number of points.

## What is new

### Gaps and data

- `null`, `NaN` and `series.gapValue` are gaps.
- `series.maxGap` breaks a line where the source sent nothing for too long.

### Scatter and bubbles

A series can have its own typed columns, `series.xy`: `x`, `y`, and optionally `size` (diameter in CSS pixels) and `color`
(an index into the `palette` of `scatter`). All series of such a chart have their own columns, and the chart
has no data argument. The cursor finds the marker under the pointer. After you change the columns, call `u.setData(u.data)`.

```ts
new uPlot( {
    width: 800, height: 400,
    scales: { x: { time: false } },
    series: [ {}, { stroke: 'red', xy: { x: new Float32Array( xs ), y: new Float32Array( ys ) } } ],
}, undefined, document.body );
```

### Pan and zoom

- Drag to pan. Use the wheel or two fingers to zoom. Double-click or double-tap to reset.
- The gestures work with a mouse, a pen and touch.
- `scales.x.span` keeps a window of fixed width at the newest data.
- A time window with `span` and ring data scrolls smoothly between the samples, with no code in your application.
  Its right edge stays about one sample behind the newest point. It costs a redraw at frame rate while data arrives.
  Between two samples the chart does not draw again: it shifts layers that it drew once. A chart with `draw` hooks draws every step, and so does `scales.x.layer: false`.
  The motion takes at most 30 steps a second. A number in `scales.x.smooth` sets another limit (less uses less processor time), and `false` gives one step per sample.
- `cursor.sync.x` moves the x range of all charts in a group together.

### Chart types

Lines, areas, steps, splines, bars and points come from uPlot. These are new: `timeline`,
`heatmap` and `candles`.

The path builders are named exports, so a bundle contains only those that you import:

```ts
import uPlot, { bars, stepped } from 'adhoc-uplot';

const series = [ {}, { paths: bars() }, { paths: stepped( { align: 1 } ) } ];
```

With the `<script>` build, they are statics of the chart: `uPlot.bars()`.

![A heatmap of the load of 16 processor cores, and a candle chart](docs/img/lanes.png)

### Graphics processor

- Where the browser has WebGPU on a graphics processor, the library draws the series lines with it. This needs no code in your application. `gpu: false` turns it off.
- A chart uses it only when the result looks the same as before: opaque solid lines, no visible points, no bands, no `draw` or `drawSeries` hooks. All other charts, and small charts, are drawn as before.
- These lines are not in `u.ctx.canvas`. If your code copies the pixels of a chart, set `gpu: false`.

### Themes

A chart takes its text color from the page. It follows the light or dark theme of the system, and theme changes on
`<html>` or `<body>`. If you change the theme on a different element, call `u.syncTheme()`. To change the colors, set
`--u-text`, `--u-grid`, `--u-ticks`, `--u-border`, `--u-cursor` or `--u-bg` in CSS.

![The same chart on a light page and on a dark page](docs/img/themes.png)

### TypeScript

- All the source code is strict TypeScript.

- Options, callbacks and hooks have full types.
- Text codes replace number codes: `distr: 'log'`, `side: 'left'`.

## Quick start

The package is not on npm yet. Build it from source, then install it into your project:

```bash
git clone https://github.com/AdHoc-Protocol/AdHoc-uPlot
cd AdHoc-uPlot
npm install
npm run build              # dist/: ES module, minified script, CSS, type declarations
cd ../your-project
npm install ../AdHoc-uPlot
```

```ts
import uPlot from 'adhoc-uplot';
import 'adhoc-uplot/css';

const u = new uPlot( {
    width : 800,
    height: 400,
    series: [ {}, { label: 'CPU', stroke: 'red' } ],
}, [
    [ 1700000000, 1700000060, 1700000120 ],   // x: Unix seconds
    [ 12, 30, null ],                          // y: null is a gap
], document.body );

u.setScale( 'x', { min: 1700000000, max: 1700000090 } );
```

## Use it with AdHoc protocol

[AdHoc protocol](https://github.com/AdHoc-Protocol/AdHoc-protocol) generates the code that reads and writes binary packs.
For each pack, you can ask the generator for an **implemented** class, or for an **abstract** class or interface, as your
task needs:

- **Implemented:** the generated class keeps the field values. You read them from the object.
- **Abstract:** the generated TypeScript class or interface declares a setter for each field, and you write the setters.

For a chart, ask for the abstract form. Your setters can then write straight into the columns of the chart. There are no
message objects and no conversion pass.

```ts
const ring = new uPlot.Ring( 8192 );              // ring.x is the time column
const load = ring.column( Uint8Array );

class CpuReceiver extends Protocol.CPU {          // generated: abstract, a setter for each field
    slot = 0;
    protected set _Load( v: number ){ load[this.slot] = v; }
}

// a live pack is decoded into the free row, then published
receiver.slot = ring.next;                        // in the allocator, before decoding
ring.append( time );                              // when the pack is complete
chart.setData( [ ring.x, load ], { ring, fit: false } );

// history: reserve( n ), decode item i into slot at( i ), then prepend()
```

A ring of 8192 slots holds 8191 rows. The free slot receives the next pack.

### Several sources

A stream often mixes packs from sources of one kind, for example network adapters. Give each source a ring of its own:
the decoder reads the id and writes into that ring, and the charts of the source read its columns in place.

```ts
const rings = new Map<number, AdapterRing>();   // AdapterRing: a uPlot.Ring with its columns
const ring  = rings.get( id ) ?? addRing( id ); // and the charts of the new source
ring.sent[ring.next] = sent;
ring.append( time );
```

## Move from uPlot

AdHoc-uPlot is not a drop-in replacement.

<details>
<summary>Changed and removed API</summary>

| uPlot | AdHoc-uPlot |
|:--|:--|
| `setData(data, false)` | `setData(data, { fit: false })`. The x view still follows the data if it did before. To keep a range, call `setScale('x', …)` in the same task. |
| `redraw(rebuildPaths, recalcAxes)` | `redraw(rebuild)` |
| Drag to select and zoom: `select`, `setSelect`, `hooks.setSelect`, `cursor.drag` | Removed. A drag pans. The gestures are fixed. |
| `cursor.bind`, `cursor.lock` | Removed |
| `focus: { alpha }` | `cursor.focus.alpha` |
| `addBand`, `setBand`, `delBand` | `setBands(list)` |
| `series.values` returns `{ Open: …, Close: … }`, and its keys are the columns | `legend.columns: [ 'Open', 'Close' ]`, and `values( u, seriesIdx, idx, out )` fills `out[0]`, `out[1]` |
| `legend.values[i]` is an object | An array of cells: one per column, else one |
| `stroke` and `fill` functions run on each draw | They run again when their inputs change: plot box, data, value scale ranges, theme, shown or focused series. After a change of other state, call `redraw(false)`. |
| `scale.range( u, min, max, key )`, with `null` when there is no data | `scale.range( u, [ min, max ], key )`, with `NaN` when there is no data. You can write the result into the array that you get. |
| `axis.values` returns a new array | It can fill the `out` argument and return it. A new array still works. |
| `cursor.sync.scales`, `match`, `values` | `cursor.sync.x`, `matchSeries` |
| Cursor sync by x value | Sync by position. Use `sync.x` to share the x range. |
| `mode: 2`, `series.facets` | `series.xy` and `scatter` |
| `uPlot.paths.bars()` and the other builders | `import { bars } from 'adhoc-uplot'` |
| `scale.distr: 1, 2, 3, 4, 100` | `'linear'`, `'ordinal'`, `'log'`, `'asinh'`, `'custom'` |
| `scale.ori: 0, 1` | `'horizontal'`, `'vertical'` |
| `axis.side: 0 to 3` | `'top'`, `'right'`, `'bottom'`, `'left'` |
| Number codes of `axis.align`, `axis.alignTo`, range `mode`, bars `unit` | Text codes |
| `null` in options and callback results | `undefined`. `null` stays a gap in the data. |
| `uplot/dist/uPlot.min.css` | `adhoc-uplot/css` |
| CommonJS build | ES module and script builds only |

Your own path builders must read a ring buffer as `data[(i + u.head) & u.mask]`, for `i` from 0 to `u.count - 1`.

If you change values in the arrays, call `setData` or `redraw()`. The index does not see the change without that call.

</details>

## Development

```bash
npm run dev          # demos on http://localhost:5173
npm run site         # demos as static pages in site/, GitHub Actions publishes them
npm run check        # types of the library, demos and tests
npx playwright install chromium
npm test             # unit tests and browser checks
npm run test:ab      # picture and speed comparison with the last commit
npm run bench:uplot  # comparison with uPlot (needs Google Chrome, takes a long time)
node scripts/screenshots.mjs   # the screenshots of this page
node scripts/diagrams.mjs      # the diagrams of this page
node scripts/thumbnails.mjs    # the pictures of the demo index
```

You need Node.js 22.12 or later. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the library works inside.

## Credits and license

[uPlot](https://github.com/leeoniya/uPlot) by Leon Sorokin is the base and the inspiration of this project. Its ideas of a
small canvas core, columns of data and path builders are the foundation here.

MIT. See [LICENSE](LICENSE). The diagrams use the font Coming Soon, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
