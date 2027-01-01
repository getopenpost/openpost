/// <reference types="vite-plugin-pwa/client" />
// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
import './lib/browser-capabilities';
import '@webgpu/types';

declare global {
	interface Window {
		openPostStartup: {
			disconnect(): void;
			show(title: string, retry: string): void;
		};
		openPostConnection?: { state?: string; token?: string };
		openPostReviewLink?: string;
		openPostStart?: { composing: boolean; files: File[] };
		openPostStartReads?: Record<string, Promise<Response>>;
	}

	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			workflowApprovalLink?: string;
			/** Refers to in-memory owner navigation. Drafts never enter browser history. */
			ownerJump?: string;
			/** The second factor still to give after a mailed code (verify-email to login). */
			secondFactor?: { token: string; methods: string[] };
			/** Open dialogs, panels and sheets under this entry (lib/back-to-close.svelte.ts). */
			layers?: number;
		}
		// interface Platform {}
	}
}

export {};
