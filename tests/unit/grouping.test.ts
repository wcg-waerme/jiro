// bun test: a list sorted by priority, status, assignee
import { expect, test } from 'bun:test';
import { group } from '#lib/modules/issue/model/grouping.ts';
import type { Issue } from '#lib/shared/jira/api.ts';
import { openSprint } from '#lib/modules/issue/model/issue.model.ts';
import { nextName } from '#lib/modules/views/model/sprints.model.ts';

const issue = (key: string, priority: string | null, cat: Issue['status']['cat'], assignee?: string) =>
	({ key, summary: key, priority, status: { id: cat, name: cat, cat }, assignee: assignee ? { id: assignee, name: assignee } : null }) as Issue;
const list = [issue('A-1', 'Low', 'done', 'Bo'), issue('A-2', null, 'new'), issue('A-3', 'Highest', 'indeterminate', 'Al'), issue('A-4', 'Custom', 'new', 'Cy')];
const keys = (order: Parameters<typeof group>[2]) => group(list, 'none', order)[0].issues.map((i) => i.key);

test('sorts by priority, highest first, unknown names then none last', () => {
	expect(keys('priority')).toEqual(['A-3', 'A-1', 'A-4', 'A-2']);
});

test('sorts by status To do → Done, by assignee with the unassigned last', () => {
	expect(keys('status')).toEqual(['A-2', 'A-4', 'A-3', 'A-1']);
	expect(keys('assignee')).toEqual(['A-3', 'A-1', 'A-4', 'A-2']);
});

test("Jira's order stays as it is", () => {
	expect(keys('jira')).toEqual(['A-1', 'A-2', 'A-3', 'A-4']);
});

test("by sprint: the board's sprints in its order, empty ones too, another an issue is in, then the backlog", () => {
	const active = { id: 1, name: 'S 1', state: 'active' as const };
	const future = { id: 2, name: 'S 2', state: 'future' as const };
	const other = { id: 9, name: 'Other', state: 'future' as const };
	const at = (key: string, sprint: Issue['sprint']) => ({ ...issue(key, null, 'new'), sprint }) as Issue;
	const g = group([at('A-1', null), at('A-2', other), at('A-3', active)], 'sprint', 'jira', [active, future]);
	expect(g.map((x) => [x.label, x.issues.map((i) => i.key)])).toEqual([['S 1', ['A-3']], ['S 2', []], ['Other', ['A-2']], ['Backlog', ['A-1']]]);
});

test("an issue's open sprint: the active one, else one to come, as Cloud and Server/DC give them", () => {
	expect(openSprint([{ id: 1, name: 'Old', state: 'closed' }, { id: 3, name: 'Next', state: 'future' }, { id: 2, name: 'Now', state: 'active' }])).toEqual({ id: 2, name: 'Now', state: 'active' });
	expect(openSprint(['com.atlassian.greenhopper.service.sprint.Sprint@1a2b[id=7,rapidViewId=3,state=FUTURE,name=Sprint, the 8th,startDate=<null>,endDate=<null>]'])).toEqual({ id: 7, name: 'Sprint, the 8th', state: 'future' });
	expect(openSprint([{ id: 1, name: 'Old', state: 'closed' }])).toBeNull();
	expect(openSprint(null)).toBeNull();
});

test("the next sprint's name counts on from the last one's", () => {
	expect(nextName('DEMO Sprint 9', 'DEMO board')).toBe('DEMO Sprint 10');
	expect(nextName(undefined, 'DEMO board')).toBe('DEMO board Sprint 1');
});
