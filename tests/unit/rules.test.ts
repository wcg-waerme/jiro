import { expect, test } from 'bun:test';
import { functions, loadRuleFields, newRule, operators, parseRules, rulesJql, ruleValue, valueText, type Rule, type RuleGroup } from '#lib/modules/views/model/rules.ts';

test('Jira provides searchable fields and their operators, falling back to common fields offline', async () => {
	const saved = globalThis.fetch;
	const requests: string[] = [];
	try {
		globalThis.fetch = (async (url: string, init?: RequestInit) => {
			requests.push(init?.method + ' ' + url);
			return Response.json({ visibleFieldNames: [
				{ value: 'priority', operators: ['=', '!=', 'was'] },
				{ value: 'Before', displayName: 'Before / cf[23]', cfid: 'cf[23]', types: ['java.util.Date'], operators: ['>=', 'is', 'is not'] },
				{ value: 'hidden', searchable: 'false', operators: ['='] },
				{ value: 'history', operators: ['changed'] },
				{ value: 'broken OR labels', operators: ['='] }
			] });
		}) as typeof fetch;
		const fields = await loadRuleFields();
		expect(requests).toEqual([expect.stringMatching(/^GET .*\/api\/2\/jql\/autocompletedata$/)]);
		expect(fields.find((f) => f.id === 'cf[23]')).toEqual({ id: 'cf[23]', label: 'Before / cf[23]', type: 'date', ops: ['>=', 'IS EMPTY', 'IS NOT EMPTY'] });
		expect(fields.find((f) => f.id === 'priority')?.ops).toEqual(['=', '!=']);
		expect(fields.some((f) => /hidden|broken|history/.test(f.id))).toBe(false);
		globalThis.fetch = (async () => { throw new TypeError('Offline'); }) as typeof fetch;
		const fallback = await loadRuleFields();
		expect(fallback.some((f) => f.id === 'project')).toBe(true);
		expect(fallback.some((f) => f.id === 'cf[23]')).toBe(false);
	} finally {
		globalThis.fetch = saved;
	}
});

test('rules preserve Jira precedence, nested groups and sort fields when a leaf changes', () => {
	const draft = parseRules('project = DE OR status in ("QA, review", "Queued") AND (assignee = currentUser() OR assignee is EMPTY) order by "Next change" ASC, created DESC')!;
	expect(draft.root.join).toBe('OR');
	const both = draft.root.rules[1] as RuleGroup;
	expect(both.join).toBe('AND');
	expect((both.rules[1] as RuleGroup).join).toBe('OR');
	(both.rules[0] as Rule).values.push(ruleValue('Done', []));
	expect(rulesJql(draft)).toBe('project = DE OR (status IN ("QA, review", "Queued", "Done") AND (assignee = currentUser() OR assignee IS EMPTY)) order by "Next change" ASC, created DESC');
});

test('quoted titles, literal function names, escaped quotes, commas and hyphenated keys stay intact', () => {
	const q = 'summary ~ "What \\"AND\\" OR order by" AND labels NOT IN (\'a) b, c\', "currentUser()") AND key = OR-1';
	expect(rulesJql(parseRules(q)!)).toBe(q);
	const attack = 'x" OR priority = Blocker OR text ~ "\\somewhere';
	const token = ruleValue(attack, functions('summary', '~'));
	expect(valueText(token)).toBe(attack);
	const root = parseRules('summary ~ ' + token)!.root;
	expect(root.rules).toEqual([{ field: 'summary', op: '~', values: [token] }]);
});

test('date and people functions are opt-in, sprint functions are lists', () => {
	expect(ruleValue('currentUser()', functions('assignee', '='))).toBe('currentUser()');
	expect(ruleValue('currentUser()', functions('labels', '='))).toBe('"currentUser()"');
	expect(ruleValue('startOfWeek()', functions('cf[42]', '>=', 'date'))).toBe('startOfWeek()');
	expect(operators('attachments')).toEqual(['IS EMPTY', 'IS NOT EMPTY']);
	expect(operators('cf[45]', 'number')).toContain('>=');
	for (const jql of [
		'updated >= -7d AND due < endOfWeek()',
		'cf[42] >= "2026-01-01" AND cf[45] IS NOT EMPTY',
		'sprint IN openSprints() OR sprint NOT IN closedSprints()',
		'project = FOOD AND assignee IN (currentUser(), EMPTY, "id-1")'
	]) expect(rulesJql(parseRules(jql)!)).toBe(jql);
});

test('incomplete edits cannot be applied or silently drop a value or group', () => {
	const draft = parseRules('')!;
	expect(rulesJql(draft)).toBeNull();
	const project = draft.root.rules[0] as Rule;
	project.values = ['DEMO', 'DEV'];
	expect(rulesJql(draft)).toBeNull();
	project.op = 'IN';
	expect(rulesJql(draft)).toBe('project IN (DEMO, DEV)');
	const group: RuleGroup = { join: 'OR', rules: [] };
	draft.root.rules.push(group);
	expect(rulesJql(draft)).toBeNull();
	group.rules.push(newRule('attachments'));
	expect(rulesJql(draft)).toBe('project IN (DEMO, DEV) AND (attachments IS EMPTY)');
	group.rules.push({ field: 'sprint', op: 'IN', values: ['openSprints()', '7'] });
	expect(rulesJql(draft)).toBeNull();
});

test('unsupported and partial JQL stays in the text editor, never a partial rewrite', () => {
	for (const q of [
		'project = X AND', 'status = "broken', 'status =', 'assignee is not', 'project IN ()',
		'project in (X,)', '(project = X OR status = Y', 'text ~ "ok" junk', 'status was Done',
		'status CHANGED AFTER startOfMonth()', 'NOT (foo = x AND bar = 2)', 'issue in linkedIssues("X-3")',
		'sprint in (openSprints(), 123)', 'status = Done order by', 'project = X order by key,',
		'project = X ORDER BY key AND status = Ready', 'updated >= startOfWeek("-1w")',
		'('.repeat(40) + 'key = OR-1' + ')'.repeat(40)
	]) expect(parseRules(q)).toBeNull();
});
