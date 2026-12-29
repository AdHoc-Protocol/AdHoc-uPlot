export type Placement =
    | 'top' | 'top-start' | 'top-end'
    | 'bottom' | 'bottom-start' | 'bottom-end'
    | 'right' | 'right-start' | 'right-end'
    | 'left' | 'left-start' | 'left-end';

export type Options = {
    placement?: Placement;
    flip?: boolean;
    cap?: boolean; // restrict max-width/height to available space
    bound?: boolean; // keep within viewport
};

type Axis = 'x' | 'y';
type Side = 'top' | 'bottom' | 'left' | 'right';
type Align = 'start' | 'end' | 'center';

// improved type definitions for property lookups
const PROPS = {
    x: { 
        start: 'left' as const, 
        end: 'right' as const, 
        size: 'width' as const, 
        capitalizeSize: 'Width' as const,
        capitalizeStart: 'Left' as const,
        capitalizeEnd: 'Right' as const
    },
    y: { 
        start: 'top' as const, 
        end: 'bottom' as const, 
        size: 'height' as const, 
        capitalizeSize: 'Height' as const,
        capitalizeStart: 'Top' as const,
        capitalizeEnd: 'Bottom' as const
    }
};

// Helper to safely parse CSS values (handles 'none', 'auto', empty)
const getPixels = (value: string): number => {
    const parsed = parseFloat(value);
    return isNaN(parsed) ? 0 : parsed;
};

