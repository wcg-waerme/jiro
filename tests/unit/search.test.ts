// Search: words are Jira's text search, JQL goes as it is.
import { expect, test } from 'bun:test';
import { and, splitQuery } from '#lib/shared/jira/api.ts';
import { searchView } from '#lib/modules/views/model/index.ts';

test('words search the text; JQL is kept, newest first unless it orders itself; nothing typed asks nothing', () => {
	expect(searchView('  login "button" ').jql).toBe('text ~ "login \\"button\\"*" ORDER BY updated DESC');
	expect(searchView('project = ABC AND status = Open').jql).toBe('project = ABC AND status = Open ORDER BY updated DESC');
	expect(searchView('assignee is EMPTY').jql).toBe('assignee is EMPTY ORDER BY updated DESC');
	expect(searchView('labels in (ui)').jql).toBe('labels in (ui) ORDER BY updated DESC');
	expect(searchView('status = Open ORDER BY rank').jql).toBe('status = Open ORDER BY rank');
	expect(searchView('in and order').jql).toBe('text ~ "in and order*" ORDER BY updated DESC');
	expect(searchView('  ').jql).toBe('');
});

test('the fields make JQL: any of a field, every field; typed JQL in brackets, its ORDER BY kept last', () => {
	expect(searchView('', { project: ['ABC', 'DEF'], status: ['To Do'], assignee: ['me', 'none', 'u1'] }).jql).toBe(
		'project in ("ABC", "DEF") AND status in ("To Do") AND assignee in (currentUser(), EMPTY, "u1") ORDER BY updated DESC'
	);
	expect(searchView('login', { issuetype: ['Bug'] }).jql).toBe('text ~ "login*" AND issuetype in ("Bug") ORDER BY updated DESC');
	expect(searchView('a = 1 OR b = 2 order by created', { labels: ['x'] }).jql).toBe('(a = 1 OR b = 2) AND labels in ("x") ORDER BY created');
	expect(searchView('', { status: [] }).jql).toBe('');
});

test('Search’s fields write into the text and read from it', async () => {
	const { valuesOf, withValues, teamField } = await import('#lib/modules/views/model/views.model.ts');
	// added, then changed where it stands, then taken out
	let q = withValues('', 'status', ['Open']);
	expect(q).toBe('status in ("Open")');
	q = withValues(`project = VN AND ${q} ORDER BY created`, 'status', ['Open', 'In Review']);
	expect(q).toBe('project = VN AND status in ("Open", "In Review") ORDER BY created');
	expect(valuesOf(q, 'status')).toEqual(['Open', 'In Review']);
	expect(withValues(q, 'status', [])).toBe('project = VN ORDER BY created');
	// words become text search; a top-level OR goes in brackets, once
	expect(withValues('login bug', 'assignee', ['me', 'none'])).toBe('text ~ "login bug*" AND assignee in (currentUser(), EMPTY)');
	expect(valuesOf('assignee in (currentUser(), EMPTY)', 'assignee')).toEqual(['me', 'none']);
	// a person's `is EMPTY` is `none` chosen, and a choice replaces it; a negation is nothing chosen
	expect(valuesOf('project = VN AND assignee is EMPTY', 'assignee')).toEqual(['none']);
	expect(withValues('assignee is EMPTY AND project = VN', 'assignee', ['me'])).toBe('assignee in (currentUser()) AND project = VN');
	for (const q of ['assignee is not EMPTY', 'assignee != currentUser()', 'assignee not in (currentUser())', 'status not in (Done)']) expect(valuesOf(q, q.startsWith('status') ? 'status' : 'assignee')).toEqual([]);
	expect(withValues('status not in (Done)', 'status', ['Open'])).toBe('status not in (Done) AND status in ("Open")');
	const or = withValues('a = 1 OR b = 2', 'labels', ['ui']);
	expect(or).toBe('(a = 1 OR b = 2) AND labels in ("ui")');
	expect(withValues(or, 'issuetype', ['Bug'])).toBe('(a = 1 OR b = 2) AND labels in ("ui") AND issuetype in ("Bug")');
	// a value with a quote and a comma survives the round trip
	expect(valuesOf(withValues('', 'labels', ['a "b", c']), 'labels')).toEqual(['a "b", c']);
	expect(valuesOf("status IN ('To Do', 'Review, later', 'A (B)')", 'status')).toEqual(['To Do', 'Review, later', 'A (B)']);
	expect(withValues("status = 'In progress' ORDER BY updated", 'status', ['Done'])).toBe('status in ("Done") ORDER BY updated');
	// Team by the site's field; none: the text as it was
	teamField.set('customfield_10001');
	expect(withValues('', 'team', ['t-1'])).toBe('cf[10001] in ("t-1")');
	expect(valuesOf('cf[10001] in ("t-1")', 'team')).toEqual(['t-1']);
	teamField.set(null);
	expect(withValues('x = 1', 'team', ['t-1'])).toBe('x = 1');
	teamField.set(undefined);
	// Reporter and Reviewer are people too; Reviewer by the site's field
	expect(withValues('', 'reporter', ['me', 'u1'])).toBe('reporter in (currentUser(), "u1")');
	const { reviewerField } = await import('#lib/modules/views/model/views.model.ts');
	reviewerField.set('customfield_10042');
	expect(withValues('', 'reviewer', ['none'])).toBe('cf[10042] in (EMPTY)');
	expect(valuesOf('cf[10042] in (currentUser())', 'reviewer')).toEqual(['me']);
	reviewerField.set(null);
	expect(withValues('x = 1', 'reviewer', ['u1'])).toBe('x = 1');
	reviewerField.set(undefined);
});

