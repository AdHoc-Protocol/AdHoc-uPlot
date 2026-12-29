import uPlot from '../src/uPlot';

// Structure: [ [x1, x2...], [y1a, y1b...], [y2a, y2b...] ]
type UPlotData = [ number[], ...( number | null )[][] ];

interface StackResult {
    data: uPlot.AlignedData;
    bands: uPlot.Band[];
}

/**
 * Standard stacking function.
 * Accumulates values from series 1..N to create stacked area data.
 * Generates "bands" to fill the areas between the stacked lines.
 */
export function stack( data: uPlot.AlignedData, omit: ( seriesIdx: number ) => boolean ): StackResult {
    const data2: ( number | null )[][] = [];
    let bands: uPlot.Band[]            = [];

    // Row 0 is always X-axis.
    const d0Len           = data[0]!.length;
    const accum: number[] = Array( d0Len ).fill( 0 );

    // Iterate y-axis series only.
    for ( let i = 1; i < data.length; i++ ) {
        const seriesData = data[i] as ( number | null )[];

        // If series is hidden (omitted), return raw data (it won't be drawn).
        // Otherwise, map through data, treating nulls as 0 for math, but preserving current totals.
        data2.push( omit( i ) ? seriesData : seriesData.map( ( v, idx ) => {
            const val = v === null ? 0 : Number( v );
            accum[idx] += val;
            return accum[idx];
        }));
    }

    // Generate bands to fill space between the current series and the next visible series.
    for ( let i = 1; i < data.length; i++ )
        if ( !omit( i ) ) {
            // Find next visible series index. (j > i becomes i < j)
            const nextIndex = data.findIndex( ( s, j ) => i < j && !omit( j ) );
            bands.push({ series: [ nextIndex, i ] } as uPlot.Band);
        }

    // Filter out bands where a valid connection wasn't found (-1).
    // (b.series[1] > -1 becomes -1 < b.series[1])
    bands = bands.filter( b => -1 < b.series[1] && -1 < b.series[0] );

    return {
        data: [ data[0], ...data2 ] as uPlot.AlignedData,
        bands,
    };
}

// Generate minimal uPlot options.
function getOpts( title: string, series: uPlot.Series[] ): Partial<uPlot.Options> {
    return { title, scales: { x: { time: false } }, series, cursor: {} };
}

interface StackedOptsResult {
    opts: Partial<uPlot.Options>;
    data: uPlot.AlignedData;
}

/**
 * Main entry point.
 * 1. Prepares data (interpolation, initial stacking).
 * 2. Overrides cursor/tooltips to show *original* values, not stacked values.
 * 3. Sets up hooks to re-stack data when series are toggled on/off.
 */
export function getStackedOpts(
    title: string,
    series: uPlot.Series[],
    data: uPlot.AlignedData,
    interp?: ( data: uPlot.AlignedData ) => uPlot.AlignedData
): StackedOptsResult {

    const opts = getOpts( title, series );

    // Apply interpolation (e.g., smoothing) if provided, otherwise use raw data.
    const interped = interp ? interp( data ) : data;

    // Perform initial stack.
    const stacked = stack( interped, i => false );
    opts.bands    = stacked.bands;

    // OVERRIDE: Cursor logic.
    // The chart draws stacked numbers, but the cursor must locate the *original* data point.
    opts.cursor!.dataIdx = ( _u, seriesIdx, closestIdx ) => closestIdx === undefined || data[seriesIdx][closestIdx] == null ? undefined : closestIdx;

    opts.series!.forEach( ( s, sIdx ) => {
        // OVERRIDE: Value formatting.
        // Display the raw, un-stacked value in the legend/tooltip.
        s.value = ( _u, _raw, seriesIdx, i ) => i === undefined ? undefined : data[seriesIdx][i] ?? undefined;

        // OVERRIDE: Point rendering.
        // Only draw points where the *original* data existed (ignore gaps filled by stacking).
        s.points = s.points ?? {};
        s.points.filter = ( u, seriesIdx, show ) => {
            if ( !show ) return undefined;
            const pts: number[] = [];
            data[seriesIdx].forEach( ( v, i ) => { if ( v != null ) pts.push( i ); });
            return pts;
        };
    });

    // FORCE: Y-Scale.
    // Ensure the Y-axis always starts at 0, regardless of data range.
    opts.scales = {
        ...opts.scales,
        y: { range: ( _self, data ) => [ 0, uPlot.rangeNum( 0, data[1] || 0, 0.1, true )[1] ] },
    };

    // HOOK: Re-stack on toggle.
    // When a user clicks a legend item to hide a series, we must recalculate the stack
    // so the remaining areas collapse down correctly.
    opts.hooks = {
        setSeries: [
            ( u ) => {
                // Re-run stack ignoring hidden series.
                const stacked = stack( data, idx => !u.series[idx].show );

                u.setBands( stacked.bands );
                u.setData( stacked.data );
            }
        ],
    };

    return { opts, data: stacked.data };
}

