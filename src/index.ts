// Public entry: the chart is the default export, the path builders are named ones
// (`import uPlot, { bars } from 'adhoc-uplot'`).

// Side-effect CSS import lives here (the package entry) so Vite picks it up for bundling
// while the per-class auto-emitted dist/uPlot.d.ts stays free of unresolvable CSS references.
import './uPlot.css';

export { default } from './uPlot';
export * from './builders';