test('a filter’s text reads as Search’s: JQL as it is (a function call too), words as text search', async () => {
	const { asJql } = await import('#lib/modules/views/model/views.model.ts');
	expect(asJql('issue in watchedIssues()')).toBe('issue in watchedIssues()');
	expect(asJql(' project = A ')).toBe('project = A');
	expect(asJql('login bug')).toBe('text ~ "login bug*"');
	expect(asJql('  ')).toBe('');
});

test('a field typed as `field = value` reads as chosen; the next choice makes it a list', async () => {
	const { valuesOf, withValues } = await import('#lib/modules/views/model/views.model.ts');
	expect(valuesOf('project = DEMO AND status = Open', 'status')).toEqual(['Open']);
	expect(valuesOf('status = "In Review" ORDER BY created', 'status')).toEqual(['In Review']);
	expect(valuesOf('assignee = currentUser()', 'assignee')).toEqual(['me']);
	expect(withValues('project = DEMO AND status = Open ORDER BY created', 'status', ['Open', 'Done'])).toBe('project = DEMO AND status in ("Open", "Done") ORDER BY created');
	expect(withValues('status = Open AND project = DEMO', 'status', [])).toBe('project = DEMO');
	// not a choice: another field that starts the same, a negation
	expect(valuesOf('statusCategory = Done', 'status')).toEqual([]);
	expect(valuesOf('status != Open', 'status')).toEqual([]);
	expect(valuesOf('status not in (Open)', 'status')).toEqual([]);
});

test('a filter’s JQL from Jira, its line breaks gone for a one-line field, words kept apart', async () => {
	const { oneLine } = await import('#lib/modules/views/model/views.model.ts');
	expect(oneLine('project = VN\nAND status IN ("Review")\r\n  AND x = 1 ')).toBe('project = VN AND status IN ("Review") AND x = 1');
});

test('exact keys and compound user JQL survive adding and removing a quick filter', async () => {
	const { valuesOf, withValues } = await import('#lib/modules/views/model/views.model.ts');
	expect(searchView(' abc_2-42 ').jql).toBe('key = ABC_2-42 ORDER BY updated DESC');
	expect(withValues('abc-42', 'status', ['Waiting'])).toBe('key = ABC-42 AND status in ("Waiting")');
	const q = 'summary ~ "status = Open AND order by date" AND (status = Ready OR status = Review) ORDER BY rank';
	expect(valuesOf(q, 'status')).toEqual([]);
	expect(withValues(withValues(q, 'status', ['Done']), 'status', [])).toBe(q);
	expect(searchView(q).jql).toBe(q);
});

test('raw history queries and quoted or embedded keywords survive adding facets', () => {
	const q = 'key = OR-1 AND summary ~ "x ORDER BY z" ORDER BY created';
	expect(splitQuery(q)).toMatchObject({ or: false, order: 'created', terms: ['key = OR-1', 'summary ~ "x ORDER BY z"'] });
	expect(and(q, 'a=1')).toBe('(key = OR-1 AND summary ~ "x ORDER BY z") AND (a=1) ORDER BY created');
	expect(searchView('status CHANGED').jql).toBe('status CHANGED ORDER BY updated DESC');
	expect(searchView('status WAS "Open"').jql).toBe('status WAS "Open" ORDER BY updated DESC');
});
