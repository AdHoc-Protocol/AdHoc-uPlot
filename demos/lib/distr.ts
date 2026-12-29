/**
 * Rounds a value to a specific number of decimal places.
 * @param val The value to round.
 * @param dec The number of decimal places.
 */
export function roundDec(val: number, dec: number): number { return Math.round(val * (dec = 10 ** dec)) / dec; }

/** How leftover space is distributed among items. */
export const Justify = {
    SpaceBetween: 1,
    SpaceAround : 2,
    SpaceEvenly : 3,
} as const;

export type Justify = typeof Justify[keyof typeof Justify];

const coord = (i: number, offs: number, iwid: number, gap: number): number =>
    roundDec(offs + i * (iwid + gap), 6);

/**
 * Callback function definition for the distribution loop.
 * @param index The index of the current item.
 * @param coordinate The calculated coordinate/offset for the item.
 * @param width The calculated width of the item.
 */
export type DistrCallback = (index: number, coordinate: number, width: number) => void;

/**
 * Distributes items across a generic space based on a justification strategy.
 *
 * @param numItems Total number of items to distribute.
 * @param sizeFactor The percentage (0-1) of total space the items themselves occupy excluding gaps.
 * @param justify The alignment strategy (SpaceBetween, SpaceAround, or SpaceEvenly).
 * @param onlyIdx If provided (not null), calculates only for this specific index. If null, loops through all items.
 * @param each Callback function executed for the item(s).
 */
export function distr(
    numItems: number,
    sizeFactor: number,
    justify: Justify,
    onlyIdx: number | null,
    each: DistrCallback
): void {
    const space = 1 - sizeFactor;

    let gap = (
        justify === Justify.SpaceBetween ? space / (numItems - 1) :
        justify === Justify.SpaceAround  ? space / (numItems    ) :
        justify === Justify.SpaceEvenly  ? space / (numItems + 1) : 0
    );

    if (isNaN(gap) || gap === Infinity)
        gap = 0;

    const offs = (
        justify === Justify.SpaceBetween ? 0       :
        justify === Justify.SpaceAround  ? gap / 2 :
        justify === Justify.SpaceEvenly  ? gap     : 0
    );

    const iwid = sizeFactor / numItems;
    const _iwid = roundDec(iwid, 6);

    if (onlyIdx === null || onlyIdx === undefined)
        for (let i = 0; i < numItems; i++)
            each(i, coord(i, offs, iwid, gap), _iwid);
    else
        each(onlyIdx, coord(onlyIdx, offs, iwid, gap), _iwid);
}