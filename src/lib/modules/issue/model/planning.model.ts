import { api, type Issue } from '#lib/shared/jira/api.ts';
import { planningOf, planningPage, planningQuery, type LinkedWork, type PlanningLink } from '#lib/shared/jira/planning.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { issues, readGuard } from './issue-reads.ts';
import { sameSession } from './service-request.ts';

export type WorkPage = { rows: LinkedWork[]; more?: boolean; loading?: boolean; unavailable?: boolean };

// One reader per expanded link. Close and discard everything on a session
// change, an access fence or a denied follow-up page, including earlier rows.
export function linkedWork(issue: Issue, target: PlanningLink, update: (page: WorkPage) => void, depth = 1) {
	const owner = me.get();
	const valid = readGuard();
	const links = planningOf(issue);
	const projects = links.filter(link => link.kind === 'project').map(link => link.field);
	const rows = new Map<string, LinkedWork>();
	const tokens = new Set<string>();
	let disposed = false, loading = false;
	let token: string | undefined;
	let pages = 0;
	const current = () => valid() && sameSession(owner) && owner.kind === 'cloud' && links.includes(target);

	function stop() {
		disposed = true;
		rows.clear();
		unlistenIssue();
		unlistenSession();
	}
	function unavailable() {
		if (disposed) return;
		stop();
		update({ rows: [], unavailable: true });
	}
	const check = () => { if (!current()) unavailable(); };
	const unlistenIssue = issues.listen(check);
	const unlistenSession = me.listen(check);

	async function load() {
		if (disposed || loading) return;
		if (!current()) return unavailable();
		loading = true;
		update({ rows: [...rows.values()], loading });
		try {
			// A refresh starts from a new cursor chain and rechecks just the pages
			// the user opened. Never reuse rows or tokens across access checks.
			do {
				const raw = await api('POST', 'api/2/search/jql', planningQuery(target, projects, token));
				if (disposed) return;
				if (!current()) return unavailable();
				const page = planningPage(raw, target, issue.key);
				if (page.next && tokens.has(page.next)) return unavailable();
				token = page.next;
				if (token) tokens.add(token);
				for (const item of page.rows) rows.set(item.issue.key, item);
				pages++;
			} while (token && pages < depth);
			update({ rows: [...rows.values()], more: !!token });
		} catch {
			unavailable();
		} finally {
			loading = false;
		}
	}
	void load();
	return {
		stop,
		get pages() { return loading ? Math.max(depth, pages + 1) : pages; },
		more: () => { if (token) void load(); }
	};
}
