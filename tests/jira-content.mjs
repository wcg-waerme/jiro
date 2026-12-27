// Imported by jira-cache.mjs. No live credentials or external data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { issueDetailQuery } from '../src/lib/shared/jira/issue-access.ts';
import { authority, call, create } from './jira-cache-fixture.mjs';

const contentConfig = { JIRO_JIRA_CONTENT_CACHE: 'issues,lists,comments,profiles,images', JIRO_PRIVACY_INVENTORY: '1' };
const content = (config = {}) => create({ ...contentConfig, ...config });
const bound = { id: authority.client, site: authority.site };
const author = { accountId: 'reader', emailAddress: 'person@example.invalid', accountType: 'atlassian',
	displayName: 'Reader', avatarUrls: { '48x48': 'avatar' } };
const issue = { key: 'ABC-1', fields: { summary: 'Test', security: null, issuerestriction: { shouldDisplay: false, issuerestrictions: {} },
	project: { projectTypeKey: 'software' }, assignee: author } };
const comment = { id: '42', author, body: { type: 'doc', content: [{ type: 'mention', attrs: { id: 'second' } }] } };
const list = { jql: 'summary ~ "a+b & c"', maxResults: 100, fields: ['summary', 'project'], nextPageToken: '+ab/c==' };
const tag = '"version-a"';
const match = (headers = {}) => new Response(null, { status: 304, headers: { etag: tag, ...headers } });
const jsonContent = (data, headers = {}) => Response.json(data, { headers: { etag: tag, ...headers } });
const paths = { issues: 'api/3/issue/ABC-1', lists: 'api/2/search/jql', comments: 'api/3/issue/ABC-1/comment',
	profiles: 'api/3/user/search', images: 'api/3/attachment/thumbnail/52' };
function contentCall(category, options = {}) {
	const headers = category === 'images' ? { 'sec-fetch-dest': 'image' } : { 'x-jiro-content': category };
	const req = call(paths[category], { ...category === 'issues' && { query: issueDetailQuery },
		...category === 'lists' && { method: 'POST', body: JSON.stringify(list) },
		...options, headers: { ...headers, ...options.headers } });
	if (category === 'images') req.request.headers.delete('X-Jiro-Session');
	return req;
}
const picture = (headers = {}) => new Response(new Uint8Array([0x89, 80, 78, 71, 0, 0xff]), {
	headers: { etag: tag, 'content-type': 'image/png', 'content-disposition': 'inline; filename="demo.png"', ...headers }
});

for (const [category, ttl, reply] of [
	['issues', 15, () => jsonContent(issue)],
	['lists', 30, () => jsonContent({ issues: [issue], isLast: true })],
	['comments', 15, () => jsonContent({ comments: [comment] })],
	['profiles', 60, () => jsonContent([author])],
	['images', 30, () => picture()]
]) test(category + ' requires fresh authorization and a matching validator, with non-sliding expiry', async t => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
	const cache = content();
	const withParent = category === 'comments';
	if (withParent) await cache.run(contentCall('issues'), () => jsonContent(issue));
	const request = contentCall(category);
	const validators = [];
	const read = () => cache.run(request, (validator, get) => {
		validators.push(validator);
		if (category === 'lists') {
			const q = new URL(get).searchParams;
			assert.equal(q.get('jql'), list.jql);
			assert.equal(q.get('nextPageToken'), list.nextPageToken);
			assert.equal(q.get('fields'), 'summary,project,security,issuerestriction');
		} else assert.equal(get, undefined);
		return validator ? match() : reply();
	});
	const cold = await read();
	const bytes = await cold.bytes();
	assert.equal(cache.stats().entries, withParent ? 2 : 1);
	if (category !== 'images') {
		assert.doesNotMatch(new TextDecoder().decode(bytes), /emailAddress|person@/);
		assert.equal(cache.people(bound).get('reader'), now);
		if (category === 'comments') assert.equal(cache.people(bound).get('second'), now);
	} else {
		assert.equal(cold.headers.get('content-type'), 'image/png');
		assert.deepEqual(bytes, await picture().bytes());
		assert.equal(cache.people(bound).size, 0);
	}
	assert.equal(cache.people({ ...bound, site: 'other' }).size, 0);
	assert.equal(cache.people({ ...bound, id: 'other' }).size, 0);
	t.mock.timers.tick(ttl * 1000 - 1);
	assert.deepEqual(await (await read()).bytes(), bytes);
	assert.equal(cache.stats().hits, 1);
	if (category !== 'images') assert.equal(cache.oldest(bound, 'reader'), now);
	t.mock.timers.tick(1);
	assert.equal(cache.stats().entries, 0);
	assert.equal(cache.people(bound).size, 0);
	await read();
	assert.deepEqual(validators, [undefined, tag, undefined]);
	const denied = await cache.run(request, () => new Response(null, { status: 403 }));
	assert.equal(denied.status, 403);
	assert.equal(cache.stats().entries, 0);
});

