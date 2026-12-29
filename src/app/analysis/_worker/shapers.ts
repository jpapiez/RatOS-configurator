'use client';
/**
 * Adapted from Dmitry Butyugin <dmbutyugin@google.com> input shaper code in Klipper.
 * This file may be distributed under the terms of the GNU GPLv3 license.
 */
import { shaperDefaults } from '@/app/analysis/_worker/input-shaper';
import { shadableTWColors } from '@/app/_helpers/colors';

export type Shaper = [number[], number[]];

export type ShaperModels = 'zv' | 'mzv' | 'zvd' | 'ei' | '2hump_ei' | '3hump_ei';

export type InputShaperModel = {
	minFreq: number;
	initFunc: (shaperFrequency: number, dampingRatio: number) => Shaper;
	name: ShaperModels;
	color: keyof typeof shadableTWColors;
};

export function inputShaperCfg(
	name: ShaperModels,
	initFunc: (shaperFrequency: number, dampingRatio: number) => Shaper,
	minFreq: number,
	color: keyof typeof shadableTWColors,
): InputShaperModel {
	return { name, initFunc, minFreq, color };
}

export function getNoneShaper(): Shaper {
	return [[], []];
}

export function getZvShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const df = Math.sqrt(1 - dampingRatio ** 2);
	const K = Math.exp((-dampingRatio * Math.PI) / df);
	const tD = 1 / (shaperFreq * df);
	const A = [1, K];
	const T = [0, 0.5 * tD];
	return [A, T];
}

export function getZvdShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const df = Math.sqrt(1 - dampingRatio ** 2);
	const K = Math.exp((-dampingRatio * Math.PI) / df);
	const tD = 1 / (shaperFreq * df);
	const A = [1, 2 * K, K ** 2];
	const T = [0, 0.5 * tD, tD];
	return [A, T];
}

export function getMzvShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const df = Math.sqrt(1 - dampingRatio ** 2);
	const K = Math.exp((-0.75 * dampingRatio * Math.PI) / df);
	const tD = 1 / (shaperFreq * df);

	const a1 = 1 - 1 / Math.sqrt(2);
	const a2 = (Math.sqrt(2) - 1) * K;
	const a3 = a1 * K * K;

	const A = [a1, a2, a3];
	const T = [0, 0.375 * tD, 0.75 * tD];
	return [A, T];
}

export function getEiShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const vTol = 1 / shaperDefaults.SHAPER_VIBRATION_REDUCTION; // vibration tolerance
	const df = Math.sqrt(1 - dampingRatio ** 2);
	const tD = 1 / (shaperFreq * df);
	const dr = dampingRatio;

	const a1 = 0.24968 + 0.24961 * vTol + (0.80008 + 1.23328 * vTol + (0.49599 + 3.17316 * vTol) * dr) * dr;
	const a3 = 0.25149 + 0.21474 * vTol + (-0.83249 + 1.41498 * vTol + (0.85181 - 4.90094 * vTol) * dr) * dr;
	const a2 = 1 - a1 - a3;

	const t2 =
		0.4999 +
		((0.46159 + 8.57843 * vTol) * vTol +
			((4.26169 - 108.644 * vTol) * vTol + (1.75601 + 336.989 * vTol) * vTol * dr) * dr) *
			dr;

	const A = [a1, a2, a3];
	const T = [0, t2 * tD, tD];
	return [A, T];
}

/**
 * Each row holds the coefficients of a polynomial in the damping ratio,
 * lowest power first: one row per pulse.
 */
function getShaperFromExpansionCoeffs(shaperFreq: number, dampingRatio: number, t: number[][], a: number[][]): Shaper {
	const evaluate = (coeffs: number[]) => coeffs.reduceRight((sum, coeff) => sum * dampingRatio + coeff, 0);
	const A = a.map(evaluate);
	const T = t.map((coeffs) => evaluate(coeffs) / shaperFreq);
	return [A, T];
}

export function get2HumpEiShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const t = [
		[0, 0, 0, 0],
		[0.4989, 0.1627, -0.54262, 6.1618],
		[0.99748, 0.18382, -1.5827, 8.1712],
		[1.4992, -0.09297, -0.28338, 1.8571],
	];
	const a = [
		[0.16054, 0.76699, 2.2656, -1.2275],
		[0.33911, 0.45081, -2.5808, 1.7365],
		[0.34089, -0.61533, -0.68765, 0.42261],
		[0.15997, -0.60246, 1.0028, -0.93145],
	];
	return getShaperFromExpansionCoeffs(shaperFreq, dampingRatio, t, a);
}

export function get3HumpEiShaper(shaperFreq: number, dampingRatio: number): Shaper {
	const t = [
		[0, 0, 0, 0],
		[0.49974, 0.23834, 0.44559, 12.472],
		[0.99849, 0.29808, -2.3646, 23.399],
		[1.4987, 0.10306, -2.0139, 17.032],
		[1.9996, -0.28231, 0.61536, 5.4045],
	];
	const a = [
		[0.11275, 0.76632, 3.2916, -1.4438],
		[0.23698, 0.61164, -2.5785, 4.8522],
		[0.30008, -0.19062, -2.1456, 0.13744],
		[0.23775, -0.73297, 0.46885, -2.0865],
		[0.11244, -0.45439, 0.96382, -1.46],
	];
	return getShaperFromExpansionCoeffs(shaperFreq, dampingRatio, t, a);
}

export const INPUT_SHAPERS = [
	inputShaperCfg('zv', getZvShaper, 21, 'blue'),
	inputShaperCfg('mzv', getMzvShaper, 23, 'rose'),
	inputShaperCfg('zvd', getZvdShaper, 29, 'lime'),
	inputShaperCfg('ei', getEiShaper, 29, 'amber'),
	inputShaperCfg('2hump_ei', get2HumpEiShaper, 39, 'pink'),
	inputShaperCfg('3hump_ei', get3HumpEiShaper, 48, 'violet'),
];
