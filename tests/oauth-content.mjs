// Reuse the OAuth fixture in a fresh process with inventory and RAM retention enabled.
import assert from 'node:assert/strict';
import { issueDetailQuery } from '../src/lib/shared/jira/issue-access.ts';

export async function checkContent({ login, request, site, host, provider }) {
	const session = await login('reader');
	const base = 'jira/' + host + '/';
	const author = { displayName: 'Reader', accountId: 'reader', emailAddress: 'omitted@example.invalid', accountType: 'atlassian' };
	const issue = { key: 'ABC-1', fields: { security: null, issuerestriction: { shouldDisplay: false, issuerestrictions: {} },
		project: { projectTypeKey: 'software' }, assignee: author, summary: 'Example' } };
	const list = { jql: 'summary ~ "a+b & c"', fields: ['project', 'summary'], maxResults: 100 };
	const examples = [
		['issues', 'api/3/issue/ABC-1', issue],
		['lists', 'api/2/search/jql', { issues: [issue], isLast: true }],
		['comments', 'api/3/issue/ABC-1/comment', { comments: [{ id: '1', author, body: 'Example' }] }],
		['profiles', 'api/3/user/search', [author]],
		['images', 'api/3/attachment/content/42', new Uint8Array(80 * 1024).fill(42)]
	];
	let coldBytes = 0, hits = 0, reads = 0;
	for (const [kind, path, data] of examples) {
		const image = kind === 'images', search = kind === 'lists';
		const get = () => request(base + path + (kind === 'issues' ? issueDetailQuery : ''), search ? 'POST' : 'GET', search ? list : undefined,
			image ? { cookie: session.cookie, 'sec-fetch-dest': 'image', 'cache-control': 'no-cache', pragma: 'no-cache' } :
				{ ...session, 'x-jiro-content': kind });
		// Denials flush the entire session. Re-prime the parent for the
		// separate comment-page test after the previous isolated case.
		if (kind === 'comments') {
			provider(() => Response.json(issue, { headers: { etag: '"parent"' } }));
			await request(base + examples[0][1] + issueDetailQuery, 'GET', undefined, { ...session, 'x-jiro-content': 'issues' });
		}
		let denied = false;
		provider((route, init, who, url) => {
			assert.equal(route, path);
			assert.equal(who, 'reader');
			assert.equal(init.method, 'GET');
			assert.equal(init.body, undefined);
			if (search) assert.equal(url.searchParams.get('jql'), list.jql);
			if (image) assert.equal(url.searchParams.get('redirect'), 'false');
			const headers = { etag: '"' + kind + '"' };
			const validator = new Headers(init.headers).get('if-none-match');
			reads++;
			if (denied) return new Response(null, { status: 403 });
			if (validator) {
				assert.equal(validator, headers.etag);
				hits++;
				return new Response(null, { headers, status: 304 });
			}
			const body = image ? data : JSON.stringify(data);
			coldBytes += Buffer.byteLength(body);
			return new Response(body, { headers: { ...headers, 'content-type': image ? 'image/png' : 'application/json' } });
		});
		const cold = await get();
		assert.equal(cold.status, 200, kind);
		assert.equal(cold.headers.get('cache-control'), 'no-store');
		const bytes = await cold.bytes();
		if (image) assert.deepEqual(bytes, data);
		else assert.doesNotMatch(new TextDecoder().decode(bytes), /emailAddress|omitted@/);
		const warm = await get();
		assert.equal(warm.status, 200);
		assert.equal(warm.headers.get('cache-control'), 'no-store');
		assert.deepEqual(await warm.bytes(), bytes);
		denied = true;
		assert.equal((await get()).status, 403);
	}
	assert.equal(reads, 3 * examples.length);
	assert.equal(hits, examples.length);
	let fallback = 0;
	provider((path, init) => {
		if (init.method === 'GET') return new Response(null, { status: 405 });
		assert.equal(init.method, 'POST');
		assert.deepEqual(JSON.parse(new TextDecoder().decode(init.body)), list);
		fallback++;
		return Response.json({ issues: [] });
	});
	const query = base + 'api/2/search/jql';
	assert.equal((await request(query, 'POST', list, { ...session, 'x-jiro-content': 'lists' })).status, 200);
	assert.equal(fallback, 1);
	await request('logout', 'POST', { site, sessionId: session['x-jiro-session'] }, session);
	assert.equal((await request(query, 'POST', list, session)).status, 401);
	console.log('Synthetic OAuth reads: %d body bytes cold, %d authenticated 304s without bodies. Denials and POST fallback verified.', coldBytes, hits);
}
