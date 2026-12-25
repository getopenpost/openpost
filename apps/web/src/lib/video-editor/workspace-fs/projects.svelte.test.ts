import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
	projectJsonPath,
	readJson,
	setWorkspaceRoot,
	writeJsonAtomic
} from '@openpost/editor-shared/workspace';
import { createBlankProject } from '../project/defaults';
import type { Project } from '../project/types';
import { editorSession } from '../editor.svelte';
import { createProject, ProjectNotFoundError, updateProject } from './projects';

const FOLDER = `projects-${crypto.randomUUID()}`;
let root: FileSystemDirectoryHandle;
let project: Project;

beforeEach(async () => {
	const storage = await navigator.storage.getDirectory();
	root = await storage.getDirectoryHandle(FOLDER, { create: true });
	setWorkspaceRoot(root);
	project = await createProject(createBlankProject('Clip'));
});

afterEach(async () => {
	vi.restoreAllMocks();
	setWorkspaceRoot(null);
	await (await navigator.storage.getDirectory()).removeEntry(FOLDER, { recursive: true });
});

const stored = async () => (await readJson<Project>(root, projectJsonPath(project.id)))!;
const save = (name: string) => updateProject(project.id, { name }, { base: project });

it('keeps what another tab saved between two autosaves', async () => {
	await save('First');
	await writeJsonAtomic(root, projectJsonPath(project.id), {
		...(await stored()),
		description: 'From the other tab'
	});
	await save('Second');
	expect(await stored()).toMatchObject({ name: 'Second', description: 'From the other tab' });
	await save('Third');
	expect(await stored()).toMatchObject({ name: 'Third', description: 'From the other tab' });
});

it('does not read the whole project back while only this tab saves it', async () => {
	await save('First');
	const read = vi.spyOn(Blob.prototype, 'text');
	await save('Second');
	const saved = read.mock.contexts.filter(
		(file) => file instanceof File && file.name === 'project.json'
	);
	expect(saved).toHaveLength(0);
	read.mockRestore();
	expect((await stored()).name).toBe('Second');
});

it('does not bring back a project another tab deleted', async () => {
	await save('First');
	await root
		.getDirectoryHandle('projects')
		.then((projects) => projects.removeEntry(project.id, { recursive: true }));
	await expect(save('Second')).rejects.toBeInstanceOf(ProjectNotFoundError);
});

it('reports a project deleted elsewhere once, not on every edit', async () => {
	const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	await editorSession.load(project.id);
	await root
		.getDirectoryHandle('projects')
		.then((projects) => projects.removeEntry(project.id, { recursive: true }));
	try {
		for (let edit = 0; edit < 3; edit++) {
			await expect(editorSession.saveNow()).rejects.toBeInstanceOf(ProjectNotFoundError);
		}
		expect(reported).toHaveBeenCalledOnce();
		expect(editorSession.saveError).not.toBe('');
	} finally {
		editorSession.stopAutosaveTimers();
		editorSession.project = null;
	}
});
