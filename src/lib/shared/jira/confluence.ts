import type { Adf } from './adf.ts';

export type ConfluencePreview = { id: string; title: string; excerpt: string };
export type DocumentSummary = { id: string; title: string; spaceId: string; updated?: string; parentId?: string };
export type DocumentPage = { items: DocumentSummary[]; next?: string };
export type DocumentDetail = DocumentSummary & { body: Adf; partial: boolean };

export const pageId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id);

// The original anchor still points at Jira's full link. Only the numeric page ID
// of a recognized link on this account's site is eligible for a preview.
export function confluencePageId(url: URL | null, site: string) {
	if (!url || url.protocol !== 'https:' || url.origin !== site || url.username || url.password) return;
	if (url.pathname === '/wiki/pages/viewpage.action') {
		const ids = url.searchParams.getAll('pageId');
		if (ids.length === 1 && pageId(ids[0])) return ids[0];
		return;
	}
	const id = /^\/wiki\/spaces\/[a-zA-Z0-9_~:-]+\/pages\/(\d+)(?:\/[^/]*)?$/.exec(url.pathname)?.[1];
	if (pageId(id)) return id;
}

// The reader shows the current page. Leave anchors, specific comments,
// versions and other navigation parameters to the original destination.
export function readerTarget(url: URL | null, site: string) {
	if (!url || url.hash) return;
	for (const key of url.searchParams.keys()) {
		if (key === 'src' || (key === 'pageId' && url.pathname === '/wiki/pages/viewpage.action')) continue;
		return;
	}
	return confluencePageId(url, site);
}