export default function positionOverlay(
    anchor: HTMLElement,
    overlay: HTMLElement,
    options: Options
): void {
    // 1. Reset styles to ensure calculations are based on intrinsic size
    Object.assign(overlay.style, {
        position: 'absolute',
        maxWidth: '',
        maxHeight: '',
        top: '',
        left: '',
        right: '',
        bottom: ''
    });

    // 2. Parse Placement
    const placement = options.placement || 'bottom';
    const [sideStr, alignStr] = placement.split('-');
    
    let side = sideStr as Side;
    let align = (alignStr || 'center') as Align;

    // 3. Determine Axis
    const axisSide: Axis = (side === 'top' || side === 'bottom') ? 'y' : 'x';
    const axisAlign: Axis = axisSide === 'x' ? 'y' : 'x';

    // 4. Get Rects
    const anchorRect = anchor.getBoundingClientRect();
    const offsetParent = overlay.offsetParent || document.body;
    
    // Calculate offsetParent Rect relative to viewport
    let offsetParentRect: DOMRect | { top: number, left: number, right: number, bottom: number, width: number, height: number };
    
    if (offsetParent === document.body || offsetParent === document.documentElement) {
        // If offset parent is body, we treat coordinates relative to the document root
        // adjusted by the viewport scroll to match getBoundingClientRect logic
        offsetParentRect = {
            top: -window.scrollY,
            left: -window.scrollX,
            right: window.innerWidth - window.scrollX,
            bottom: window.innerHeight - window.scrollY,
            width: window.innerWidth,
            height: window.innerHeight
        };
    } else {
        offsetParentRect = offsetParent.getBoundingClientRect();
    }

    const scrollContainer = scrollParent(overlay);
    const boundRect = scrollContainer 
        ? scrollContainer.getBoundingClientRect() 
        : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
        
    const overlayComputed = getComputedStyle(overlay);
    const offsetParentComputed = getComputedStyle(offsetParent);

    // 5. Flip Logic
    if (options.flip !== false) {
        const currentProp = PROPS[axisSide];
        const sideSpace = Math.abs(anchorRect[side] - boundRect[side]);
        
        const oppositeSide = side === currentProp.start ? currentProp.end : currentProp.start;
        const oppositeSpace = Math.abs(anchorRect[oppositeSide] - boundRect[oppositeSide]);
        
        const overlaySize = overlay[('offset' + currentProp.capitalizeSize) as keyof HTMLElement] as number;

        // If not enough room on selected side, and more room on opposite side, flip
        if (sideSpace < overlaySize && sideSpace < oppositeSpace) {
            side = oppositeSide;
        }
    }

    // Update Data Attribute
    overlay.dataset['placement'] = align === 'center' ? side : `${side}-${align}`;

    // Recalculate derived variables based on potentially flipped side
    const currentAxisSideProp = PROPS[axisSide]; // Recalculate because axis doesn't change, but we use this alias
    const oppositeSide = side === currentAxisSideProp.start ? currentAxisSideProp.end : currentAxisSideProp.start;

    // 6. Cap (Max Size) Logic
    if (options.cap !== false) {
        const applyCap = (axis: Axis, availableRoom: number) => {
            const props = PROPS[axis];
            const cssMaxSize = overlayComputed[`max${props.capitalizeSize}` as any];
            const marginStart = getPixels(overlayComputed[`margin${props.capitalizeStart}` as any]);
            const marginEnd = getPixels(overlayComputed[`margin${props.capitalizeEnd}` as any]);
            
            const roomWithoutMargins = availableRoom - (marginStart + marginEnd);
            
            // Check if css max-size is restrictive
            const cssMaxVal = cssMaxSize !== 'none' ? getPixels(cssMaxSize) : Infinity;

            if (roomWithoutMargins < cssMaxVal) {
                overlay.style[('max' + props.capitalizeSize) as any] = `${roomWithoutMargins}px`;
            }
        };

        // Cap along the main axis (height if placement is top/bottom)
        applyCap(axisSide, Math.abs(boundRect[side] - anchorRect[side]));
        
        // Cap along the alignment axis (width if placement is top/bottom)
        applyCap(axisAlign, boundRect[PROPS[axisAlign].size]);
    }

    // 7. Position Side (Main Axis)
    // We position based on the opposite side. 
    // E.g. if side is 'top', we set 'bottom' style relative to anchor top.
    const borderStart = getPixels(offsetParentComputed[`border${currentAxisSideProp.capitalizeStart}Width` as any]);
    
    let positionValue: number;
    
    if (side === currentAxisSideProp.start) {
        // Placing Top/Left: Position is relative to bottom/right of offset parent area
        // Calculation: Distance from offsetParent end to anchor start
        positionValue = offsetParentRect[currentAxisSideProp.end] - anchorRect[currentAxisSideProp.start];
    } else {
        // Placing Bottom/Right: Position is relative to top/left of offset parent area
        // Calculation: Distance from offsetParent start to anchor end
        positionValue = anchorRect[currentAxisSideProp.end] - offsetParentRect[currentAxisSideProp.start];
    }

    // Adjust for offsetParent border (position: absolute is inside the border)
    positionValue -= borderStart;

    Object.assign(overlay.style, {
        [side]: 'auto',
        [oppositeSide]: `${positionValue}px`
    });

    // 8. Position Alignment (Cross Axis)
    const alignProps = PROPS[axisAlign];
    const anchorAlignStart = anchorRect[alignProps.start];
    const anchorSize = anchorRect[alignProps.size];
    const offsetParentStart = offsetParentRect[alignProps.start];
    const overlaySize = overlay[('offset' + alignProps.capitalizeSize) as keyof HTMLElement] as number;
    const borderAlignStart = getPixels(offsetParentComputed[`border${alignProps.capitalizeStart}Width` as any]);

    // Calculate base position relative to offsetParent (top-left based)
    let alignPos = anchorAlignStart - offsetParentStart;

    if (align === 'end') {
        alignPos += anchorSize - overlaySize;
    } else if (align === 'center') {
        alignPos += (anchorSize / 2) - (overlaySize / 2);
    }
    // if 'start', alignPos remains at anchor start

    // 9. Bound (Shift) Logic
    if (options.bound !== false) {
        // Current overlay edges in viewport coordinates (approximate based on calculation)
        // We simply clamp the alignPos relative to the boundary
        
        const boundaryStart = boundRect[alignProps.start];
        const boundaryEnd = boundRect[alignProps.end];
        
        // Convert boundary to offsetParent space
        const limitStart = boundaryStart - offsetParentStart;
        const limitEnd = boundaryEnd - offsetParentStart - overlaySize;

        alignPos = Math.max(limitStart, Math.min(alignPos, limitEnd));
    }

    // Subtract border of offset parent
    alignPos -= borderAlignStart;

    Object.assign(overlay.style, {
        [alignProps.start]: `${alignPos}px`,
        [alignProps.end]: 'auto'
    });
}

function scrollParent(node: HTMLElement | null): HTMLElement | undefined {
    if (!node) return undefined;

    let parent = node.parentElement;
    while (parent) {
        const style = getComputedStyle(parent);
        const overflow = style.overflow + style.overflowX + style.overflowY;
        if (/(auto|scroll)/.test(overflow)) {
            return parent;
        }
        parent = parent.parentElement;
    }
    return undefined;
}