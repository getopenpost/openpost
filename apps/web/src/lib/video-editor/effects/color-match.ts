/**
 * Linear-working-space colour analysis, camera colour matching, auto exposure
 * and white balance, and white balance eyedropper math.
 *
 * Every correction maps onto ordinary `gpu-color-wheels` Primaries parameters
 * (`temperature`, `tint`, `exposure`, `contrast`, `pivot`, `saturation`) so
 * users can inspect and refine the result on the Color page.
 */

export interface FramePixels {
	data: Uint8ClampedArray | Uint8Array;
	width: number;
	height: number;
}

export interface ColorWheelsAdjustment {
	temperature: number;
	tint: number;
	exposure: number;
	contrast: number;
	pivot: number;
	saturation: number;
}

export interface AutoColorAdjustment {
	temperature?: number;
	tint?: number;
	exposure?: number;
}

export interface WhiteBalanceAdjustment {
	temperature: number;
	tint: number;
}

interface HueSat {
	hue: number;
	sat: number;
}

export interface LinearColorStats {
	validPixels: number;
	unclippedPixels: number;
	neutralPixels: number;
	skinPixels: number;
	hasNeutral: boolean;
	hasSkin: boolean;
	/** Robust median log2(R/G) and log2(B/G) across unclipped midtone pixels. */
	allLogRg: number;
	allLogBg: number;
	neutralLogRg: number;
	neutralLogBg: number;
	skinLogRg: number;
	skinLogBg: number;
	/** Linear Rec.709 log2(Y) percentiles. */
	logLumaMedian: number;
	logLumaP15: number;
	logLumaP85: number;
	logLumaP95: number;
	skinLogLumaMedian: number;
	/** Display sRGB luma percentiles and trimmed standard deviation (0..1). */
	srgbLumaMedian: number;
	srgbLumaP15: number;
	srgbLumaP85: number;
	srgbLumaStd: number;
	/** Robust chroma (75th percentile) in illuminant-invariant log-chroma and sRGB. */
	linearChromaP75: number;
	srgbChromaP75: number;
	/** Stratified unclipped sRGB samples [r, g, b, weight] for exact shader projection. */
	samples: ReadonlyArray<readonly [number, number, number, number]>;
}

export interface ColorMatchOptions {
	/** 0 keeps the source unchanged; 1 applies the full match. Defaults to 1. */
	strength?: number;
}

export interface AutoColorOptions {
	/** Adjust exposure. Defaults to true. */
	exposure?: boolean;
	/** Adjust white balance (temperature and tint). Defaults to true. */
	whiteBalance?: boolean;
	/** 0..1 blend strength. Defaults to 1. */
	strength?: number;
}

const TARGET_SAMPLE_PIXELS_PER_FRAME = 16_384;
const MAX_RESERVOIR_SAMPLES = 512;
const HIGHLIGHT_CLIP_STRICT = 250;
const HIGHLIGHT_CLIP_RELAXED = 254;
const SHADOW_FLOOR_STRICT = 4;
const MIN_LINEAR_LUMA = 0.002;
const MIN_LINEAR_CHANNEL = 1e-4;
const WHITE_BALANCE_LIMIT = 100;
const EXPOSURE_MIN = -3;
const EXPOSURE_MAX = 3;
// Contrast and colourfulness are read from what stands in front of each camera. A red shirt is
// not a camera setting, so these two may only help a little.
const CONTRAST_MIN = 0.77;
const CONTRAST_MAX = 1.3;
const SATURATION_LIMIT = 30;

