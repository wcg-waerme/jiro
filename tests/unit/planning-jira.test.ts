import { afterEach, beforeEach, expect, test } from 'bun:test';
import { me } from '#lib/modules/session/model/session.model.ts';
import { invalidateIssueRead, issues } from '#lib/modules/issue/model/issue-reads.ts';
import { jiraPages } from '#lib/modules/issue/model/planning-jira.ts';
import type { PlanningItem } from '#lib/shared/jira/planning-directory.ts';

const jiraDirectory = async (kind: PlanningItem['kind'], target?: PlanningItem, cursor?: string) => jiraPages(kind, target)(cursor);
const account = { site: 'https://sandbox.invalid', kind: 'cloud' as const, sessionId: 'original', user: { id: 'me', name: 'Me' } };
const goal = 'ari:cloud:townsquare:demo:goal/1234';
const project = 'ari:cloud:townsquare:demo:project/ATLAS-5';
const target: PlanningItem = { kind: 'project', id: project, label: 'Redesign', key: 'ATLAS-5' };
const catalog = [
	{ id: 'customfield_8', name: 'Local', schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:goals' } },
	{ id: 'customfield_9', name: 'Atlassian Project' },
	{ id: 'customfield_7', name: 'Goals', searchable: false },
	{ id: 'customfield_1] OR status = Open', name: 'Goals' },
	{ id: 'project', name: 'Atlassian Project' }
];
const issue = {
	key: 'DEMO-1',
	fields: {
		summary: 'Work', status: { name: 'Complete', statusCategory: { key: 'done' } },
		customfield_8: [goal], customfield_9: { id: project, name: target.label },
		project: { id: project, name: 'Space' }, customfield_7: { id: goal + '-extra' },
		description: 'Unrequested'
	}
};

let restore: () => void;
beforeEach(() => {
	const old = { fetch, me: me.get() };
	restore = () => {
		globalThis.fetch = old.fetch;
		me.set(old.me);
	};
	me.set(account);
});
afterEach(() => restore());

function jira(fields: unknown, page: unknown) {
	const calls: { method?: string; path: string; body?: unknown }[] = [];
	globalThis.fetch = (async (url, init) => {
		const path = String(url).slice(String(url).indexOf('api/2/'));
		calls.push({ method: init?.method, path, body: init?.body && JSON.parse(String(init.body)) });
		const data = path === 'api/2/field' ? fields : page;
		return data instanceof Response || data instanceof Promise ? data : Response.json(data);
	}) as typeof fetch;
	return calls;
}

test('direct Jira reads request one bounded page with related fields and leave cached issues alone', async () => {
	const previous = issues.get();
	const calls = jira(catalog, { issues: [issue], nextPageToken: 'more' });
	const page = await jiraDirectory('goal');
	expect(calls).toEqual([
		{ method: 'GET', path: 'api/2/field' },
		{ method: 'POST', path: 'api/2/search/jql', body: {
			jql: 'cf[8] IS NOT EMPTY ORDER BY updated DESC, key ASC',
			fields: ['summary', 'status', 'issuetype', 'customfield_8', 'customfield_9'], maxResults: 50
		} }
	]);
	expect(page.next).toBe('more');
	expect(page.rows[0].issue).toMatchObject({ key: 'DEMO-1', summary: 'Work', status: { cat: 'done' } });
	expect(page.rows[0].links.map(link => link.id)).toEqual([goal, project]);
	expect(JSON.stringify(page)).not.toContain('Unrequested');
	expect(issues.get()).toBe(previous);
});

test('localized candidate fields can narrow the request but only typed resources identify relationships', async () => {
	const fields = [
		{ id: 'customfield_2', name: 'Ziele' }, { id: 'customfield_3', untranslatedName: 'Goals' },
		{ id: 'customfield_4', name: 'Atlassian-Projekt' }
	];
	const payload = [
		{ customfield_2: goal },
		{ customfield_2: [{ name: 'Goals', key: 'TEST-1' }] },
		{ customfield_2: { id: project } },
		{ customfield_2: { id: goal + '?other' } },
		{ customfield_1: { id: goal } },
		{ customfield_3: [{ id: goal }], customfield_4: { ari: project.replace(':demo:', ':other:') } }
	].map((fields, i) => ({ key: 'DEMO-' + i, fields: { ...fields, summary: 'Same' } }));
	const calls = jira(fields, { issues: payload, isLast: true });
	const page = await jiraDirectory('goal', undefined, 'next');
	expect(calls[1].body).toMatchObject({ jql: 'cf[2] IS NOT EMPTY OR cf[3] IS NOT EMPTY ORDER BY updated DESC, key ASC', nextPageToken: 'next' });
	expect(page.rows.map(r => r.issue.key)).toEqual(['DEMO-5']);
	expect(page.rows[0].links.map(link => link.id)).toEqual([goal]);
});

test('a project key narrows Jira, but a direct selection must match the exact ARI and field', async () => {
	const selected = { ...issue, fields: { ...issue.fields, customfield_6: { ari: project } } };
	const other = { ...issue, fields: { ...issue.fields, customfield_6: { id: project + '0', name: target.label } } };
	const calls = jira(catalog, { issues: [issue, selected, other], isLast: true });
	const page = await jiraDirectory('project', { ...target, field: 'customfield_6' });
	expect(calls[1].body).toMatchObject({
		jql: 'cf[6] = "ATLAS-5" ORDER BY updated DESC, key ASC',
		fields: ['summary', 'status', 'issuetype', 'customfield_6', 'customfield_8']
	});
	expect(page.rows).toHaveLength(1);
	expect(page.rows[0].links.map(link => link.field)).toEqual(['customfield_8', 'customfield_6']);
});

test('a graph selection without a Jira field can match by ARI but never pass an arbitrary key into JQL', async () => {
	const calls = jira(catalog, { issues: [issue], isLast: true });
	const page = await jiraDirectory('project', { ...target, key: 'Y-7" OR "A' });
	expect(calls[1].body).toMatchObject({ jql: 'cf[9] IS NOT EMPTY ORDER BY updated DESC, key ASC' });
	expect(page.rows).toHaveLength(1);
});

test('missing metadata never initiates an unrestricted search and invalid targets fail closed', async () => {
	const calls = jira([{ id: 'project', name: 'Atlassian Project' }], {});
	expect(await jiraDirectory('project')).toEqual({ rows: [], missing: true });
	await expect(jiraDirectory('goal', target)).rejects.toThrow();
	await expect(jiraDirectory('project', { ...target, field: 'customfield_3] OR' })).rejects.toThrow();
	await expect(jiraDirectory('project', { ...target, id: goal })).rejects.toThrow();
	me.set({ ...account, kind: 'server' });
	await expect(jiraDirectory('goal')).rejects.toThrow();
	expect(calls).toHaveLength(1);
});

test('a known field that is no longer searchable cannot broaden the query', async () => {
	const calls = jira(catalog, {});
	expect(await jiraDirectory('project', { ...target, field: 'customfield_7' })).toEqual({ rows: [], missing: true });
	expect(calls).toHaveLength(1);
});

test('one open directory reuses field IDs across pages and never reuses a search after switching accounts', async () => {
	const calls = jira(catalog, { issues: [issue], isLast: true });
	const read = jiraPages('goal');
	await read();
	await read('next');
	expect(calls.map(c => c.method)).toEqual(['GET', 'POST', 'POST']);
	me.set({ ...account, sessionId: 'other' });
	await expect(read('next2')).rejects.toThrow();
	expect(calls).toHaveLength(3);
});

test('denied or incomplete replies signal an unavailable directory', async () => {
	for (const [fields, page] of [
		[Response.json({}, { status: 403 }), {}], [{}, {}],
		[catalog, Response.json({}, { status: 403 })], [catalog, { issues: [], isLast: false }]
	]) {
		jira(fields, page);
		await expect(jiraDirectory('project')).rejects.toThrow();
	}
});

test('a changed login stops the search between requests and a rights change discards a pending page', async () => {
	const fields = Promise.withResolvers<Response>();
	const calls = jira(fields.promise, {});
	const first = jiraDirectory('goal');
	me.set({ ...account, sessionId: 'other' });
	fields.resolve(Response.json(catalog));
	await expect(first).rejects.toThrow();
	expect(calls).toHaveLength(1);

	const page = Promise.withResolvers<Response>();
	const next = jira(catalog, page.promise);
	const pending = jiraDirectory('project');
	await Bun.sleep(0);
	expect(next).toHaveLength(2);
	invalidateIssueRead(issue.key);
	page.resolve(Response.json({ issues: [issue], isLast: true }));
	await expect(pending).rejects.toThrow();
});
