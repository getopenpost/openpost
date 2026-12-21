import path from 'node:path';
import { includeIgnoreFile } from '@eslint/compat';
import svelte from 'eslint-plugin-svelte';
import { defineConfig } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

// Matches apps/web/vite.config.ts without loading Vite during linting.
const svelteConfig = { extensions: ['.svelte'], compilerOptions: { runes: true } };

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

// JS/TS and anti-slop rules run natively via `lint:bun` (.oxlintrc.json),
// including `<script>` blocks inside `.svelte` files. This config scopes
// `lint:svelte` to Svelte template/runes rules and app-chrome import guards.
export default defineConfig(
	includeIgnoreFile(gitignorePath),
	svelte.configs.recommended,
	svelte.configs.prettier,
	{
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: {
			// Allow svelte/no-navigation-without-resolve (goto/ href without resolve() is fine in SvelteKit)
			'svelte/no-navigation-without-resolve': 'off',
			// Allow each blocks without keys for simple lists
			'svelte/require-each-key': 'off',
			// Allow mutable Map instances (SvelteMap not always appropriate)
			'svelte/prefer-svelte-reactivity': 'off',
			// Allow unused svelte-ignore comments (newer plugin warns about them)
			'svelte/no-unused-svelte-ignore': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				extraFileExtensions: ['.svelte'],
				parser: ts.parser,
				svelteConfig
			}
		}
	},
	{
		files: [
			'src/lib/components/account-preferences-menu.svelte',
			'src/lib/components/mobile-bottom-nav.svelte',
			'src/lib/components/notification-bell.svelte',
			'src/lib/components/sidebar-left.svelte',
			'src/lib/components/workspace-menu-items.svelte'
		],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: [
								'@lucide/svelte',
								'@lucide/svelte/*',
								'remixicon-svelte',
								'remixicon-svelte/*'
							],
							message:
								'Global app chrome must use semantic icons from @openpost/ui/themes/icons/index.'
						}
					]
				}
			]
		}
	}
);
