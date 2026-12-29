// The <script> build: nothing to tree-shake there, so the global `uPlot` carries every builder as a static.

import * as builders from './builders';
import uPlot from './index';

const full: typeof uPlot & typeof builders = Object.assign( uPlot, builders );

export default full;