test('ambiguous restrictions disqualify an issue and the entire page without hiding live data', async () => {
	const cache = content();
	for (const issuerestriction of [undefined, null, {}, { shouldDisplay: false }, { issuerestrictions: {} },
		{ shouldDisplay: false, issuerestrictions: [] }, { shouldDisplay: false, issuerestrictions: null },
		{ shouldDisplay: false, issuerestrictions: {}, unknown: true }]) {
		const row = { ...issue, fields: { ...issue.fields, issuerestriction } };
		for (const [category, body] of [['issues', row], ['lists', { issues: [issue, row] }]]) {
			const res = await cache.run(contentCall(category), () => jsonContent(body));
			assert.deepEqual(await res.json(), JSON.parse(JSON.stringify(body)));
			assert.equal(cache.stats().entries, 0);
		}
	}
});

test('no content retention without both opt-ins, with unsupported shapes or visibility restrictions', async () => {
	for (const config of [{ JIRO_PRIVACY_INVENTORY: '0' }, { JIRO_JIRA_CONTENT_CACHE: 'issues,typo' },
		{ JIRO_PRIVACY_REPORTING: '1' }, { JIRO_JIRA_CONTENT_CACHE: 'lists' }, { JIRO_JIRA_CACHE_SECONDS: '0' }]) {
		const cache = content(config);
		await cache.run(contentCall('issues'), () => jsonContent(issue));
		assert.equal(cache.stats().entries, 0);
	}
	const cache = content();
	const service = { ...issue, fields: { ...issue.fields, project: { projectTypeKey: 'service_desk' } } };
	const restricted = { ...issue, fields: { ...issue.fields, security: { id: '2' } } };
	for (const [category, payload] of [
		['issues', restricted], ['issues', service],
		['issues', { ...issue, fields: { ...issue.fields, issuerestriction: { shouldDisplay: true } } }],
		['issues', { ...issue, fields: { ...issue.fields, issuerestriction: { issuerestrictions: { user: [] } } } }],
		['issues', { ...issue, fields: { summary: 'no security field', project: issue.fields.project } }], ['issues', { fields: { summary: 'unknown' } }],
		['lists', { issues: [{ ...issue, fields: { ...issue.fields, issuerestriction: { shouldDisplay: true } } }] }],
		['lists', { issues: [issue, restricted] }], ['lists', { issues: [service] }],
		['issues', { ...issue, fields: { ...issue.fields, comment: { comments: [{ ...comment, jsdPublic: false }] } } }],
		['comments', { comments: [{ ...comment, visibility: { type: 'role' } }] }],
		['comments', { comments: [{ ...comment, jsdPublic: true }] }],
		['comments', { comments: [{ ...comment, author: { accountId: 'unknown' } }] }],
		['profiles', [{ displayName: 'A' }]], ['profiles', [{ ...author, accountId: 'unknown' }]]
	]) {
		const res = await cache.run(contentCall(category), () => jsonContent(payload));
		assert.deepEqual(await res.json(), payload);
		assert.equal(cache.stats().entries, 0);
	}
	for (const headers of [{ etag: '' }, { etag: 'W/"weak"' }, { 'cache-control': 'no-store' },
		{ 'cache-control': 'no-transform' }, { vary: '*' }, { location: 'https://example.invalid/' }]) {
		await cache.run(contentCall('issues'), () => jsonContent(issue, headers));
		assert.equal(cache.stats().entries, 0);
	}
	for (const path of ['api/3/myself', 'api/3/user', 'api/3/issue/ABC-1/comment', 'servicedeskapi/request/ABC-1/comment']) {
		await cache.run(call(path), () => jsonContent({ comments: [comment] }));
		assert.equal(cache.stats().entries, 0);
	}
});

