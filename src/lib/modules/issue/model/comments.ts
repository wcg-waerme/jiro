import { api, normalizeComment, type Change, type Comment } from '#lib/shared/jira/api.ts';

/** Search can omit parentId (JRACLOUD-99839), and issue details can contain just one page.
 * Also used newest-first to reconcile a lost write. Never treat a partial scan as a negative. */
export async function* commentPages(path: string, current: () => boolean, newest = false, ordinary = false) {
	const ids = new Set<string>();
	const size = newest ? 50 : 100;
	while (current()) {
		const offset = ids.size;
		const page = await api('GET', `${path}?orderBy=${newest ? '-created' : 'created'}&maxResults=${size}&startAt=${offset}`,
			undefined, ordinary && !newest ? { content: 'comments' } : undefined);
		if (!current()) return;
		if (!Array.isArray(page?.comments) || (page.startAt != null && page.startAt !== offset)) throw new Error('Invalid comment page');
		for (const c of page.comments) {
			if (!c?.id || ids.has(String(c.id))) throw new Error('Invalid comment ID');
			ids.add(String(c.id));
		}
		yield page.comments;
		if (page.total == null) {
			if (page.comments.length < (page.maxResults ?? size)) return;
			throw new Error('Missing comment count');
		}
		if (!Number.isSafeInteger(page.total) || page.total < ids.size) throw new Error('Invalid comment count');
		if (ids.size === page.total) return;
		if (!page.comments.length) throw new Error('Incomplete comment page');
	}
}

export async function cloudComments(path: string, current: () => boolean, embedded: Comment[], ordinary = false) {
	const byId = new Map(embedded.map((c) => [c.id, c]));
	const result: Comment[] = [];
	for await (const page of commentPages(path, current, false, ordinary)) {
		for (const raw of page) {
			const c = normalizeComment(raw);
			// Some proxies return only the relationship and author. Keep the issue's rich text.
			const fallback = byId.get(c.id);
			c.body ??= fallback?.body ?? null;
			c.author ??= fallback?.author ?? null;
			c.created ||= fallback?.created ?? '';
			if (!c.created) throw new Error('Incomplete comment');
			if (fallback?.jsdPublic === false) c.jsdPublic = false;
			if (fallback?.restricted) c.restricted = true;
			result.push(c);
		}
	}
	return result;
}

type Entry = { comment?: Comment; root?: Comment; change?: Change; time: number };

/** Comments keeps each conversation together, oldest reply first. Activity is a timeline.
 * Show missing and cyclic references in place, without inventing a reply target. */
export function commentFeed(comments: Comment[], newest: boolean, history?: Change[]) {
	const byId = new Map(comments.map((c) => [c.id, c]));
	const roots = new Map<string, Comment | undefined>();
	function root(c: Comment) {
		const visited = new Set<string>();
		let next: Comment | undefined = c;
		while (next?.parentId) {
			if (roots.has(next.id)) {
				next = roots.get(next.id);
				break;
			}
			if (visited.has(next.id)) {
				next = undefined;
				break;
			}
			visited.add(next.id);
			next = byId.get(next.parentId);
		}
		for (const id of visited) roots.set(id, next);
		return next;
	}
	const entries: Entry[] = [];
	const replies = new Map<string, Entry[]>();
	for (const comment of comments) {
		const parent = root(comment);
		const entry = { comment, root: parent, time: Date.parse(comment.created) };
		if (!history && parent && parent !== comment) {
			if (!replies.has(parent.id)) replies.set(parent.id, []);
			replies.get(parent.id)!.push(entry);
		} else entries.push(entry);
	}
	for (const change of history ?? []) entries.push({ change, time: Date.parse(change.created) });
	entries.sort((a, b) => newest ? b.time - a.time : a.time - b.time);
	if (!replies.size) return entries;
	for (const group of replies.values()) group.sort((a, b) => a.time - b.time);
	return entries.flatMap((e) => [e, ...(replies.get(e.comment!.id) ?? [])]);
}
