import { fail } from './utils';

export type RingColumn = { [i: number]: number; readonly length: number };

/**
 * Columns of a ring buffer that a decoder writes row by row and a chart reads in place - the way to stream:
 * `u.setData( [ ring.x, col ], { ring, fit: false } )`. The chart takes `head` and `count` from the ring, and only the
 * rows appended or prepended since its last call count as new. After writing into a row that is already published, call
 * `changed()`.
 *
 * Live rows go to the newest end: fill slot `next` (at once or field by field as they are decoded),
 * then `append( x )` publishes it. A history block, sent oldest first, goes in front of the oldest
 * row: `reserve( n )`, fill slot `at( i )` for each item, then `prepend()`. A slot of -1 (the item
 * has no room) takes writes to a typed array and drops them. History never displaces newer rows.
 *
 * A ring holds `capacity - 1` rows: the spare slot is what `next` hands out.
 */
export class Ring{
    head : number = 0;
    count: number = 0;
    /** Rows ever appended and prepended: a chart reads from them which rows are new since it last looked. */
    appended : number = 0;
    prepended: number = 0;
    /** Rises when published rows may differ from what a chart has seen (see `changed`). */
    revision : number = 0;
    readonly capacity: number;
    readonly mask    : number;
    readonly x       : Float64Array;

    readonly #columns: RingColumn[] = [];
    #items   : number = 0; // size of the history block being filled
    #reserved: number = 0; // how many of its newest items have a slot

    constructor( capacity: number ){
        if( capacity < 2 || ( capacity & capacity - 1 ) !== 0 ) fail( 'Ring capacity must be a power of two' );
        this.capacity = capacity;
        this.mask     = capacity - 1;
        this.x        = this.column( Float64Array );
    }

    /** A new column of `capacity` slots that moves with the rows. */
    column<T extends RingColumn>( type: new ( length: number ) => T ): T {
        const col = new type( this.capacity );
        this.#columns.push( col );
        return col;
    }

    /** The slot the next `append` publishes: free until then. */
    get next(): number {
        return this.head + this.count & this.mask;
    }

    /** Publishes the slot `next` as the newest row and returns it. A full ring gives up its oldest row. */
    append( x: number ): number {
        if( this.count + this.#reserved === this.mask ){
            if( this.#reserved > 0 ) this.#reserved--;
            else{
                this.head = this.head + 1 & this.mask;
                this.count--;
            }
        }
        const slot = this.next;
        this.x[slot] = x;
        this.count++;
        this.appended++;
        return slot;
    }

    /** Starts a history block of `items` rows; a block not yet published is dropped. */
    reserve( items: number ): void {
        const free = this.mask - this.count;
        this.#items    = items;
        this.#reserved = items < free ? items : free;
    }

    /** The slot of history item `i` (0 = oldest), -1 when there is no room for it. */
    at( i: number ): number {
        return i < this.#items - this.#reserved ? -1 : this.head - this.#items + i & this.mask;
    }

    /**
     * Publishes the history block and returns how many rows it added. A row stays only if it is older
     * than every row already held and not newer than the block's next one, so an overlap with the live
     * end or a stray placeholder ( x <= 0 ) never breaks the order.
     */
    prepend(): number {
        const { x, mask, head } = this;
        const columns = this.#columns;
        const oldest  = this.count > 0 ? x[head]! : Infinity;

        let bound = oldest;
        let kept  = 0;

        for( let i = 1; i <= this.#reserved; i++ ){
            const from = head - i & mask;
            const t    = x[from]!;

            if( !( t > 0 && t < oldest && t <= bound ) ) continue;

            bound = t;
            kept++;

            const to = head - kept & mask;

            if( to !== from )
                for( let c = 0; c < columns.length; c++ ) columns[c]![to] = columns[c]![from]!;
        }

        this.head       = head - kept & mask;
        this.count     += kept;
        this.prepended += kept;
        this.#items = this.#reserved = 0;

        return kept;
    }

    /** Published rows were rewritten in place: charts read the whole window again. */
    changed(): void {
        this.revision++;
    }

    clear(): void {
        this.head = this.count = this.#items = this.#reserved = 0;
        this.revision++;
    }
}
