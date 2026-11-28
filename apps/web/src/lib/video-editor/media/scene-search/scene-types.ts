// Ported from FreeCut (MIT).
export interface AdaptiveSceneCutMetrics {
	kind: 'adaptive';
	contentScore: number;
	adaptiveRatio: number;
	hueDelta: number;
	saturationDelta: number;
	lumaDelta: number;
	returnScore?: number;
}

export interface SceneCut {
	/** Authoritative presentation time in the source media, in seconds. */
	time: number;
	/** Raw detector score used to rank nearby candidates. */
	score: number;
	/** Normalized detector confidence in the range 0..1. */
	confidence: number;
	type: 'cut';
	metrics: AdaptiveSceneCutMetrics;
	/** Whether a verification model confirmed the candidate. */
	verified?: boolean;
}
