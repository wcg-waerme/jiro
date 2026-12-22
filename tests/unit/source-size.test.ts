import { Glob } from 'bun';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Physical lines, including markup and comments. Only hand-maintained application sources.
// Ratchet these down as responsibilities leave their original owners.
const legacy: Record<string, number> = {
	'lib/modules/issue/model/edit.model.ts': 726,
	'lib/modules/issue/pages/issues.svelte': 1268,
	'lib/modules/views/components/sidebar/sidebar.svelte': 555,
	'lib/shared/jira/api.ts': 508
};

test('source files stay focused and large legacy modules do not grow', () => {
	const oversized: string[] = [];
	for (const file of new Glob('**/*.{css,ts,svelte,js}').scanSync({ cwd: 'src', onlyFiles: true })) {
		const text = readFileSync('src/' + file, 'utf8');
		const lines = text.split('\n').length - Number(text.endsWith('\n'));
		const limit = legacy[file] ?? 500;
		if (lines > limit) oversized.push(`src/${file} has ${lines} lines (limit ${limit}). Extract a cohesive responsibility.`);
	}
	expect(oversized.sort()).toEqual([]);
});
