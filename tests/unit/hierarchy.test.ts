import { expect, test } from 'bun:test';
import { columns, contextOf, group, rowsOf } from '#lib/modules/issue/model/grouping.ts';
import { shownProps } from '#lib/modules/views/model/display.model.ts';
import type { Issue, Ref } from '#lib/shared/jira/api.ts';

const ref = (key: string): Ref => ({ key, summary: key, type: 'Task', status: { id: '1', name: 'Open', cat: 'new' } });
const issue = (key: string, extra: Partial<Issue> = {}): Issue => ({
	...ref(key), priority: null, assignee: null, reporter: null, labels: [], created: '', updated: '',
	project: { key: key.split('-')[0], name: 'Demo' }, ...extra
});
const layout = { hierarchy: true, outside: true };
const context = (matches: Issue[], others: Issue[]) => contextOf(Object.fromEntries([...matches, ...others].map((i) => [i.key, i])), matches);
const labels = (g: Parameters<typeof rowsOf>[0]) => rowsOf(g).map((i) => 'context' in i ? `(${i.context.key})` : i.key);

test('only explicit display selections override the built-in person and status defaults', () => {
	expect(shownProps({}, 'mine')).not.toContain('assignee');
	expect(shownProps({}, 'mine')).toContain('status');
	expect(shownProps({}, 'reported')).not.toContain('reporter');
	for (const id of ['recent', 'reported', 'f-7', 'p-DEMO']) expect(shownProps({}, id)).toContain('assignee');
	for (const id of ['mine', 'reported']) expect(shownProps({ show: ['assignee', 'reporter'], mrs: false }, id)).toEqual(['assignee', 'reporter']);
});

test('outside relatives use loaded parent and subtask references without adding siblings or stale children', () => {
	const matches = [issue('DEMO-1', { parent: ref('OTHER-1'), subtasks: [ref('DEMO-3'), ref('DEMO-4')] })];
	const relatives = context(matches, [
		issue('OTHER-1', { parent: ref('OTHER-2') }), issue('DEMO-2', { parent: ref('OTHER-1') }),
		issue('DEMO-4', { parent: null }), issue('OTHER-3', { parent: ref('DEMO-1'), assignee: { id: 'other', name: 'Other' } })
	]);
	const [g] = group(matches, 'none', 'jira', [], layout, new Set(), relatives);
	expect(labels(g)).toEqual(['(OTHER-2)', '(OTHER-1)', 'DEMO-1', '(DEMO-3)', '(OTHER-3)']);
	expect(rowsOf(g).map((i) => g.depth?.get(i.key))).toEqual([0, 1, 2, 3, 3]);
	expect(g.issues).toEqual(matches);
	expect([...g.parents!]).toEqual(['DEMO-1']);
	for (const off of [{ hierarchy: true }, { outside: true }]) {
		expect(labels(group(matches, 'none', 'jira', [], off, undefined, relatives)[0])).toEqual(['DEMO-1']);
	}
});

test('outside branches fold with their matched parent, without contributing to navigation or board counts', () => {
	const root = issue('A-1');
	const leaf = issue('A-3', { parent: ref('B-2') });
	const matches = [leaf, root];
	const relatives = context(matches, [issue('B-2', { parent: ref('A-1') })]);
	const [column] = columns(matches, [], undefined, layout, relatives);
	expect(labels(column)).toEqual(['A-1', '(B-2)', 'A-3']);
	expect(column.issues).toEqual([root, leaf]);
	const [closed] = group(matches, 'none', 'jira', [], layout, new Set(['A-1']), relatives);
	expect(labels(closed)).toEqual(['A-1']);
	expect(closed.issues).toEqual([root]);
});

test('shared outside parents stay local to each subgroup, with unique render keys and match-only headings', () => {
	const matches = [issue('A-1', { parent: ref('B-1'), team: 'Red' }), issue('A-2', { parent: ref('B-1'), team: 'Blue' })];
	const [g] = group(matches, 'status', 'jira', [], { ...layout, subgroup: 'team' }, undefined, context(matches, []));
	expect(labels(g)).toEqual(['(B-1)', 'A-1', '(B-1)', 'A-2']);
	expect(new Set(rowsOf(g).map((i) => i.key)).size).toBe(4);
	expect([...g.heads!.values()]).toEqual([
		{ label: 'Red', count: 1, icon: { kind: 'team', name: 'Red' } },
		{ label: 'Blue', count: 1, icon: { kind: 'team', name: 'Blue' } }
	]);
	expect(g.issues).toEqual(matches);
});
