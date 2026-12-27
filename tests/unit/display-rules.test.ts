import { expect, test } from 'bun:test';
import { canRank, columns, group } from '#lib/modules/issue/model/grouping.ts';
import { displays, setDisplay } from '#lib/modules/views/model/display.model.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import type { Issue, Ref, Status } from '#lib/shared/jira/api.ts';

const open: Status = { id: '1', name: 'Open', cat: 'new' };
const done: Status = { id: '2', name: 'Done', cat: 'done' };
const parent = (key: string) => ({ key, summary: 'Parent', type: 'Feature', status: open }) satisfies Ref;
const issue = (key: string, extra: Partial<Issue> = {}): Issue => ({
	key, status: open, summary: key, type: 'Task', project: { name: 'Demo', key: 'A' }, assignee: null, reporter: null,
	priority: null, created: '2026-01-01T10:00:00Z', updated: '2026-01-02T10:00:00Z', labels: [], ...extra
});
const keys = (items: Issue[]) => items.map((i) => i.key);

test('direction leaves missing fields last and ties in Jira order, in lists and boards', () => {
	const issues = [
		issue('A-1', { due: '2026-01-09' }),
		issue('A-10'),
		issue('A-2', { due: '2026-01-02' }),
		issue('A-3', { due: '2026-01-02' })
	];
	expect(keys(group(issues, 'none', 'due')[0].issues)).toEqual(['A-2', 'A-3', 'A-1', 'A-10']);
	const layout = { order: 'due', direction: 'desc' } as const;
	expect(keys(group(issues, 'none', layout.order, [], layout)[0].issues)).toEqual(['A-1', 'A-2', 'A-3', 'A-10']);
	expect(keys(columns(issues, [], undefined, layout)[0].issues)).toEqual(['A-1', 'A-2', 'A-3', 'A-10']);
	expect(keys(group(issues, 'none', 'key')[0].issues)).toEqual(['A-10', 'A-3', 'A-2', 'A-1']);
	expect(keys(issues)).toEqual(['A-1', 'A-10', 'A-2', 'A-3']);
});

test('nest by Jira parents across any issue types, without fetching or fabricating missing parents', () => {
	const issues = [
		issue('A-3', { parent: parent('A-2') }), issue('A-4', { parent: parent('A-1') }),
		issue('A-2', { parent: parent('A-1'), type: 'Custom' }), issue('A-1', { type: 'Goal' }),
		issue('A-5', { parent: parent('B-9') })
	];
	const [g] = group(issues, 'none', 'key', [], { direction: 'asc', hierarchy: true });
	expect(keys(g.issues)).toEqual(['A-1', 'A-2', 'A-3', 'A-4', 'A-5']);
	expect(g.issues.map((i) => g.depth?.get(i.key))).toEqual([0, 1, 2, 1, 0]);
	expect(keys(group(issues.slice(0, 2), 'none', 'jira', [], { hierarchy: true })[0].issues)).toEqual(['A-3', 'A-4']);
});

test('self-links, circular parents, and long parent chains cannot lose or duplicate issues', () => {
	const input = [
		issue('A-1', { parent: parent('A-2') }), issue('A-2', { parent: parent('A-3') }),
		issue('A-3', { parent: parent('A-2') }), issue('A-4', { parent: parent('A-4') })
	];
	const [g] = group(input, 'none', 'jira', [], { hierarchy: true });
	expect(keys(g.issues).sort()).toEqual(keys(input));
	expect(g.depth?.get('A-1')).toBe(1);
	expect(g.depth?.get('A-4')).toBe(0);
	const many = Array.from({ length: 10_000 }, (_, i) => issue(`B-${i}`, { parent: parent(`B-${i + 1}`) }));
	const [deep] = group(many, 'none', 'jira', [], { hierarchy: true });
	expect(deep.depth?.get('B-0')).toBe(9_999);
});

test('subgroups keep sprint membership intact and nesting never moves a card to a different bucket', () => {
	const active = { id: 8, name: 'Current', state: 'active' as const };
	const future = { id: 9, name: 'Planned', state: 'future' as const };
	const issues = [
		issue('A-1', { sprint: active, team: 'A', parent: parent('A-3') }),
		issue('A-2', { sprint: active, team: 'B', parent: parent('A-3') }),
		issue('A-3', { sprint: active, team: 'A' }),
		issue('A-4', { parent: parent('A-3'), status: done })
	];
	const [current, planned, backlog] = group(issues, 'sprint', 'jira', [active, future], { subgroup: 'team', hierarchy: true });
	expect(keys(current.issues)).toEqual(['A-3', 'A-1', 'A-2']);
	expect(current.depth?.get('A-2')).toBe(0);
	expect([...current.heads!]).toEqual([
		['A-3', { label: 'A', count: 2, icon: { kind: 'team', name: 'A' } }],
		['A-2', { label: 'B', count: 1, icon: { kind: 'team', name: 'B' } }]
	]);
	expect(planned.sprint).toEqual(future);
	expect(planned.issues).toEqual([]);
	expect(keys(backlog.issues)).toEqual(['A-4']);
	const [a, b] = columns(issues, [], undefined, { hierarchy: true, boardSubgroup: 'team' });
	expect(keys(a.issues)).toEqual(keys(current.issues));
	expect(keys(b.issues)).toEqual(['A-4']);
	expect(b.depth?.get('A-4')).toBe(0);
});

test('configured columns retain unique identity, mapped issues once and no off-board keyboard targets', () => {
	const issues = [issue('A-1'), issue('A-2', { status: done }), issue('A-3', { status: { ...open, id: '3' } })];
	const cols = columns(issues, [], [{ name: 'Stage', statuses: ['1'] }, { name: 'Stage', statuses: ['1', '2'] }]);
	expect(new Set(cols.map((c) => c.id)).size).toBe(2);
	expect(cols.map((c) => keys(c.issues))).toEqual([['A-1'], ['A-2']]);
	expect(cols[1].statuses).toEqual(['2']);
	expect(canRank({ order: 'jira', boardSubgroup: 'none' })).toBe(true);
	expect(canRank({ order: 'summary' })).toBe(false);
	expect(canRank({ boardSubgroup: 'assignee' })).toBe(false);
	expect(canRank({ hierarchy: true })).toBe(false);
});

test('Server/DC keeps the browser mode without saving the session layout', () => {
	const previous = me.get();
	me.set({ site: 'https://demo.invalid', user: { id: '1', name: 'User' }, kind: 'server' });
	try {
		const id = 'transient-test';
		setDisplay(id, { order: 'due', direction: 'desc', group: 'reporter', subgroup: 'team', hierarchy: true });
		setDisplay(id, { mode: 'board', show: ['key'] });
		expect(displays.get()[id]).toMatchObject({ mode: 'board', show: ['key'], subgroup: 'team', order: 'due', hierarchy: true });
		expect(kept<Record<string, unknown>>('display', {}).get()[id]).toBeUndefined();
		const scope = JSON.stringify(['https://demo.invalid', '1']);
		const persisted = () => kept<Record<string, unknown>>('display.' + scope, {}).get()[id];
		expect(persisted()).toEqual({ mode: 'board', show: ['key'] });
		setDisplay(id, { order: 'priority', group: 'status' });
		expect(persisted()).toEqual({ mode: 'board', show: ['key'], order: 'priority', group: 'status' });
		expect(displays.get()[id]).toMatchObject({ order: 'priority', group: 'status', subgroup: 'team', hierarchy: true });
		expect(displays.get()[id].direction).toBeUndefined();
	} finally {
		me.set(previous);
	}
});