// ==========================================
// Advanced Stacking (Percent / Groups)
// ==========================================

interface InputSeries {
    values: ( number | null )[];
    negY?: boolean; // Invert value sign?
    scaleKey: string;
    stacking: {
        mode: 'none' | 'normal' | 'percent';
        group: string; // Group ID for multi-stack bars
    };
}

interface StackGroup {
    series: number[]; // Indices of series in this group
    acc: number[];    // Accumulator array for this group
    dir: number;      // 1 (negative stack) or -1 (positive stack)
}

/**
 * Advanced stacking logic supporting:
 * 1. Groups (Stack A next to Stack B).
 * 2. Negative values (Stacking down vs Stacking up).
 * 3. Percentage modes (100% stacked charts).
 */
export function stack2( series: InputSeries[] ): {
    data: ( number | null )[][],
    bands: { series: [ number, number ], dir: number }[]
} {
    const data: ( number | null )[][]                          = Array( series.length );
    const bands: { series: [ number, number ], dir: number }[] = [];

    // Assume uniform length across series.
    const dataLen = series[0].values.length;
    const zeroArr = Array( dataLen ).fill( 0 );

    const stackGroups     = new Map<string, StackGroup>();
    const seriesStackKeys = Array( series.length );

    // PASS 1: Calculate raw totals and 'normal' stacking.
    series.forEach( ( s, si ) => {
        const vals = s.values.slice();

        // Invert values if requested (e.g. for bidirectional charts).
        if ( s.negY )
            for ( let i = 0; i < vals.length; i++ )
                if ( vals[i] != null ) vals[i] = ( vals[i] as number ) * -1;

        if ( s.stacking.mode != 'none' ) {
            // Determine direction based on presence of positive values.
            // (v > 0 becomes 0 < v)
            const hasPos = vals.some( v => v !== null && 0 < v );

            // Unique key for Group + Direction.
            const stackKey = s.stacking.mode + s.scaleKey + s.stacking.group + ( hasPos ? '+' : '-' );
            seriesStackKeys[si] = stackKey;

            let group = stackGroups.get( stackKey );

            // Initialize new stack group if missing.
            if ( group == null ) {
                group = {
                    series: [],
                    acc:    zeroArr.slice(),
                    dir:    hasPos ? -1 : 1, // Direction for bands
                };
                stackGroups.set( stackKey, group );
            }

            // Add current series index to group (unshift guarantees order for bands).
            group.series.unshift( si );

            const stacked = data[si] = Array( dataLen );
            const { acc } = group;

            // Accumulate values.
            for ( let i = 0; i < dataLen; i++ ) {
                const v = vals[i];
                if ( v != null ) {
                    acc[i] += v;
                    stacked[i] = acc[i];
                } else
                    stacked[i] = v;
            }
        } else
            data[si] = vals; // No stacking, pass raw.
    });

    // PASS 2: Handle 'percent' mode.
    // Normalizes the calculated stack against the total accumulator to get 0-1 values.
    series.forEach( ( s, si ) => {
        if( s.stacking.mode != 'percent' ) return;

        const group = stackGroups.get( seriesStackKeys[si] );
        if ( !group ) return;

        const { acc } = group;
        const sign    = group.dir * -1; // Flip direction for calc
        const stacked = data[si];

        for ( let i = 0; i < dataLen; i++ ) {
            const v = stacked[i];
            // Avoid division by zero.
            if ( v != null && acc[i] !== 0 )
                stacked[i] = sign * ( v / acc[i] );
        }
    });

    // PASS 3: Generate Bands.
    // Connects adjacent series within the same stack group.
    stackGroups.forEach( group => {
        const { series, dir } = group;
        const lastIdx         = series.length - 1;

        series.forEach( ( si, i ) => {
            // If not the last series in the group, band to the next one.
            if( i == lastIdx ) return;

            const nextIdx = series[i + 1];
            // Indices shifted by +1 because uPlot data[0] is x-axis.
            bands.push({ series: [ si + 1, nextIdx + 1 ], dir });
        });
    });

    return { data, bands };
}