test('JQL POST is the direct fallback for incompatible GETs and never carries GET validators', async () => {
	const cache = content();
	for (const payload of [{ ...list, extra: true }, { ...list, jql: 'x'.repeat(2200) }, { ...list, fields: ['updated'] }]) {
		await cache.run(contentCall('lists', { body: JSON.stringify(payload) }), (etag, get) => {
			assert.equal(get, undefined);
			assert.equal(etag, undefined);
			return jsonContent({ issues: [issue] });
		});
	}
	const methods = [];
	const result = await cache.run(contentCall('lists'), (etag, get) => {
		methods.push(get ? 'GET' : 'POST');
		return get ? new Response(null, { status: 414 }) : jsonContent({ issues: [issue] });
	});
	assert.deepEqual(methods, ['GET', 'POST']);
	assert.equal((await result.json()).issues.length, 1);
	assert.equal(cache.stats().entries, 0);
});

test('image retries, probes, downloads, redirects and partial or active content stay live', async () => {
	const cache = content();
	for (const headers of [{ 'sec-fetch-dest': 'document' }, { range: 'bytes=1-2' }, { 'x-jiro-media-id': '1' },
		{ 'cache-control': 'no-store' }]) {
		await cache.run(contentCall('images', { headers }), () => picture());
		assert.equal(cache.stats().entries, 0);
	}
	for (const response of [picture({ 'content-type': 'image/svg+xml' }), picture({ 'content-disposition': 'attachment' }),
		Response.redirect('https://example.invalid/signed'), picture({ 'content-range': 'bytes 1-3/200' })]) {
		await cache.run(contentCall('images'), () => response);
		assert.equal(cache.stats().entries, 0);
	}
	const req = contentCall('images', { headers: { 'cache-control': 'no-cache', pragma: 'no-cache' } });
	await cache.run(req, () => picture());
	assert.equal(cache.stats().entries, 1);
	const retry = contentCall('images', { query: '?jiro-retry=1' });
	retry.url = req.url; // proxy strips the local retry flag
	await cache.run(retry, etag => { assert.equal(etag, undefined); return picture(); });
	assert.equal(cache.stats().entries, 0);
});

