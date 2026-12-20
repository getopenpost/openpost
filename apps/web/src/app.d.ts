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
	}

	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			workflowApprovalLink?: string;
		}
		// interface Platform {}
	}
}

export {};
