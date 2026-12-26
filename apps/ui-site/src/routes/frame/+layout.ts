import { installSampleApi } from '#lib/samples/api.ts';
import { samples } from '#lib/samples/index.ts';

let installed = false;

// Before the app's first module runs, so none of its requests reach the network.
export const load = () => {
	if (installed) return;
	installed = true;
	installSampleApi(samples);
};
