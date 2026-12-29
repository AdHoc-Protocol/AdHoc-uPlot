// https://stackoverflow.com/a/22080644

const boxMullerRandom = (() => {
    let phase = 0, x1: number, x2: number, w: number, z: number;

    return (): number => {
        if (!phase) {
            do {
                x1 = 2.0 * Math.random() - 1.0;
                x2 = 2.0 * Math.random() - 1.0;
                w = x1 * x1 + x2 * x2;
            } while (1.0 <= w);

            w = Math.sqrt((-2.0 * Math.log(w)) / w);
            z = x1 * w;
        }
        else
            z = x2 * w;

        phase ^= 1;

        return z;
    };
})();

export function randomWalk(value: number, steps: number, min: number | null = null, max: number | null = null): number[] {
    const rangeMin = min ?? -Infinity;
    const rangeMax = max ?? Infinity;

    const points = new Array<number>(steps);
    let r: number;

    for (let i = 0; i < steps; i++) {
        do r = boxMullerRandom();
        while (value + r < rangeMin || rangeMax < value + r);

        value += r;
        points[i] = value;
    }

    return points;
}