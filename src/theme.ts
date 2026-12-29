// Theme: chart colors come from CSS custom properties, resolved per chart into canvas-ready colors.
//
// Set any of these on `.uplot` or an ancestor (e.g. per [data-theme]); unset ones derive from the text color the chart
// inherits, so charts follow a page's light/dark theme without configuration:
//   --u-text    axis values & labels, title, legend      default: currentColor
//   --u-grid    grid lines                               default: currentColor at 7%
//   --u-ticks   tick marks                               default: --u-grid
//   --u-border  axis border lines                        default: --u-grid
//   --u-cursor  crosshair lines                          default: #607D8B
//   --u-bg      fill of hollow points                    default: Canvas (the color-scheme's background)
// Colors given in options (axis.stroke, grid.stroke, …) take precedence.

import { doc, win } from './dom';
import type { uPlot } from './uPlot';

const gridCss = 'var(--u-grid, color-mix(in srgb, currentColor 7%, transparent))';

/** CSS color expression of each theme color, defaults included. */
export const themeCss: uPlot.Theme = {
    text  : 'var(--u-text, currentColor)',
    grid  : gridCss,
    ticks : `var(--u-ticks, ${ gridCss })`,
    border: `var(--u-border, ${ gridCss })`,
    cursor: 'var(--u-cursor, #607D8B)',
    bg    : 'var(--u-bg, Canvas)',
};

/** The style property of a chart's probe element each color resolves in (not `color`: that stays inherited). */
export const themeProps: Record<keyof uPlot.Theme, 'outlineColor' | 'borderTopColor' | 'borderRightColor' | 'borderBottomColor' | 'borderLeftColor' | 'backgroundColor'> = {
    text  : 'outlineColor',
    grid  : 'borderTopColor',
    ticks : 'borderRightColor',
    border: 'borderBottomColor',
    cursor: 'borderLeftColor',
    bg    : 'backgroundColor',
};

const gridFallback = 'rgba(0,0,0,0.07)';

/** Colors used while a chart isn't in a document (nothing to resolve against): the light theme. */
export const themeFallback: uPlot.Theme = {
    text  : '#000',
    grid  : gridFallback,
    ticks : gridFallback,
    border: gridFallback,
    cursor: '#607D8B',
    bg    : '#fff',
};

// ---- page theme changes ----
// one watcher for all charts: OS color-scheme changes, and attribute changes (class, data-theme, style) on <html> & <body>

const listeners = new Set<() => void>();

let watching = false;
let queued   = 0;

function flush(){
    queued = 0;
    listeners.forEach( callListener );
}

function callListener( fn: () => void ){
    fn();
}

function queue(){
    if( !queued ) queued = requestAnimationFrame( flush );
}

function startWatching(){
    if( win === undefined || doc === undefined ) return;

    watching = true;

    win.matchMedia( '(prefers-color-scheme: dark)' ).addEventListener( 'change', queue );

    const mo = new MutationObserver( queue );

    mo.observe( doc.documentElement, { attributes: true } );
    if( doc.body ) mo.observe( doc.body, { attributes: true } );
}

/** Calls fn (on the next frame) whenever the page theme may have changed. */
export function onThemeChange( fn: () => void ): void{
    if( !watching && win ) startWatching();

    listeners.add( fn );
}

export function offThemeChange( fn: () => void ): void{
    listeners.delete( fn );
}
