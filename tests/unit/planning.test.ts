import { afterEach, beforeEach, expect, test } from 'bun:test';
import { normalize } from '#lib/shared/jira/api.ts';
import { attachPlanning, planningLinks, planningOf, planningPage, planningQuery, withPlanning } from '#lib/shared/jira/planning.ts';
import { linkedWork, type WorkPage } from '#lib/modules/issue/model/planning.model.ts';
import { invalidateIssueRead, issues, readGuard } from '#lib/modules/issue/model/issue-reads.ts';
import { me } from '#lib/modules/session/model/session.model.ts';

const account = { site: 'https://sandbox.invalid', kind: 'cloud' as const, oauth: true as const, sessionId: 'original', user: { id: 'me', name: 'Me' } };
const goal = 'ari:cloud:townsquare:00000000-0000-0000-0000-000000000001:goal/11111111-2222-3333-4444-555555555555';
const project = goal.replace(':goal/', ':project/');
const source = {
	key: 'DEMO-1',
	fields: {
		summary: 'Work', status: { id: '1', name: 'To do' },
		project: { key: 'DEMO', name: 'A Space' },
		customfield_13548: [{ id: goal }],
		customfield_13549: { id: project, key: 'ENG-5', name: 'Redesign' }
	},
	schema: {
		customfield_13548: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:goals' },
		customfield_13549: {}
	},
	names: { customfield_13548: 'Ziele', customfield_13549: 'Atlassian Project' }
};

function context() {
	const issue = normalize(source);
	attachPlanning(issue, source, readGuard(issue.key));
	return issue;
}

let restore: () => void;
beforeEach(() => {
	const old = { fetch, me: me.get(), issues: issues.get() };
	restore = () => {
		globalThis.fetch = old.fetch;
		me.set(old.me);
		issues.set(old.issues);
	};
	me.set(account);
});
afterEach(() => restore());

test('planning links are typed by ARI, not Space, label or similarly named fields', () => {
	const issue = context();
	expect(planningOf(issue)).toEqual([
		{ field: 'customfield_13548', kind: 'goal', id: goal, label: '11111111', key: undefined },
		{ field: 'customfield_13549', kind: 'project', id: project, label: 'Redesign', key: 'ENG-5' }
	]);
	expect(planningLinks({
		project: { id: project }, customfield_1: goal, customfield_2: { key: 'ENG-2', name: 'Goals' },
		customfield_3: { id: goal + '?something' }, customfield_4: { id: 'ari:cloud:jira:site:project/12345' },
		customfield_13548: [{ id: project }], ['customfield_1] OR status = Open']: { id: goal }
	}, source.schema)).toEqual([]);
	expect(planningLinks({ customfield_13548: [goal, { id: goal }] }, source.schema)).toHaveLength(1);
	expect(planningLinks({ customfield_13549: { id: project.replace(/\/[^/]+$/, '/ATLAS-103368') } })[0])
		.toMatchObject({ kind: 'project', label: 'ATLAS-103368', key: 'ATLAS-103368' });
	expect(JSON.stringify(issue)).not.toContain('Redesign');
	expect(JSON.stringify(issue)).not.toContain(goal);
	expect(planningOf(structuredClone(issue))).toEqual([]);
	const edited = { ...issue, props: withPlanning(issue, { ...issue.props, other: { name: 'Other', items: [] } }) };
	expect(planningOf(edited)).toBe(planningOf(issue));
	invalidateIssueRead(issue.key);
	expect(planningOf(edited)).toEqual([]);
	expect(planningOf(issue)).toEqual([]);
});

test('JQL narrows only by a usable key and the numeric ID, never by name or an ARI', () => {
	const [a, b] = planningOf(context());
	expect(planningQuery(a, [b.field, 'description', b.field])).toEqual({
		jql: 'cf[13548] IS NOT EMPTY ORDER BY updated DESC, key ASC',
		fields: ['summary', 'status', 'issuetype', a.field, b.field], maxResults: 50, nextPageToken: undefined
	});
	expect(planningQuery(b, [], 'cursor')).toMatchObject({
		jql: 'cf[13549] = "ENG-5" ORDER BY updated DESC, key ASC', nextPageToken: 'cursor'
	});
	expect(planningQuery({ ...b, key: 'X-1" OR status = "open' }, []).jql).toContain('IS NOT EMPTY');
	expect(() => planningQuery({ ...b, field: 'project' }, [])).toThrow();
});

test('only exact field, cloud, resource and non-source issue matches survive each page', () => {
	const [target] = planningOf(context());
	const another = { ...source, key: 'DEMO-2' };
	const page = planningPage({
		issues: [
			source, another,
			{ key: 'DEMO-3', fields: { ...source.fields, customfield_13548: [{ id: goal.replace('00000000-', '55555555-') }] } },
			{ key: 'DEMO-4', fields: { ...source.fields, customfield_13548: [{ id: project }] } },
			{ key: 'DEMO-5', fields: { summary: 'Wrong field', customfield_13549: [{ id: goal }] } }
		], nextPageToken: 'more'
	}, target, source.key);
	expect(page.next).toBe('more');
	expect(page.rows).toHaveLength(1);
	expect(page.rows[0].issue.key).toBe('DEMO-2');
	expect(page.rows[0].projects.map(p => p.label)).toEqual(['Redesign']);
	expect(() => planningPage({ issues: [], isLast: false }, target, source.key)).toThrow();
});

test('only Load more requests a second page; duplicate keys merge and a denied page clears all rows', async () => {
	const issue = context();
	const requests: { nextPageToken?: string }[] = [];
	globalThis.fetch = (async (_url, init) => {
		requests.push(JSON.parse(String(init?.body)));
		if (requests.length > 2) return Response.json({}, { status: 403 });
		return Response.json({ issues: [{ ...source, key: 'DEMO-2' }], nextPageToken: 'page' + requests.length });
	}) as typeof fetch;
	let ready = Promise.withResolvers<WorkPage>();
	const reader = linkedWork(issue, planningOf(issue)[0], page => { if (!page.loading) ready.resolve(page); });
	expect((await ready.promise).rows).toHaveLength(1);
	expect(requests).toHaveLength(1);
	ready = Promise.withResolvers();
	reader.more();
	reader.more();
	expect((await ready.promise).rows).toHaveLength(1);
	expect(requests[1].nextPageToken).toBe('page1');
	ready = Promise.withResolvers();
	reader.more();
	expect(await ready.promise).toEqual({ unavailable: true, rows: [] });
	expect(requests).toHaveLength(3);
	reader.stop();
});

for (const reason of ['session', 'rights', 'close']) {
	test('late responses cannot reveal linked work after ' + reason + ' changes', async () => {
		const issue = context();
		const reply = Promise.withResolvers<Response>();
		const pages: WorkPage[] = [];
		globalThis.fetch = (async () => reply.promise) as typeof fetch;
		const reader = linkedWork(issue, planningOf(issue)[0], page => pages.push(page));
		if (reason === 'session') me.set({ ...account, sessionId: 'other' });
		if (reason === 'rights') invalidateIssueRead('DEMO-2');
		if (reason === 'close') reader.stop();
		reply.resolve(Response.json({ issues: [{ ...source, key: 'DEMO-2' }], isLast: true }));
		await Bun.sleep(0);
		expect(pages.flatMap(p => p.rows)).toEqual([]);
		if (reason !== 'close') expect(pages.at(-1)?.unavailable).toBe(true);
		reader.stop();
	});
}
