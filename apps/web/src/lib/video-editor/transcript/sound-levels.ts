/*
 * How loud a recording is, moment by moment. Word times drift by a tenth of a second or more and
 * often run on into the silence after a word, so where a pause starts and where a cut may fall
 * are read from here. Pure.
 */
import type { SourceRange } from '../timeline/source-range';

export interface SoundLevels {
	/** Seconds one level covers. */
	step: number;
	/** Decibels per step. */
	db: Float32Array;
	/** Below this nobody is speaking. */
	quietDb: number;
	/** How loud plain speech gets. */
	loudDb: number;
}

/** Below this a microphone is off or gated, which says nothing about how quiet the room is. */
const MUTED_DB = -78;
/** Speech fades out within this distance of its loud parts, so quiet is further down. */
const SPEECH_RANGE_DB = 20;
/** In a noisy room quiet can be this close to speech. */
const NOISY_RANGE_DB = 18;

function smoothed(levels: Float32Array): Float32Array {
	const power = levels.map((level) => level * level);
	return levels.map((_, index) => {
		let sum = 0;
		let count = 0;
		for (let at = Math.max(0, index - 1); at <= Math.min(levels.length - 1, index + 1); at += 1) {
			sum += power[at]!;
			count += 1;
		}
		return Math.max(-100, 10 * Math.log10(sum / count || 1e-10));
	});
}

/** @param levels linear loudness (RMS), one value per `step` seconds */
export function soundLevels(levels: Float32Array, step: number): SoundLevels {
	const db = smoothed(levels);
	const heard = db.filter((level) => level > MUTED_DB).sort();
	const at = (share: number) => heard[Math.floor(share * (heard.length - 1))] ?? MUTED_DB;
	const loudDb = at(0.95);
	const quietDb = Math.max(
		Math.min(at(0.2) + 14, loudDb - SPEECH_RANGE_DB),
		Math.min(at(0.05) + 6, loudDb - NOISY_RANGE_DB)
	);
	return { step, db, quietDb, loudDb };
}

const FRAME_SECONDS = 1 / 30;
/** A gap shorter than this between two sounds is part of speaking. */
const MIN_QUIET_SECONDS = 0.05;

/** Stretches in which nobody speaks. */
export function quietRanges(levels: SoundLevels, minSeconds = MIN_QUIET_SECONDS): SourceRange[] {
	const { db, step, quietDb } = levels;
	const ranges: SourceRange[] = [];
	let start = -1;
	for (let index = 0; index <= db.length; index += 1) {
		if (index < db.length && db[index]! <= quietDb) {
			if (start < 0) start = index;
			continue;
		}
		if (start >= 0 && (index - start) * step >= minSeconds)
			ranges.push({ start: start * step, end: index * step });
		start = -1;
	}
	return ranges;
}

/** Whether nobody speaks at a moment, give or take the frame a cut is rounded to. */
export function isQuietAt({ db, step, quietDb }: SoundLevels, seconds: number): boolean {
	const at = Math.round(seconds / step);
	const around = Math.round(FRAME_SECONDS / 2 / step);
	for (let index = at - around; index <= at + around; index += 1)
		if ((db[index] ?? -100) <= quietDb) return true;
	return false;
}

/** The loudest moment of a stretch. */
export function peakDb({ db, step }: SoundLevels, range: SourceRange): number {
	let peak = -100;
	const end = Math.min(db.length, Math.ceil(range.end / step));
	for (let at = Math.max(0, Math.floor(range.start / step)); at < end; at += 1)
		if (db[at]! > peak) peak = db[at]!;
	return peak;
}

/** How much of a stretch is louder than quiet, from 0 to 1. */
export function loudShare({ db, step, quietDb }: SoundLevels, range: SourceRange): number {
	const from = Math.max(0, Math.floor(range.start / step));
	const part = db.subarray(from, Math.ceil(range.end / step));
	return part.reduce((sum, level) => sum + (level > quietDb ? 1 : 0), 0) / (part.length || 1);
}
