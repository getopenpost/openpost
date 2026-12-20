import { expect, it } from 'vitest';
import { validateWorkspaceName } from './workspace-name.ts';

it('submits the 100 trimmed Unicode code points it validated', () => {
	const atLimit = '📷'.repeat(100);
	expect(validateWorkspaceName(` \u0085${atLimit} `)).toEqual({ name: atLimit, error: '' });
	expect(validateWorkspaceName(atLimit + '📷').error).toContain('101/100');
});

it('requires a nonblank workspace name', () => {
	expect(validateWorkspaceName(' \u0085 ').error).toBe('Enter a workspace name.');
});