/** IEC 61966-2-1 sRGB EOTF (sRGB [0, 1] -> linear [0, 1]). */
export function srgbToLinear(value: number): number {
	const c = clamp(value, 0, 1);
	return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** IEC 61966-2-1 sRGB OETF (linear [0, 1] -> sRGB [0, 1]). */
export function linearToSrgb(value: number): number {
	const c = clamp(value, 0, 1);
	return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** Linear Rec.709 luminance. */
export function linearLuma709(r: number, g: number, b: number): number {
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Display BT.601 luma, matching `luminance601` in `gpu-color-wheels`. */
function srgbLuma601(r: number, g: number, b: number): number {
	return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Forward CPU evaluation of `gpu-color-wheels` Primaries balance parameters,
 * matching `colorWheelsFragment` in `effects/gpu/shaders/color.ts` verbatim.
 */
export function applyColorWheelsPrimariesRgb(
	r: number,
	g: number,
	b: number,
	params: Pick<
		ColorWheelsAdjustment,
		'temperature' | 'tint' | 'exposure' | 'contrast' | 'pivot' | 'saturation'
	>
): [number, number, number] {
	const temp = params.temperature / 100;
	const ti = params.tint / 100;
	let cR = r + temp * 0.1 + ti * 0.05;
	let cG = g - ti * 0.1;
	let cB = b - temp * 0.1 + ti * 0.05;

	const expGain = Math.pow(2, params.exposure);
	cR *= expGain;
	cG *= expGain;
	cB *= expGain;

	cR = (cR - params.pivot) * params.contrast + params.pivot;
	cG = (cG - params.pivot) * params.contrast + params.pivot;
	cB = (cB - params.pivot) * params.contrast + params.pivot;

	const sat = 1 + params.saturation / 100;
	const gray = srgbLuma601(cR, cG, cB);
	cR = gray + (cR - gray) * sat;
	cG = gray + (cG - gray) * sat;
	cB = gray + (cB - gray) * sat;

	return [clamp(cR, 0, 1), clamp(cG, 0, 1), clamp(cB, 0, 1)];
}

/**
 * White balance Temperature and Tint deltas in `gpu-color-wheels` units that
 * neutralize a picked sRGB sample `{ r, g, b }`.
 */
export function whiteBalanceFromLinearPick(
	picked: { r: number; g: number; b: number },
	currentTemperature: number,
	currentTint: number
): WhiteBalanceAdjustment {
	// Linear-space neutralization target Y_lin -> neutral sRGB c_n; c_n cancels
	// identically in the temperature (R-B) and tint (G - (R+B)/2) equations of
	// `colorWheelsFragment`, giving exact neutralization at the picked sample.
	const temperatureDelta = (picked.b - picked.r) / 0.2;
	const tintDelta = (picked.g - (picked.r + picked.b) / 2) / 0.15;
	return {
		temperature: clamp(
			round4(currentTemperature + temperatureDelta * 100),
			-WHITE_BALANCE_LIMIT,
			WHITE_BALANCE_LIMIT
		),
		tint: clamp(round4(currentTint + tintDelta * 100), -WHITE_BALANCE_LIMIT, WHITE_BALANCE_LIMIT)
	};
}

/** Hue (0..360) and saturation (0..1) of linear RGB for illuminant-invariant skin checks. */
function linearHueSat(r: number, g: number, b: number): HueSat {
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	if (max <= 1e-6 || d <= 1e-6) return { hue: 0, sat: 0 };
	let h = 0;
	if (max === r) h = ((g - b) / d) % 6;
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	h *= 60;
	if (h < 0) h += 360;
	return { hue: h, sat: d / max };
}

interface RawPixel {
	sr: number;
	sg: number;
	sb: number;
	lr: number;
	lg: number;
	lb: number;
	ly: number;
	logY: number;
	logRg: number;
	logBg: number;
	srgbY: number;
}

/**
 * Analyze one or more frames in a linear working space, ignoring transparent
 * and clipped pixels and separating neutral and skin-tone areas when clear.
 */
export function analyzeFramesLinear(frames: readonly FramePixels[]): LinearColorStats {
	const strictPixels: RawPixel[] = [];
	const relaxedPixels: RawPixel[] = [];
	let validPixels = 0;

	for (const frame of frames) {
		const { data, width, height } = frame;
		const total = width * height;
		if (total <= 0 || data.length < total * 4) continue;
		const stride = Math.max(1, Math.floor(Math.sqrt(total / TARGET_SAMPLE_PIXELS_PER_FRAME)));
		for (let y = 0; y < height; y += stride) {
			const rowOffset = y * width * 4;
			for (let x = 0; x < width; x += stride) {
				const offset = rowOffset + x * 4;
				const a = data[offset + 3] ?? 255;
				if (a < 128) continue;
				validPixels++;
				const r8 = data[offset]!;
				const g8 = data[offset + 1]!;
				const b8 = data[offset + 2]!;

				const strictUnclipped =
					r8 < HIGHLIGHT_CLIP_STRICT &&
					g8 < HIGHLIGHT_CLIP_STRICT &&
					b8 < HIGHLIGHT_CLIP_STRICT &&
					(r8 > SHADOW_FLOOR_STRICT || g8 > SHADOW_FLOOR_STRICT || b8 > SHADOW_FLOOR_STRICT);

				const relaxedUnclipped =
					strictUnclipped ||
					(r8 <= HIGHLIGHT_CLIP_RELAXED &&
						g8 <= HIGHLIGHT_CLIP_RELAXED &&
						b8 <= HIGHLIGHT_CLIP_RELAXED &&
						(r8 > 0 || g8 > 0 || b8 > 0));

				if (!relaxedUnclipped) continue;

				const sr = r8 / 255;
				const sg = g8 / 255;
				const sb = b8 / 255;
				const lr = srgbToLinear(sr);
				const lg = srgbToLinear(sg);
				const lb = srgbToLinear(sb);
				const ly = linearLuma709(lr, lg, lb);
				if (ly < MIN_LINEAR_LUMA && strictUnclipped) continue;

				const entry: RawPixel = {
					sr,
					sg,
					sb,
					lr,
					lg,
					lb,
					ly: Math.max(ly, MIN_LINEAR_CHANNEL),
					logY: Math.log2(Math.max(ly, MIN_LINEAR_CHANNEL)),
					logRg: Math.log2(Math.max(lr, MIN_LINEAR_CHANNEL) / Math.max(lg, MIN_LINEAR_CHANNEL)),
					logBg: Math.log2(Math.max(lb, MIN_LINEAR_CHANNEL) / Math.max(lg, MIN_LINEAR_CHANNEL)),
					srgbY: srgbLuma601(sr, sg, sb)
				};
				if (strictUnclipped) strictPixels.push(entry);
				else relaxedPixels.push(entry);
			}
		}
	}

	const pixels = strictPixels.length >= 16 ? strictPixels : [...strictPixels, ...relaxedPixels];
	if (pixels.length === 0) {
		return emptyStats(validPixels);
	}

	// Pass 1: global robust medians in linear space.
	const allLogY = pixels.map((p) => p.logY).sort(asc);
	const allSrgbY = pixels.map((p) => p.srgbY).sort(asc);
	const allLogRgSorted = pixels.map((p) => p.logRg).sort(asc);
	const allLogBgSorted = pixels.map((p) => p.logBg).sort(asc);

	const allLogRg = trimmedMean(allLogRgSorted, 0.15);
	const allLogBg = trimmedMean(allLogBgSorted, 0.15);

	// Pass 1.5: re-center the illuminant estimate on low-chroma midtones so a
	// scene with colourful patches never shifts pure neutral grays out of the neutral band.
	const lowChromaRg: number[] = [];
	const lowChromaBg: number[] = [];
	const initGainR = Math.pow(2, -allLogRg);
	const initGainB = Math.pow(2, -allLogBg);
	for (const p of pixels) {
		if (p.ly < 0.025 || p.ly > 0.85) continue;
		const nr = p.lr * initGainR;
		const ng = p.lg;
		const nb = p.lb * initGainB;
		const maxN = Math.max(nr, ng, nb);
		const minN = Math.min(nr, ng, nb);
		const normChroma = maxN > 1e-6 ? (maxN - minN) / maxN : 0;
		const rawMax = Math.max(p.lr, p.lg, p.lb);
		const rawMin = Math.min(p.lr, p.lg, p.lb);
		const rawChroma = rawMax > 1e-6 ? (rawMax - rawMin) / rawMax : 0;
		if (normChroma < 0.28 || rawChroma < 0.15) {
			lowChromaRg.push(p.logRg);
			lowChromaBg.push(p.logBg);
		}
	}
	const centerLogRg =
		lowChromaRg.length >= Math.max(8, Math.round(pixels.length * 0.03))
			? percentile(lowChromaRg.sort(asc), 0.5)
			: allLogRg;
	const centerLogBg =
		lowChromaBg.length >= Math.max(8, Math.round(pixels.length * 0.03))
			? percentile(lowChromaBg.sort(asc), 0.5)
			: allLogBg;
	const globalGainR = Math.pow(2, -centerLogRg);
	const globalGainB = Math.pow(2, -centerLogBg);

	// Pass 2: illuminant-invariant neutral & skin classification, plus chroma stats.
	const neutralRg: number[] = [];
	const neutralBg: number[] = [];
	const skinRg: number[] = [];
	const skinBg: number[] = [];
	const skinLogY: number[] = [];
	const linearChromas: number[] = [];
	const srgbChromas: number[] = [];

	const taggedWeights = new Float32Array(pixels.length);

	for (let i = 0; i < pixels.length; i++) {
		const p = pixels[i]!;
		// Illuminant-normalized linear RGB so a strong WB cast never hides neutral gray cards or skin.
		const nr = p.lr * globalGainR;
		const ng = p.lg;
		const nb = p.lb * globalGainB;
		const maxN = Math.max(nr, ng, nb);
		const minN = Math.min(nr, ng, nb);
		const chromaRatio = maxN > 1e-6 ? (maxN - minN) / maxN : 0;

		const dRg = p.logRg - allLogRg;
		const dBg = p.logBg - allLogBg;
		linearChromas.push(Math.hypot(dRg, dBg));
		srgbChromas.push(Math.hypot(p.sr - p.srgbY, p.sg - p.srgbY, p.sb - p.srgbY));

		let weight = 1;
		// Clear neutral surfaces: low relative chroma and mid-range linear luminance.
		if (chromaRatio < 0.18 && p.ly >= 0.025 && p.ly <= 0.85) {
			neutralRg.push(p.logRg);
			neutralBg.push(p.logBg);
			weight = 3;
		} else if (p.ly >= 0.035 && p.ly <= 0.72) {
			// Skin locus in illuminant-normalized linear RGB (warm orange-peach, moderate saturation).
			const { hue, sat } = linearHueSat(nr, ng, nb);
			if (hue >= 6 && hue <= 44 && sat >= 0.18 && sat <= 0.72) {
				skinRg.push(p.logRg);
				skinBg.push(p.logBg);
				skinLogY.push(p.logY);
				weight = 2;
			}
		}
		taggedWeights[i] = weight;
	}

	const count = pixels.length;
	const hasNeutral = neutralRg.length >= Math.max(8, Math.round(count * 0.03));
	const hasSkin =
		skinRg.length >= Math.max(8, Math.round(count * 0.02)) && skinRg.length <= count * 0.6;

	neutralRg.sort(asc);
	neutralBg.sort(asc);
	skinRg.sort(asc);
	skinBg.sort(asc);
	skinLogY.sort(asc);
	linearChromas.sort(asc);
	srgbChromas.sort(asc);

	// Stratified sample reservoir for projecting linear corrections onto gpu-color-wheels.
	const sampleStep = Math.max(1, Math.floor(count / MAX_RESERVOIR_SAMPLES));
	const samples: Array<readonly [number, number, number, number]> = [];
	for (let i = 0; i < count && samples.length < MAX_RESERVOIR_SAMPLES; i += sampleStep) {
		const p = pixels[i]!;
		samples.push([p.sr, p.sg, p.sb, taggedWeights[i]!]);
	}

	return {
		validPixels,
		unclippedPixels: count,
		neutralPixels: neutralRg.length,
		skinPixels: skinRg.length,
		hasNeutral,
		hasSkin,
		allLogRg,
		allLogBg,
		neutralLogRg: hasNeutral ? percentile(neutralRg, 0.5) : allLogRg,
		neutralLogBg: hasNeutral ? percentile(neutralBg, 0.5) : allLogBg,
		skinLogRg: hasSkin ? percentile(skinRg, 0.5) : allLogRg,
		skinLogBg: hasSkin ? percentile(skinBg, 0.5) : allLogBg,
		logLumaMedian: percentile(allLogY, 0.5),
		logLumaP15: percentile(allLogY, 0.15),
		logLumaP85: percentile(allLogY, 0.85),
		logLumaP95: percentile(allLogY, 0.95),
		skinLogLumaMedian: hasSkin ? percentile(skinLogY, 0.5) : percentile(allLogY, 0.5),
		srgbLumaMedian: percentile(allSrgbY, 0.5),
		srgbLumaP15: percentile(allSrgbY, 0.15),
		srgbLumaP85: percentile(allSrgbY, 0.85),
		srgbLumaStd: trimmedStdDev(allSrgbY, 0.05),
		linearChromaP75: percentile(linearChromas, 0.75),
		srgbChromaP75: percentile(srgbChromas, 0.75),
		samples
	};
}

/**
 * Project linear-space white-balance gains (normalized to Rec.709 luma = 1)
 * onto `gpu-color-wheels` Temperature and Tint using the clip's unclipped
 * samples (weighted toward neutral and skin areas).
 */
function projectLinearWhiteBalance(
	deltaLogRg: number,
	deltaLogBg: number,
	samples: ReadonlyArray<readonly [number, number, number, number]>
): WhiteBalanceAdjustment {
	if (Math.abs(deltaLogRg) < 1e-4 && Math.abs(deltaLogBg) < 1e-4) {
		return { temperature: 0, tint: 0 };
	}
	const rawR = Math.pow(2, clamp(deltaLogRg, -2, 2));
	const rawG = 1;
	const rawB = Math.pow(2, clamp(deltaLogBg, -2, 2));

	let sumTemp = 0;
	let sumTint = 0;
	let sumW = 0;

	for (const [sr, sg, sb, weight] of samples) {
		const lr = srgbToLinear(sr);
		const lg = srgbToLinear(sg);
		const lb = srgbToLinear(sb);
		const yBefore = linearLuma709(lr, lg, lb);
		if (yBefore < 0.015) continue;
		const wr = lr * rawR;
		const wg = lg * rawG;
		const wb = lb * rawB;
		const yAfter = linearLuma709(wr, wg, wb);
		const norm = yAfter > 1e-6 ? yBefore / yAfter : 1;

		const tr = linearToSrgb(wr * norm);
		const tg = linearToSrgb(wg * norm);
		const tb = linearToSrgb(wb * norm);

		const dR = tr - sr;
		const dG = tg - sg;
		const dB = tb - sb;
		const tempSample = ((dR - dB) / 0.2) * 100;
		const tintSample = -((dG - 0.5 * (dR + dB)) / 0.15) * 100;
		sumTemp += tempSample * weight;
		sumTint += tintSample * weight;
		sumW += weight;
	}

	if (sumW <= 0) return { temperature: 0, tint: 0 };
	return {
		temperature: clamp(round2(sumTemp / sumW), -WHITE_BALANCE_LIMIT, WHITE_BALANCE_LIMIT),
		tint: clamp(round2(sumTint / sumW), -WHITE_BALANCE_LIMIT, WHITE_BALANCE_LIMIT)
	};
}

/**
 * Project a linear-space exposure delta (in stops) onto `gpu-color-wheels`
 * `exposure`, evaluated after the chosen white balance.
 */
function projectLinearExposure(
	deltaEv: number,
	temperature: number,
	tint: number,
	samples: ReadonlyArray<readonly [number, number, number, number]>
): number {
	if (Math.abs(deltaEv) < 1e-4) return 0;
	const linFactor = Math.pow(2, clamp(deltaEv, -4, 4));
	const estimates: number[] = [];

	for (const [sr, sg, sb] of samples) {
		const lr = srgbToLinear(sr);
		const lg = srgbToLinear(sg);
		const lb = srgbToLinear(sb);
		const yLin = linearLuma709(lr, lg, lb);
		if (yLin < 0.01 || yLin * linFactor > 0.92) continue;

		const [wbR, wbG, wbB] = applyColorWheelsPrimariesRgb(sr, sg, sb, {
			temperature,
			tint,
			exposure: 0,
			contrast: 1,
			pivot: 0.5,
			saturation: 0
		});
		const wbY = srgbLuma601(wbR, wbG, wbB);
		if (wbY < 0.03) continue;
		const targetSrgbY = linearToSrgb(yLin * linFactor);
		estimates.push(Math.log2(Math.max(targetSrgbY, 0.01) / wbY));
	}

	if (estimates.length === 0) {
		// Standard sRGB gamma (~2.2) fallback when all pixels are near clip.
		return clamp(round3(deltaEv / 2.2), EXPOSURE_MIN, EXPOSURE_MAX);
	}
	estimates.sort(asc);
	return clamp(round3(percentile(estimates, 0.5)), EXPOSURE_MIN, EXPOSURE_MAX);
}

/**
 * Compute ordinary `gpu-color-wheels` Primaries parameters that make `source`
 * match `reference`, working in linear space and preferring neutral and skin
 * regions when clear.
 */
export function computeColorMatch(
	source: LinearColorStats,
	reference: LinearColorStats,
	options: ColorMatchOptions = {}
): ColorWheelsAdjustment {
	const strength = clamp(options.strength ?? 1, 0, 1);
	if (strength <= 0 || source.unclippedPixels === 0 || reference.unclippedPixels === 0) {
		return { temperature: 0, tint: 0, exposure: 0, contrast: 1, pivot: 0.5, saturation: 0 };
	}

	// 1. White balance in linear log-chromaticity, preferring clear neutral & skin areas.
	let deltaLogRg: number;
	let deltaLogBg: number;
	if (source.hasNeutral && reference.hasNeutral) {
		if (source.hasSkin && reference.hasSkin) {
			deltaLogRg =
				0.55 * (reference.neutralLogRg - source.neutralLogRg) +
				0.25 * (reference.skinLogRg - source.skinLogRg) +
				0.2 * (reference.allLogRg - source.allLogRg);
			deltaLogBg =
				0.55 * (reference.neutralLogBg - source.neutralLogBg) +
				0.25 * (reference.skinLogBg - source.skinLogBg) +
				0.2 * (reference.allLogBg - source.allLogBg);
		} else {
			deltaLogRg =
				0.7 * (reference.neutralLogRg - source.neutralLogRg) +
				0.3 * (reference.allLogRg - source.allLogRg);
			deltaLogBg =
				0.7 * (reference.neutralLogBg - source.neutralLogBg) +
				0.3 * (reference.allLogBg - source.allLogBg);
		}
	} else if (source.hasSkin && reference.hasSkin) {
		deltaLogRg =
			0.55 * (reference.skinLogRg - source.skinLogRg) +
			0.45 * (reference.allLogRg - source.allLogRg);
		deltaLogBg =
			0.55 * (reference.skinLogBg - source.skinLogBg) +
			0.45 * (reference.allLogBg - source.allLogBg);
	} else {
		deltaLogRg = reference.allLogRg - source.allLogRg;
		deltaLogBg = reference.allLogBg - source.allLogBg;
	}

	const wb = projectLinearWhiteBalance(deltaLogRg, deltaLogBg, source.samples);

	// 2. Exposure in linear stops, preferring clear skin midtones alongside overall median.
	const deltaEv =
		source.hasSkin && reference.hasSkin
			? 0.5 * (reference.skinLogLumaMedian - source.skinLogLumaMedian) +
				0.5 * (reference.logLumaMedian - source.logLumaMedian)
			: reference.logLumaMedian - source.logLumaMedian;

	const rawExposure = projectLinearExposure(deltaEv, wb.temperature, wb.tint, source.samples);

	// 3. Contrast & pivot evaluated via trimmed luma spread on WB + exposure samples.
	const afterExpLumas: number[] = [];
	for (const [sr, sg, sb] of source.samples) {
		const [r, g, b] = applyColorWheelsPrimariesRgb(sr, sg, sb, {
			temperature: wb.temperature,
			tint: wb.tint,
			exposure: rawExposure,
			contrast: 1,
			pivot: 0.5,
			saturation: 0
		});
		afterExpLumas.push(srgbLuma601(r, g, b));
	}
	afterExpLumas.sort(asc);
	const stdAfterExp = trimmedStdDev(afterExpLumas, 0.05);
	const refStd = reference.srgbLumaStd;

	let rawContrast = 1;
	let rawPivot = 0.5;
	if (stdAfterExp >= 0.03 && refStd >= 0.03) {
		const candidate = clamp(refStd / stdAfterExp, CONTRAST_MIN, CONTRAST_MAX);
		if (Math.abs(candidate - 1) >= 0.035) {
			rawContrast = candidate;
			const afterExpMed = percentile(afterExpLumas, 0.5);
			rawPivot = clamp(round2(0.5 * afterExpMed + 0.5 * reference.srgbLumaMedian), 0.2, 0.8);
		}
	}

	// 4. Saturation evaluated on post-contrast sRGB chroma (contrast already scales chroma).
	const afterContrastChromas: number[] = [];
	for (const [sr, sg, sb] of source.samples) {
		const [r, g, b] = applyColorWheelsPrimariesRgb(sr, sg, sb, {
			temperature: wb.temperature,
			tint: wb.tint,
			exposure: rawExposure,
			contrast: rawContrast,
			pivot: rawPivot,
			saturation: 0
		});
		const y = srgbLuma601(r, g, b);
		afterContrastChromas.push(Math.hypot(r - y, g - y, b - y));
	}
	afterContrastChromas.sort(asc);
	const chromaAfterContrast = percentile(afterContrastChromas, 0.75);

	let rawSaturation = 0;
	if (
		source.linearChromaP75 >= 0.06 &&
		reference.linearChromaP75 >= 0.06 &&
		chromaAfterContrast >= 0.03
	) {
		const srgbRatio = clamp(reference.srgbChromaP75 / chromaAfterContrast, 0.25, 2.0);
		const candidate = (srgbRatio - 1) * 100;
		if (Math.abs(candidate) >= 3) {
			rawSaturation = clamp(candidate, -SATURATION_LIMIT, SATURATION_LIMIT);
		}
	}

	const finalContrast = round3(1 + strength * (rawContrast - 1));
	return {
		temperature: round2(wb.temperature * strength),
		tint: round2(wb.tint * strength),
		exposure: round3(rawExposure * strength),
		contrast: finalContrast,
		pivot: Math.abs(finalContrast - 1) < 0.01 ? 0.5 : round2(0.5 + strength * (rawPivot - 0.5)),
		saturation: round2(rawSaturation * strength)
	};
}

/**
 * Compute automatic exposure and white balance in linear working space from
 * one or more frames, ignoring clipped pixels and preferring neutral areas for
 * white balance and skin/midtones for exposure.
 */
export function computeAutoColor(
	stats: LinearColorStats,
	options: AutoColorOptions = {}
): AutoColorAdjustment {
	const doExposure = options.exposure ?? true;
	const doWhiteBalance = options.whiteBalance ?? true;
	const strength = clamp(options.strength ?? 1, 0, 1);
	if (strength <= 0 || stats.unclippedPixels === 0) return {};

	let temperature = 0;
	let tint = 0;
	if (doWhiteBalance) {
		// Neutralize clear neutral regions; damp global gray-world when no neutral area is clear
		// so strongly colored scenes (foliage, sunsets, warm skin) are not over-greyed.
		const estLogRg = stats.hasNeutral
			? 0.75 * stats.neutralLogRg + 0.25 * stats.allLogRg
			: stats.allLogRg * 0.65;
		const estLogBg = stats.hasNeutral
			? 0.75 * stats.neutralLogBg + 0.25 * stats.allLogBg
			: stats.allLogBg * 0.65;

		const wb = projectLinearWhiteBalance(
			clamp(-estLogRg, -1.5, 1.5),
			clamp(-estLogBg, -1.5, 1.5),
			stats.samples
		);
		temperature = round2(wb.temperature * strength);
		tint = round2(wb.tint * strength);
	}

	const result: AutoColorAdjustment = {};
	if (doWhiteBalance) {
		result.temperature = temperature;
		result.tint = tint;
	}

	if (doExposure) {
		// Target 22% linear luminance for clear skin tones, or 18% middle gray otherwise.
		const targetLogY = stats.hasSkin ? Math.log2(0.22) : Math.log2(0.18);
		const currentLogY = stats.hasSkin ? stats.skinLogLumaMedian : stats.logLumaMedian;
		let deltaEv = targetLogY - currentLogY;
		// Highlight guard: avoid pushing the 95th percentile above 0.88 linear.
		const maxSafeDelta = Math.log2(0.88) - stats.logLumaP95;
		if (deltaEv > maxSafeDelta) deltaEv = Math.max(0, maxSafeDelta);
		deltaEv = clamp(deltaEv, -2.5, 2.5);
		const rawExposure = projectLinearExposure(deltaEv, temperature, tint, stats.samples);
		result.exposure = round3(rawExposure * strength);
	}

	return result;
}

/** Convenience helper for computing a match directly from sampled frames. */
export function matchFramesLinear(
	sourceFrames: readonly FramePixels[],
	referenceFrames: readonly FramePixels[],
	options?: ColorMatchOptions
): ColorWheelsAdjustment {
	return computeColorMatch(
		analyzeFramesLinear(sourceFrames),
		analyzeFramesLinear(referenceFrames),
		options
	);
}

/** Convenience helper for computing auto exposure and white balance from sampled frames. */
export function autoColorFromFrames(
	frames: readonly FramePixels[],
	options?: AutoColorOptions
): AutoColorAdjustment {
	return computeAutoColor(analyzeFramesLinear(frames), options);
}

function emptyStats(validPixels: number): LinearColorStats {
	return {
		validPixels,
		unclippedPixels: 0,
		neutralPixels: 0,
		skinPixels: 0,
		hasNeutral: false,
		hasSkin: false,
		allLogRg: 0,
		allLogBg: 0,
		neutralLogRg: 0,
		neutralLogBg: 0,
		skinLogRg: 0,
		skinLogBg: 0,
		logLumaMedian: Math.log2(0.18),
		logLumaP15: Math.log2(0.05),
		logLumaP85: Math.log2(0.45),
		logLumaP95: Math.log2(0.7),
		skinLogLumaMedian: Math.log2(0.22),
		srgbLumaMedian: 0.46,
		srgbLumaP15: 0.25,
		srgbLumaP85: 0.7,
		srgbLumaStd: 0.18,
		linearChromaP75: 0,
		srgbChromaP75: 0,
		samples: []
	};
}

function asc(a: number, b: number): number {
	return a - b;
}

function percentile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return 0;
	const index = clamp(Math.round(p * (sorted.length - 1)), 0, sorted.length - 1);
	return sorted[index] ?? 0;
}

function trimmedMean(sorted: readonly number[], trimFraction: number): number {
	if (sorted.length === 0) return 0;
	const trim = Math.floor(sorted.length * trimFraction);
	const start = Math.min(trim, sorted.length - 1);
	const end = Math.max(start + 1, sorted.length - trim);
	let sum = 0;
	for (let i = start; i < end; i++) sum += sorted[i]!;
	return sum / (end - start);
}

function trimmedStdDev(sorted: readonly number[], trimFraction: number): number {
	if (sorted.length < 2) return 0;
	const trim = Math.floor(sorted.length * trimFraction);
	const start = Math.min(trim, sorted.length - 1);
	const end = Math.max(start + 1, sorted.length - trim);
	const n = end - start;
	if (n < 2) return 0;
	let mean = 0;
	for (let i = start; i < end; i++) mean += sorted[i]!;
	mean /= n;
	let variance = 0;
	for (let i = start; i < end; i++) {
		const d = sorted[i]! - mean;
		variance += d * d;
	}
	return Math.sqrt(variance / n);
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
	return Math.round(value * 100) / 100;
}

function round3(value: number): number {
	return Math.round(value * 1000) / 1000;
}

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}
