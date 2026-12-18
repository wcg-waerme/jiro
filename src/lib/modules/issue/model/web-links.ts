import { api, JiraError } from '#lib/shared/jira/api.ts';
import { path } from './issue.model.ts';

export type WebLink = { id: string; url: string; title: string; managed: boolean };

// Jira may return application links as well as web links. Never render remote markup, icons or arbitrary protocols.
export function destination(value: string) {
	if (!/^(?:https?|linear|jira|confluence|slack|msteams):\/\//i.test(value) || /[\u0000-\u0020\\]/.test(value)) return null;
	try {
		const url = new URL(value);
		return url.host && !url.username && !url.password ? url : null;
	} catch {
		return null;
	}
}

const endpoint = (key: string) => path(key) + '/remotelink';

export async function webLinks(key: string): Promise<WebLink[]> {
	const links = await api('GET', endpoint(key));
	if (!Array.isArray(links)) throw new Error('Jira did not return this issue’s links.');
	return links.flatMap((l: any) => {
		const url = l?.object?.url;
		if (typeof url !== 'string' || !/^\d+$/.test(String(l.id))) return [];
		return [{ id: String(l.id), url, title: typeof l.object.title === 'string' && l.object.title || url,
			managed: !!(l.globalId || l.application?.type || l.application?.name || l.relationship || l.object.summary || l.object.status || l.object.icon?.url16x16) }];
	});
}

/** These changes require Jira's confirmation. Never queue a create, and never replace an integration's metadata. */
export async function writeLink(key: string, value: string, title: string, link?: WebLink) {
	const url = value.trim();
	if (!destination(url)) throw new Error('Enter a full web or supported app URL without credentials.');
	if (link?.managed) throw new Error('Edit this link in its source app.');
	try {
		const saved = await api(link ? 'PUT' : 'POST', endpoint(key) + (link ? '/' + encodeURIComponent(link.id) : ''),
			{ object: { url, title: title.trim() || url } });
		if (!link && !saved?.id) throw new Error();
	} catch (e) {
		if (e instanceof JiraError && e.status >= 400 && e.status < 500) throw e;
		throw new Error('Jira did not confirm the change. Reload the links before trying again.');
	}
}

export async function removeLink(key: string, link: WebLink) {
	if (link.managed) throw new Error('Remove this link in its source app.');
	await api('DELETE', endpoint(key) + '/' + encodeURIComponent(link.id));
}
