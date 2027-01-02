import { accountSamples } from './accounts.ts';
import { analyticsSamples } from './analytics.ts';
import type { Samples } from './api.ts';
import { composerSamples } from './composer.ts';
import { copySamples } from './copies.ts';
import { publicationSamples } from './publications.ts';
import { ideaSamples } from './ideas.ts';
import { inboxSamples } from './inbox.ts';
import { mediaSamples } from './media.ts';
import { settingsSamples } from './settings.ts';
import { todaySamples } from './today.ts';
import { workflowSamples } from './workflows.ts';
import { workspaceSamples } from './workspace.ts';

export const samples: Samples[] = [
	workspaceSamples,
	accountSamples,
	publicationSamples,
	composerSamples,
	analyticsSamples,
	ideaSamples,
	inboxSamples,
	mediaSamples,
	settingsSamples,
	todaySamples,
	workflowSamples,
	copySamples
];
