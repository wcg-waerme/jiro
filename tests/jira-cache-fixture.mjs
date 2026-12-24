import { JiraCache } from '../src/lib/server/jira-cache.ts';

export const authority = {
	origin: 'https://app.example.org', client: 'app', account: 'one', session: 'session-a',
	site: 'https://example.atlassian.net', version: 1, until: Date.now() + 3_600_000, active: () => true
};
export function call(path = 'api/2/field', { method = 'GET', query = '', auth = {}, headers = {}, body } = {}) {
	const grant = { ...authority, ...auth };
	const url = 'https://api.atlassian.com/ex/jira/cloud/rest/' + path + query;
	const request = new Request(url, { method, headers: {
		'X-Jiro-Session': grant.session, 'X-Jiro-Catalog': '1', 'Content-Type': 'application/json', ...headers
	} });
	return { request, path, url, auth: grant, body: body && new TextEncoder().encode(body).buffer };
}
export const create = (options = {}) => new JiraCache({ JIRO_JIRA_CACHE_MIB: '1', ...options });
