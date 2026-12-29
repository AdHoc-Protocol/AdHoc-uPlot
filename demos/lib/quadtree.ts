export function pointWithin(px: number, py: number, rlft: number, rtop: number, rrgt: number, rbtm: number): boolean {
    return rlft <= px && px <= rrgt && rtop <= py && py <= rbtm;
}

const MAX_OBJECTS = 10;
const MAX_LEVELS = 4;

export interface QuadItem {
    x: number;
    y: number;
    w: number;
    h: number;
    [key: string]: any;
}

export class Quadtree {
    x: number; y: number; w: number; h: number; l: number;
    o: QuadItem[];
    q: Quadtree[] | null;

    constructor(x: number, y: number, w: number, h: number, l: number = 0) {
        this.x = x; this.y = y; this.w = w; this.h = h; this.l = l; this.o = []; this.q = null;
    }

    split(): void {
        const t = this, x = t.x, y = t.y, w = t.w / 2, h = t.h / 2, l = t.l + 1;
        t.q = [
            new Quadtree(x + w, y,     w, h, l), // top right
            new Quadtree(x,     y,     w, h, l), // top left
            new Quadtree(x,     y + h, w, h, l), // bottom left
            new Quadtree(x + w, y + h, w, h, l), // bottom right
        ];
    }

    // invokes callback with overlapping quads
    quads(x: number, y: number, w: number, h: number, cb: (q: Quadtree) => void): void {
        const t = this, q = t.q!,
            hzMid = t.x + t.w / 2, vtMid = t.y + t.h / 2,
            startIsNorth = y < vtMid, startIsWest = x < hzMid,
            endIsEast = hzMid < x + w, endIsSouth = vtMid < y + h;

        if (startIsNorth && endIsEast)   cb(q[0]); // top-right
        if (startIsWest && startIsNorth) cb(q[1]); // top-left
        if (startIsWest && endIsSouth)   cb(q[2]); // bottom-left
        if (endIsEast && endIsSouth)     cb(q[3]); // bottom-right
    }

    add(o: QuadItem): void {
        const t = this;

        if (t.q !== null)
            return t.quads(o.x, o.y, o.w, o.h, q => q.add(o));

        const os = t.o;
        os.push(o);

        if( !( MAX_OBJECTS < os.length ) || !( t.l < MAX_LEVELS ) ) return;

        t.split();
        for (let i = 0; i < os.length; i++)
            t.quads(os[i].x, os[i].y, os[i].w, os[i].h, q => q.add(os[i]));
        t.o.length = 0;
    }

    get(x: number, y: number, w: number, h: number, cb: (item: QuadItem) => void): void {
        const t = this, os = t.o;

        for (let i = 0; i < os.length; i++)
            cb(os[i]);

        if (t.q !== null)
            t.quads(x, y, w, h, q => q.get(x, y, w, h, cb));
    }

    clear(): void { this.o.length = 0; this.q = null; }
}