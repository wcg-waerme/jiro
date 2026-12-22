import { Glob } from 'bun';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Physical lines, including markup and comments. Only hand-maintained application sources.
const limit = 500;

test('application sources stay within the file size limit', () => {
	const oversized: string[] = [];
	for (const file of new Glob('**/*.{css,ts,svelte,js}').scanSync({ cwd: 'src', onlyFiles: true })) {
		const text = readFileSync('src/' + file, 'utf8');
		const lines = text.split('\n').length - Number(text.endsWith('\n'));
		if (lines > limit) oversized.push(`src/${file} has ${lines} lines (limit ${limit}). Extract a cohesive responsibility.`);
	}
	expect(oversized.sort()).toEqual([]);
});
