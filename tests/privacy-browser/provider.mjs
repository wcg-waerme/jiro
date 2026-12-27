// Adapt the existing in-memory Jira to loopback HTTP. Playwright's route interception
// would miss the worker's requests and disable the browser HTTP cache.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeJira } from '../e2e/jira.ts';

export const probe = '/api/jira/demo.atlassian.net/api/3/attachment/content/probe';
export const site = 'https://demo.atlassian.net';
const latency = 50;
export async function serve(handler, minimize) {
	const routes = new Map();
	const jira = await fakeJira({ route: (path, fn) => routes.set(path, fn) });
	for (let n = 6; n <= 50; n++) jira.issues.push({
		...structuredClone(jira.issues[3]), id: String(1000 + n), key: 'DEMO-' + n
	});
	const state = { minimize, offline: false, calls: [], jira };
	let busy = 0;
	let last = 0;
	async function api(req, res, url) {
		const path = url.pathname;
		const send = ({ status = 200, json, body, contentType = 'application/json' }) => {
			res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
			res.end(body ?? JSON.stringify(json));
		};
		const data = [];
		for await (const chunk of req) data.push(chunk);
		const payload = Buffer.concat(data).toString();
		const input = () => payload ? JSON.parse(payload) : null;
		await sleep(latency);
		if (state.blockSearch && path.endsWith('/search/jql')) return send({ status: 503, json: {} });
		if (state.deny && path.endsWith('/api/3/issue/' + state.deny.key)) {
			const { status, arrived, release } = state.deny;
			arrived.resolve();
			await release.promise;
			return send({ status, json: {} });
		}
		if (path === probe) return send({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />' });
		if (path === '/api/privacy') {
			if (state.holdPolicy) await state.holdPolicy;
			return send({ json: { minimize: state.minimize } });
		}
		if (path === '/api/oauth/finish') return send({ json: {
			site, kind: 'cloud', user: { id: 'me', name: '' }, oauth: true, sessionId: jira.sessionId
		} });
		if (path === '/api/oauth') return send({ json: { site, required: true } });
		if (path === '/api/team-views') return send({ json: [] });
		const route = routes.get('**/api/' + path.split('/')[2] + '/**');
		if (!route) return send({ status: 404, json: {} });
		await route({
			request: () => ({ url: () => url.href, method: () => req.method, headers: () => req.headers,
				postData: () => payload, postDataJSON: input }),
			abort: () => res.destroy(),
			fulfill: (result) => {
				// Respect light delta queries when comparing response sizes.
				if (path.endsWith('/search/jql') && result.json?.issues && input()?.fields) {
					const fields = new Set(input().fields);
					result.json.issues = result.json.issues.map(({ id, key, fields: source }) => ({
						id, key, fields: Object.fromEntries(Object.entries(source).filter(([f]) => fields.has(f)))
					}));
				}
				// Apply the same field projection to detail reads on both revisions.
				const requested = url.searchParams.get('fields');
				if (requested && requested !== '*all' && result.json?.fields && /\/issue\/[^/]+$/.test(path)) {
					const fields = new Set(requested.split(','));
					result.json = { ...result.json, fields: Object.fromEntries(
						Object.entries(result.json.fields).filter(([f]) => fields.has(f))
					) };
				}
				send(result);
			}
		});
	}
	function serveRequest(req, res) {
		if (state.offline) return res.destroy();
		const start = performance.now();
		const url = new URL(req.url, 'http://127.0.0.1');
		const path = url.pathname;
		// Record only counts, sizes and timing. Never retain a URL, query,
		// header value, body or identifier in a measurement.
		const call = {
			jira: path.startsWith('/api/jira/'), issue: /\/issue\/[^/]+$/.test(path),
			policy: path === '/api/privacy', identity: path.endsWith('/api/2/myself'),
			workerImage: path === probe && req.headers['x-jiro-content'] === 'images', bytes: 0
		};
		res.once('finish', () => { call.ms = performance.now() - start; });
		state.calls.push(call);
		busy++;
		res.on('close', () => { busy--; last = performance.now(); });
		for (const op of ['write', 'end']) {
			const original = res[op];
			res[op] = function (chunk, ...rest) {
				if (chunk && typeof chunk !== 'function') call.bytes += Buffer.byteLength(chunk);
				return original.call(this, chunk, ...rest);
			};
		}
		if (path.startsWith('/api/')) return void api(req, res, url).catch(() => {
			state.failed = true;
			res.destroy();
		});
		handler(req, res);
	}
	const servers = [];
	async function listen() {
		const server = createServer(serveRequest);
		servers.push(server);
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		return 'http://127.0.0.1:' + server.address().port;
	}
	return Object.assign(state, {
		baseURL: await listen(), listen,
		async settle(quietMs = 200) {
			const start = performance.now();
			do {
				await sleep(40);
				if (performance.now() - start > 10000) throw new Error('Network never settled');
			} while (busy || performance.now() - Math.max(start, last) < quietMs);
			if (state.failed) throw new Error('Fake Jira fixture failed');
		},
		close() {
			for (const server of servers) {
				server.close();
				server.closeAllConnections();
			}
		}
	});
}
