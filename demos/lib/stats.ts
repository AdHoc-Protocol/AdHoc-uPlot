// ported from https://stackoverflow.com/questions/14683467/finding-the-first-and-third-quartiles/51264621#51264621
export function percentile(arr: number[], p: number): number {
    // algo derived from Aczel pg 15 bottom
    if (1 <= p) // Replaces p >= 1
        return arr[arr.length - 1];

    let left = 0,
        right = 0;

    const n = p * (arr.length - 1) + 1;
    const pos = p * (arr.length + 1);

    if (1 <= pos) { // Replaces pos >= 1
        left = arr[Math.floor(n) - 1];
        right = arr[Math.floor(n)];
    }
    else {
        left = arr[0];
        right = arr[1];
    }

    if (left === right)
        return left;

    const part = n - Math.floor(n);

    return left + part * (right - left);
}

export function geoMean(arr: number[]): number {
    const logSum = arr.reduce((acc, val) => acc + Math.log(val), 0);
    return Math.exp(logSum / arr.length);
}

export interface StatsResult {
    count: number;
    min: number;
    max: number;
    sum: number;
    median: number;
    q1: number;
    q3: number;
    amean: number;
    gmean: number;
    variance: number;
    stddev: number;
}

export function stats(arr: number[]): StatsResult {
    arr = arr.slice().sort((a, b) => a - b);
    const n = arr.length;
    const sum = arr.reduce((acc, val) => acc + val, 0);
    const amean = sum / n;
    const gmean = geoMean(arr);
    const median = percentile(arr, 0.5);
    const q1 = percentile(arr, 0.25);
    const q3 = percentile(arr, 0.75);
    let variance = 0;
    let stddev = 0;

    let v1 = 0,
        v2 = 0;

    for (let i = 0; i < n; i++) {
        const dMean = arr[i] - amean;
        v1 += Math.pow(dMean, 2);
        v2 += dMean;
    }

    v2 *= v2 / n;
    // Logic preserved, simplified slightly
    variance = Math.max((v1 - v2) / (n - 1), 0);
    stddev = Math.sqrt(variance);

    return {
        count: n,
        min: Math.min(...arr),
        max: Math.max(...arr),
        sum: +sum.toFixed(2),
        median: +median.toFixed(2),
        q1: +q1.toFixed(2),
        q3: +q3.toFixed(2),
        amean: +amean.toFixed(2),
        gmean: +gmean.toFixed(2),
        variance: +variance.toFixed(2),
        stddev: +stddev.toFixed(2),
    };
}