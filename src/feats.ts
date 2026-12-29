// Build-time feature flags: set one to `false` and the bundler drops the code behind it (custom lightweight builds).

/** Enables time-series support (temporal axes and logic). */
export const FEAT_TIME          = true;

/** Enables the Legend module. */
export const FEAT_LEGEND        = true;

/** Enables rendering of individual data points/markers. */
export const FEAT_POINTS        = true;

/** Global switch to enable path (line/area) rendering. */
export const FEAT_PATHS         = true;

/** Enables standard straight-line segments. */
export const FEAT_PATHS_LINEAR  = true;

/** Enables the heatmap. */
export const FEAT_PATHS_HEATMAP = true;

/** Enables scatter / bubble series (`series.xy`). */
export const FEAT_PATHS_SCATTER = true;

/** Enables `series.maxGap`: line breaks where samples are far apart in x. */
export const FEAT_MAX_GAP       = true;

/** Enables series lines drawn through WebGPU (`Options.gpu`). */
export const FEAT_GPU           = true;

/** Enables the gliding of a live window (`scales.x.smooth`). */
export const FEAT_LIVE          = true;

/** Enables the `uPlot.join()` data utility (outer-joins multiple x/y tables). */
export const FEAT_JOIN          = true;
