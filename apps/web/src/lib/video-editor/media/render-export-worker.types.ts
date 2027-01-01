import type { Project } from '../project/types';
import type { TextFontFace } from '../typography/text-fonts.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { AudioEncodeJob, EncodedAudioPart } from './export-audio';
import type { RenderExportProgress } from './render-export';
import type { ImageSequenceExportOptions } from './image-sequence-export';
import type { SegmentWorkerEvent, VideoSegment, VideoSegmentSettings } from './render-segments';
import type { HardwareCapabilities, HardwareProbeInput } from './hardware-export-probe';

export type WorkerImageSequenceExportOptions = Omit<
	ImageSequenceExportOptions,
	'signal' | 'onProgress'
>;

export interface WorkerRenderStartBase {
	type: 'start';
	requestId: string;
	project: Project;
	media: MediaMetadata[];
	/** Workers do not see the fonts the page loaded. */
	fonts: TextFontFace[];
	workspaceRoot: FileSystemDirectoryHandle;
	/** Custom definition references the page already timed and accepted. */
	vettedDefinitions?: string[];
	profiling?: boolean;
}

/** Answered with `segment-ready`; the worker then encodes the segments it is asked for. */
export interface WorkerVideoSegmentsStart extends WorkerRenderStartBase {
	mode: 'video-segments';
	settings: VideoSegmentSettings;
}

export interface WorkerImageSequenceRenderStart extends WorkerRenderStartBase {
	mode: 'image-sequence';
	options: WorkerImageSequenceExportOptions;
}

/** Answered with `audio-part` messages, each after the previous one's `batch-ack`. */
export interface WorkerAudioStart extends WorkerRenderStartBase {
	mode: 'audio';
	job: AudioEncodeJob;
}

export interface WorkerEncodeSegment {
	type: 'encode-segment';
	requestId: string;
	segment: VideoSegment;
}

export interface WorkerRenderCancel {
	type: 'cancel';
	requestId: string;
}

export interface WorkerBatchAck {
	type: 'batch-ack';
	requestId: string;
	batchId: number;
}

/** Pre-loads export modules, compiles the planar WASM kernel, and registers page fonts. */
export interface WorkerWarmupRequest {
	type: 'warmup';
	fonts: TextFontFace[];
}

/** Runs the empirical hardware-encoder probe off the page's thread. */
export interface WorkerProbeHardwareRequest {
	type: 'probe-hardware';
	requestId: string;
	input: HardwareProbeInput;
}

export type RenderExportWorkerRequest =
	| WorkerVideoSegmentsStart
	| WorkerImageSequenceRenderStart
	| WorkerAudioStart
	| WorkerEncodeSegment
	| WorkerRenderCancel
	| WorkerBatchAck
	| WorkerWarmupRequest
	| WorkerProbeHardwareRequest;

export interface WorkerSequenceBatchFrame {
	index: number;
	frameNumber: number;
	fileName: string;
	blob: Blob;
}

export type RenderExportWorkerResponse = { requestId: string } & (
	| SegmentWorkerEvent
	| { type: 'progress'; progress: RenderExportProgress }
	| { type: 'sequence-batch'; batchId: number; frames: WorkerSequenceBatchFrame[] }
	| { type: 'audio-part'; batchId: number; part: EncodedAudioPart }
	| { type: 'audio-complete' }
	| { type: 'sequence-complete'; frameCount: number; totalBytes: number }
	| { type: 'hardware-probe-result'; capabilities: HardwareCapabilities }
	| { type: 'cancelled' }
);