test('bad validators, updates, writes and logout never revive earlier content', async () => {
	const cache = content();
	const req = contentCall('issues');
	for (const headers of [{ etag: '"other"' }, { etag: '' }, { 'cache-control': 'no-store' },
		{ 'cache-control': 'no-transform' }, { location: 'https://example.invalid/' }]) {
		await cache.run(req, () => jsonContent(issue));
		const result = await cache.run(req, validator => validator ? match(headers) : Response.json({ fresh: true }));
		assert.deepEqual(await result.json(), { fresh: true });
		assert.equal(cache.stats().entries, 0);
	}
	await cache.run(req, () => jsonContent(issue));
	const after = await cache.run(req, () => jsonContent({ ...issue, key: 'ABC-2' }, { etag: '"other"' }));
	assert.equal((await after.json()).key, 'ABC-2');
	await cache.run(contentCall('issues', { auth: { session: 'other' } }), etag => {
		assert.equal(etag, undefined);
		return jsonContent(issue);
	});
	cache.clear('other');
	assert.equal(cache.stats().entries, 1);
	await cache.run(call('api/3/issue/ABC-1', { method: 'PUT' }), () => new Response(null, { status: 204 }));
	assert.equal(cache.people(bound).size, 0);
	await cache.run(req, () => jsonContent(issue));
	const pending = Promise.withResolvers();
	const started = Promise.withResolvers();
	req.auth.active = () => false;
	const late = cache.run(req, () => { started.resolve(); return pending.promise; });
	await started.promise;
	cache.clear(req.auth.session);
	pending.resolve(match());
	assert.equal((await late).status, 401);
	assert.equal(cache.stats().entries, 0);
});

test('embedded comments need opt-in and separate pages are bound to an eligible live detail', async () => {
	const detail = contentCall('issues'), page = contentCall('comments');
	const embedded = { ...issue, fields: { ...issue.fields, comment: { comments: [comment] } } };
	const disabled = content({ JIRO_JIRA_CONTENT_CACHE: 'issues' });
	assert.deepEqual(await (await disabled.run(detail, () => jsonContent(embedded))).json(), embedded);
	assert.equal(disabled.stats().entries, 0);
	const cache = content();
	const comments = () => jsonContent({ comments: [comment] });
	await cache.run(page, comments);
	assert.equal(cache.stats().entries, 0);
	await cache.run(detail, () => jsonContent(embedded));
	assert.equal(cache.stats().entries, 1);
	await cache.run(contentCall('comments', { auth: { session: 'other' } }), comments);
	assert.equal(cache.stats().entries, 1);
	for (const bad of [{ ...comment, visibility: {} }, { ...comment, jsdPublic: false },
		{ ...comment, body: { type: 'mention', attrs: { id: 'all', userType: 'SPECIAL' } } },
		{ ...comment, body: { type: 'mention', attrs: { id: 'bot', adf: { attrs: { userType: 'APP' } } } } },
		{ ...comment, body: { type: 'mention', attrs: { id: 'user', accessLevel: 'new' } } }]) {
		await cache.run(page, () => jsonContent({ comments: [bad] }));
		assert.equal(cache.stats().entries, 1);
	}
	await cache.run(page, comments);
	assert.equal(cache.stats().entries, 2);
	await cache.run(detail, () => match());
	assert.equal(cache.stats().entries, 2);
	await cache.run(detail, () => jsonContent({ ...issue, fields: { ...issue.fields, security: { id: 'level' } } }));
	assert.equal(cache.stats().entries, 0);
	await cache.run(page, comments);
	assert.equal(cache.stats().entries, 0);
});

test('WebKit worker can preserve the image destination for the authenticated attachment path', async () => {
	const cache = content();
	const req = contentCall('images', { headers: { 'sec-fetch-dest': 'empty', 'x-jiro-content': 'images', 'cache-control': 'no-cache' } });
	await cache.run(req, () => picture());
	assert.equal(cache.stats().entries, 1);
});

test('expired detail also expires later comment pages while a directory copy still counts', async t => {
	const now = Date.now();
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now });
	const cache = content();
	await cache.run(contentCall('issues'), () => jsonContent(issue));
	t.mock.timers.tick(5000);
	await cache.run(contentCall('comments'), () => jsonContent({ comments: [comment] }));
	await cache.run(contentCall('profiles'), () => jsonContent([author]));
	assert.equal(cache.stats().entries, 3);
	assert.equal(cache.oldest(bound, 'reader'), now);
	t.mock.timers.tick(10_000);
	assert.equal(cache.stats().entries, 1);
	assert.equal(cache.oldest(bound, 'reader'), now + 5000);
	assert.equal(cache.oldest(bound, 'second'), undefined);
});
