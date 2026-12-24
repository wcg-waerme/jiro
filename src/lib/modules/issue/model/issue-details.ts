import { api, FIELDS, JiraError, type Issue } from '#lib/shared/jira/api.ts';
import { issueDetailQuery } from '#lib/shared/jira/issue-access.ts';

// The list already supplies team, sprint and reviewer fields. Delay rich detail,
// attachments and field metadata until an interactive open. Refresh an existing
// detail in full so a background sync cannot blank the active editor.
export async function primaryIssue(path: string, inbox: boolean, previous: Issue | undefined, current: () => boolean) {
	const detail = path + issueDetailQuery;
	if (!inbox) return api('GET', detail, undefined, { content: 'issues' });
	const opened = previous && (previous.description !== undefined || previous.props || previous.attachments);
	const query = opened ? detail + ',changelog' : path + '?fields=' + [...FIELDS, 'comment'].join(',') + '&expand=changelog';
	try {
		return await api('GET', query);
	} catch (e) {
		// Some sites reject combined expansions. Never retry a denial.
		if (!current() || !(e instanceof JiraError && e.status === 400)) throw e;
		return api('GET', detail);
	}
}

type Log = { histories: { id: string }[]; startAt?: number; total?: number; isLast?: boolean };
export function truncated(log: Log | undefined) {
	return !!log && (log.isLast === false || (log.startAt ?? 0) > 0 || (log.total ?? 0) > log.histories.length);
}

// Cloud's expansion can be a newest-first slice. The dedicated endpoint pages
// from the oldest, so an offset into the expansion could skip or repeat events.
// Never follow a server-supplied URL or keep a partially scanned timeline as complete.
export async function completeHistory(path: string, log: Log | undefined, current: () => boolean) {
	if (!truncated(log)) return log;
	const histories: Log['histories'] = [];
	const ids = new Set<string>();
	let expected: number | undefined;
	while (current()) {
		const offset = histories.length;
		const page = await api('GET', path + '/changelog?startAt=' + offset + '&maxResults=100');
		if (!current()) return;
		if (page?.startAt !== offset || !Array.isArray(page.values) || !Number.isSafeInteger(page.total) ||
			(expected !== undefined && expected !== page.total) || page.total < offset + page.values.length)
			throw new Error('Invalid issue history page.');
		expected = page.total;
		for (const change of page.values) {
			if (!change?.id || ids.has(String(change.id))) throw new Error('Invalid issue history ID.');
			ids.add(String(change.id));
			histories.push(change);
		}
		if (histories.length === expected && page.isLast !== false) return { histories };
		if (!page.values.length || page.isLast === true || histories.length >= page.total)
			throw new Error('Incomplete issue history.');
	}
}
