// A Jira Cloud in the test's memory, answering what the app asks through /api/jira/** and /api/login. Writes change it
// and are kept in `writes`; `refuse` makes the next ones fail the way Jira (or the read-only proxy) does.
import type { Page, Route } from '@playwright/test';

// the types' icons, as Jira gives a URL of each: tiny squares, no server needed
const TASK_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#4bade8"/></svg>')}`;
const BUG_ICON = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#e5493a"/></svg>')}`;

const ME = { accountId: 'me', displayName: 'Egor Tester' };
const ANN = { accountId: 'ann', displayName: 'Ann Lee' };
const STATUS = {
	open: { id: '1', name: 'Open', statusCategory: { key: 'new' } },
	dev: { id: '2', name: 'In Development', statusCategory: { key: 'indeterminate' } },
	done: { id: '3', name: 'Done', statusCategory: { key: 'done' } }
};
const PRIORITY = [
	{ id: '1', name: 'High' },
	{ id: '2', name: 'Normal' }
];
const TEAMS = [
	{ id: '10', value: 'Lyra' },
	{ id: '11', value: 'Orion' }
];
const doc = (text: string) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
type Comment = {
	id: string; author: typeof ME; body: ReturnType<typeof doc>; created: string;
	parentId?: string; visibility?: { type: string; value: string }; jsdPublic?: boolean;
	properties?: Array<{ key: string; value: { id: string } }>;
};

const issue = (n: number, summary: string, status: keyof typeof STATUS, assignee: typeof ME | null, extra: Record<string, unknown> = {}) => ({
	id: String(1000 + n),
	key: `DEMO-${n}`,
	fields: {
		summary,
		status: STATUS[status],
		issuetype: { id: '100', name: n % 2 ? 'Task' : 'Bug', hierarchyLevel: 0, iconUrl: n % 2 ? TASK_ICON : BUG_ICON },
		priority: PRIORITY[1],
		assignee,
		reporter: ANN,
		project: { key: 'DEMO', name: 'Demo project', projectTypeKey: 'software' },
		labels: n === 1 ? ['frontend'] : [],
		// as in Jira: updated is the latest of everything below
		created: '2026-11-30T10:00:00.000+0000',
		updated: `2026-12-0${n}T10:00:00.000+0000`,
		duedate: n === 2 ? '2026-12-01' : null,
		// the site's Start date: DEMO-2 runs Nov 25 to its due date
		customfield_3: n === 2 ? '2026-11-25' : null,
		resolutiondate: status === 'done' ? `2026-12-0${n}T10:00:00.000+0000` : null,
		description: doc(`Steps to reproduce ${summary}`),
		comment: { comments: (n === 1 ? [{ id: 'c1', author: ANN, body: doc('Looks good to me'), created: '2026-12-01T09:00:00.000+0000' }] : []) as Comment[] },
		attachment: [],
		subtasks: [],
		issuelinks: [] as any[],
		timetracking: {} as Record<string, number>,
		watches: { isWatching: false, watchCount: 0 },
		// the site's Sprint: none in one
		customfield_6: null as unknown,
		// the site's Reviewer: Ann reviews DEMO-3
		customfield_9: n === 3 ? ANN : null,
		customfield_1: n === 1 ? TEAMS[0] : null,
		customfield_2: n === 1 ? 'https://gitlab.example.com/acme/app/-/merge_requests/7' : n === 3 ? 'https://gitlab.example.com/acme/app/-/merge_requests/8' : null,
		...extra
	}
});

const LINK_TYPES = [{ id: '1', name: 'Blocks', outward: 'blocks', inward: 'is blocked by' }];

const NAMES = { customfield_1: 'Team', customfield_2: 'MR', summary: 'Summary', status: 'Status' };
const SCHEMA = { customfield_1: { type: 'option' }, customfield_2: { type: 'string' }, summary: { type: 'string' }, status: { type: 'status' } };
const EDITMETA = {
	fields: {
		summary: { name: 'Summary', schema: { type: 'string' } },
		assignee: { name: 'Assignee', schema: { type: 'user' } },
		priority: { name: 'Priority', schema: { type: 'priority' }, allowedValues: PRIORITY },
		labels: { name: 'Labels', schema: { type: 'array', items: 'string' } },
		customfield_1: { name: 'Team', schema: { type: 'option' }, allowedValues: TEAMS },
		customfield_2: { name: 'MR', schema: { type: 'string' } }
	}
};

export type Write = { method: string; path: string; body: any };

export async function fakeJira(page: Page) {
	const jira = {
		issues: [
			issue(1, 'Login button does nothing', 'open', ME),
			issue(2, 'Export report as CSV', 'open', ME, {
				attachment: ['before.png', 'after.png'].map((filename, n) => ({ id: `a${n}`, filename, mimeType: 'image/png', size: 2048, created: '2026-12-02T10:00:00.000+0000' }))
			}),
			issue(3, 'Dark theme flickers', 'dev', ANN),
			issue(4, 'Upgrade the build', 'dev', ME),
			issue(5, 'Old onboarding copy', 'done', ANN)
		],
		writes: [] as Write[],
		webLinks: {} as Record<string, Array<{ id: number; object: { title: string; url: string }; globalId?: string }>>,
		/** The answer to the next writes instead of doing them: Jira's own refusal, or the read-only proxy's. */
		refuse: null as { status: number; body: unknown } | null,
		/** Done's transition has a screen: Jira refuses it without a resolution. */
		resolve: false,
		/** No Jira: writes fail as the network does. */
		offline: false,
		/** Accept the next comment but disconnect before the browser gets the acknowledgement. */
		dropCommentResponse: false,
		holdCommentResponse: null as Promise<void> | null,
		ignoreCommentParent: false,
		commentPageSize: 100,
		/** The GitLab token is given: its MRs answer, their pipeline `pipeline`; a failed one's job is "unit tests". */
		gitlab: false,
		pipeline: 'failed',
		/** The fields pinned in Jira's issue view, per project key: its preference, a JSON list as text. */
		pinned: {} as Record<string, string[]>,
		/** Saving and favoriting a filter are independent in Jira. */
		favoriteFilters: new Set<string>(),
		createdFilterShares: undefined as { type: string }[] | undefined,
		sessionId: 'demo-login' as string | undefined,
		favoritePreferences: new Map<string, string>(),
		inboxPreferences: new Map<string, string>(),
		settings: new Map<string, string>(),
		settingsWrites: [] as Write[],
		filters: [] as Array<{ id: string; name: string; jql: string }>,
		/** A Scrum board on DEMO, when a test gives it one: its sprints, any state. */
		scrum: false,
		sprints: [] as Array<{ id: number; name: string; state: string; startDate?: string; endDate?: string }>
	};
	const inSprint = (keys: string[], sprint: unknown) => {
		for (const k of keys) Object.assign(find(k)!.fields, { customfield_6: sprint && [sprint], updated: new Date().toISOString() });
	};
	const find = (key: string) => jira.issues.find((i) => i.key === key);
	const json = (route: Route, data: unknown, status = 200) => route.fulfill({ status, json: data });

	// signs in to the site asked for: demo.atlassian.net has the issues, any other none
	await page.route('**/api/login', (route) => json(route, { user: { id: ME.accountId, name: ME.displayName }, sessionId: jira.sessionId, site: route.request().postDataJSON()?.site || 'https://demo.atlassian.net', kind: 'cloud' }));
	await page.route('**/api/logout', (route) => json(route, {}));
	// GitLab through Jiro's proxy: no token until one is given, then DEMO-1's MR with its pipeline
	await page.route('**/api/gitlab/**', (route) => {
		const req = route.request();
		if (req.url().endsWith('/api/gitlab/token')) return (jira.gitlab = true), json(route, {});
		if (!jira.gitlab) return json(route, { error: 'No GitLab token for gitlab.example.com', token: false }, 401);
		if (req.url().includes('/jobs')) return json(route, [{ name: 'unit tests', web_url: 'https://gitlab.example.com/acme/app/-/jobs/9' }]);
		return json(route, { state: 'opened', title: 'Fix login', references: { full: 'acme/app!1' }, created_at: '2026-01-01T00:00:00Z', changes_count: '2', head_pipeline: { id: 1, project_id: 3, status: jira.pipeline, web_url: 'https://gitlab.example.com/acme/app/-/pipelines/1' } });
	});

	await page.route('**/api/jira/**', async (route) => {
		const req = route.request();
		const url = new URL(req.url());
		const [, host, path] = url.pathname.match(/^\/api\/jira\/([^/]+)\/(.*)$/)!;
		const method = req.method();
		const body = method === 'GET' ? null : path === 'api/3/mypreferences' ? req.postData() : req.postDataJSON();
		// no Jira at all: reads and writes alike
		if (jira.offline) return route.abort('internetdisconnected');

		const remote = path.match(/^api\/2\/issue\/([A-Z]+-\d+)\/remotelink(?:\/(\d+))?$/);
		if (remote) {
			const [, key, id] = remote;
			const links = (jira.webLinks[key] ??= []);
			if (method === 'GET') return json(route, links);
			if (jira.refuse) return json(route, jira.refuse.body, jira.refuse.status);
			const index = links.findIndex((l) => String(l.id) === id);
			if (id && index === -1) return json(route, {}, 404);
			jira.writes.push({ method, path, body });
			if (method === 'DELETE') links.splice(index, 1);
			else if (method === 'PUT') links[index].object = body.object;
			else links.push({ id: 1 + Math.max(0, ...links.map((l) => l.id)), object: body.object });
			return json(route, { id: id ?? links.at(-1)?.id });
		}

		if (path === 'api/3/mypreferences') {
			const key = url.searchParams.get('key');
			const settings = key === 'jiro.settings.v1' || key?.startsWith('jiro.settings.v1.');
			const inbox = key === 'jiro.inbox.v1' || key?.startsWith('jiro.inbox.v1.');
			if (key && (settings || key === 'jiro.favorites.v1' || key.startsWith('jiro.favorites.v1.') || inbox)) {
				const slot = settings || key.startsWith('jiro.favorites.v1.') || key.startsWith('jiro.inbox.v1.') ? `${host}:${key}` : host;
				const preferences = settings ? jira.settings : inbox ? jira.inboxPreferences : jira.favoritePreferences;
				if (req.headers()['x-jiro-session'] !== jira.sessionId) return json(route, {}, 401);
				if (method === 'PUT') {
					if (jira.refuse) return json(route, jira.refuse.body, jira.refuse.status);
					const value = body;
					if (!req.headers()['content-type']?.startsWith('text/plain') || value.length > 255) return json(route, {}, 400);
					if (settings) jira.settingsWrites.push({ method, path: path + url.search, body: value });
					else jira.writes.push({ method, path, body: value });
					preferences.set(slot, value);
					return route.fulfill({ status: 204 });
				}
				if (method === 'DELETE') {
					if (settings && jira.refuse) return json(route, jira.refuse.body, jira.refuse.status);
					if (settings) jira.settingsWrites.push({ method, path: path + url.search, body });
					preferences.delete(slot);
					return route.fulfill({ status: 204 });
				}
				const saved = preferences.get(slot);
				return saved ? route.fulfill({ body: saved, contentType: 'text/plain' }) : json(route, {}, 404);
			}
			const pins = jira.pinned[url.searchParams.get('key')!.split('.').at(-1)!];
			return pins ? route.fulfill({ body: JSON.stringify(pins), contentType: 'text/plain' }) : json(route, { errorMessages: ['No preference'] }, 404);
		}

		if (/^api\/[23]\/search\/jql$/.test(path)) {
			if (host !== 'demo.atlassian.net') return json(route, { issues: [], isLast: true });
			const jql: string = body.jql;
			const sprint = jql.match(/^sprint = (\d+) AND statusCategory != Done$/);
			if (sprint) return json(route, { issues: jira.issues.filter(({ fields: f }) => f.status.statusCategory.key !== 'done' && (f.customfield_6 as Array<{ id: number }> | null)?.some((s) => s.id === +sprint[1])), isLast: true });
			// release 2.0 (fixVersion = 20) has DEMO-1 and DEMO-3
			const keys = jql.match(/^key in \((.*)\)$/)?.[1].split(',') ?? (jql.match(/^key = (\S+)/) ? [jql.split(' ')[2]] : jql.startsWith('fixVersion = ') ? (jql.startsWith('fixVersion = 20 ') ? ['DEMO-1', 'DEMO-3'] : []) : null);
			const text = jql.match(/^text ~ "(.*?)\*?"/)?.[1].toLowerCase();
			// Search's fields: status in ("A", "B") narrows what the rest found
			const statuses = jql.match(/status in \(([^)]*)\)/)?.[1].match(/"[^"]*"/g)?.map((s) => s.slice(1, -1));
			// Insights' searches: assignee = "id"
			const who = jql.includes('assignee in (currentUser())') ? ME.accountId : jql.match(/assignee = "([^"]*)"/)?.[1];
			const found = (keys ? jira.issues.filter((i) => keys.includes(i.key)) : text ? jira.issues.filter((i) => i.fields.summary.toLowerCase().includes(text)) : /^parent (=|in)/.test(jql) ? [] : jira.issues).filter(
				(i) => (!statuses || statuses.includes(i.fields.status.name)) && (!who || i.fields.assignee?.accountId === who)
			);
			return json(route, { issues: found, isLast: true });
		}
		if (method !== 'GET') {
			if (jira.refuse) return json(route, jira.refuse.body, jira.refuse.status);
			if (jira.resolve && path.endsWith('/transitions') && body.transition.id === STATUS.done.id && !body.fields?.resolution) return json(route, { errorMessages: [], errors: { resolution: 'Resolution is required' } }, 400);
			jira.writes.push({ method, path, body });
			const key = path.match(/issue\/([A-Z]+-\d+)/)?.[1];
			const i = key ? find(key) : undefined;
			if (i) i.fields.updated = new Date().toISOString();
			if (path === 'api/2/filter') {
				const f = { id: String(500 + jira.filters.length), name: body.name, jql: body.jql };
				jira.filters.push(f);
				if (body.favourite) jira.favoriteFilters.add(f.id);
				return json(route, { ...f, favourite: body.favourite, sharePermissions: jira.createdFilterShares ?? body.sharePermissions });
			}
			const edited = method === 'PUT' ? path.match(/^api\/2\/filter\/(\d+)$/)?.[1] : undefined;
			if (edited) {
				const f = jira.filters.find((x) => x.id === edited)!;
				f.jql = body.jql;
				return json(route, f);
			}
			// a rank: the issue goes just before or after the other, in the order every search answers in
			if (path === 'agile/1.0/issue/rank') {
				const moved = find(body.issues[0])!;
				jira.issues = jira.issues.filter((x) => x !== moved);
				const at = jira.issues.findIndex((x) => x.key === (body.rankBeforeIssue ?? body.rankAfterIssue));
				jira.issues.splice(body.rankBeforeIssue ? at : at + 1, 0, moved);
				return route.fulfill({ status: 204 });
			}
			// a sprint's issues, the backlog's; a sprint started, completed, made
			const into = path.match(/^agile\/1\.0\/sprint\/(\d+)\/issue$/)?.[1];
			if (into || path === 'agile/1.0/backlog/issue') return inSprint(body.issues, into && jira.sprints.find((x) => x.id === +into)), route.fulfill({ status: 204 });
			const sprint = path.match(/^agile\/1\.0\/sprint\/(\d+)$/)?.[1];
			if (sprint) return json(route, Object.assign(jira.sprints.find((x) => x.id === +sprint)!, body));
			if (path === 'agile/1.0/sprint') {
				const made = { id: jira.sprints.length + 1, name: body.name, state: 'future' };
				jira.sprints.push(made);
				return json(route, made, 201);
			}
			const star = path.match(/^api\/2\/filter\/(\d+)\/favourite$/)?.[1];
			if (star) {
				if (method === 'PUT') jira.favoriteFilters.add(star);
				else if (method === 'DELETE') jira.favoriteFilters.delete(star);
				return json(route, { id: star, favourite: jira.favoriteFilters.has(star) });
			}
			else if (path.endsWith('/transitions') && i) i.fields.status = Object.values(STATUS).find((s) => s.id === body.transition.id)!;
			else if (path.endsWith('/comment') && i) {
				const created: Comment = {
					id: `c${Date.now()}`, author: ME, body: body.body, properties: body.properties, created: new Date().toISOString(),
					...(body.parentId && !jira.ignoreCommentParent && { parentId: body.parentId })
				};
				i.fields.comment.comments.push(created);
				if (jira.holdCommentResponse) await jira.holdCommentResponse;
				if (jira.dropCommentResponse) {
					jira.dropCommentResponse = false;
					return route.abort('connectionreset');
				}
				return json(route, created, 201);
			}
			else if (path.endsWith('/worklog') && i) {
				const t = i.fields.timetracking;
				t.timeSpentSeconds = (t.timeSpentSeconds ?? 0) + body.timeSpentSeconds;
			} else if (path.endsWith('/watchers') && i) i.fields.watches = { isWatching: method === 'POST', watchCount: method === 'POST' ? 1 : 0 };
			else if (path === 'api/2/issueLink') {
				// as Jira: the inward issue shows the outward one by the outward words, and the other way round
				const [a, b] = [find(body.inwardIssue.key)!, find(body.outwardIssue.key)!];
				const type = LINK_TYPES.find((t) => t.id === body.type.id)!;
				const id = `l${Date.now()}`;
				a.fields.issuelinks.push({ id, type, outwardIssue: { key: b.key, fields: { summary: b.fields.summary, status: b.fields.status } } });
				b.fields.issuelinks.push({ id, type, inwardIssue: { key: a.key, fields: { summary: a.fields.summary, status: a.fields.status } } });
			} else if (path.startsWith('api/2/issueLink/')) {
				const id = path.split('/').at(-1);
				for (const x of jira.issues) x.fields.issuelinks = x.fields.issuelinks.filter((l) => l.id !== id);
			} else if (/\/comment\/[^/]+$/.test(path) && i) {
				const id = path.split('/').at(-1);
				const all = i.fields.comment.comments;
				if (method === 'DELETE') i.fields.comment.comments = all.filter((c: { id: string }) => c.id !== id);
				else all.forEach((c: { id: string; body: unknown }) => c.id === id && (c.body = body.body));
			} else if (method === 'PUT' && i) {
				const f = body.fields ?? {};
				if ('summary' in f) i.fields.summary = f.summary;
				if ('description' in f) i.fields.description = f.description;
				if ('assignee' in f) i.fields.assignee = f.assignee && (f.assignee.accountId === 'ann' ? ANN : ME);
				if ('priority' in f) i.fields.priority = PRIORITY.find((p) => p.id === f.priority.id)!;
				if ('labels' in f) i.fields.labels = f.labels;
				if ('customfield_1' in f) i.fields.customfield_1 = f.customfield_1 && TEAMS.find((t) => t.id === f.customfield_1.id)!;
			} else if (/^api\/[23]\/issue$/.test(path)) {
				const n = jira.issues.length + 1;
				jira.issues.unshift(issue(n, body.fields.summary, 'open', null, { description: body.fields.description ?? null }));
				// a sub-task: on its parent's list
				const parent = body.fields.parent && find(body.fields.parent.key);
				if (parent) (parent.fields.subtasks as unknown[]).push({ key: `DEMO-${n}`, fields: { summary: body.fields.summary, status: STATUS.open, issuetype: { name: 'Sub-task' } } });
				return json(route, { id: String(1000 + n), key: `DEMO-${n}` }, 201);
			}
			return json(route, {}, 200);
		}

		const comments = path.match(/^api\/3\/issue\/([A-Z]+-\d+)\/comment(?:\/([^/]+))?$/);
		if (comments) {
			const rows = find(comments[1])?.fields.comment.comments;
			if (!rows) return json(route, {}, 404);
			if (comments[2]) {
				const row = rows.find((c) => c.id === comments[2]);
				return json(route, row ?? {}, row ? 200 : 404);
			}
			const startAt = Number(url.searchParams.get('startAt') ?? 0);
			const maxResults = Math.min(Number(url.searchParams.get('maxResults') ?? 50), jira.commentPageSize);
			const sorted = rows.slice().sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
			if (url.searchParams.get('orderBy') === '-created') sorted.reverse();
			return json(route, { startAt, maxResults, total: rows.length, comments: sorted.slice(startAt, startAt + maxResults) });
		}
		const marker = path.match(/^api\/3\/comment\/([^/]+)\/properties\/jiro\.submission$/);
		if (marker) {
			const c = jira.issues.flatMap((i) => i.fields.comment.comments).find((c) => c.id === marker[1]);
			const prop = c?.properties?.find((p) => p.key === 'jiro.submission');
			return json(route, prop ?? {}, prop ? 200 : 404);
		}
		const m = path.match(/^api\/[23]\/issue\/([A-Z]+-\d+)(\/editmeta)?$/);
		if (m) {
			const i = find(m[1]);
			if (!i) return json(route, { errorMessages: ['Issue does not exist'] }, 404);
			if (m[2]) return json(route, EDITMETA);
			const expand = url.searchParams.get('expand') ?? '';
			return json(route, {
				...i,
				...(expand.includes('names') && { names: NAMES, schema: SCHEMA }),
				...(expand.includes('transitions') && { transitions: Object.values(STATUS).map((s) => ({ id: s.id, name: s.name, to: s })) }),
				...(expand.includes('changelog') && {
					changelog: { histories: [{ id: 'h1', author: ANN, created: '2026-11-30T11:00:00.000+0000', items: [{ field: 'status', fieldId: 'status', fromString: 'Backlog', toString: 'Open' }] }] }
				})
			});
		}
		// a transition's screen, as asked for after Jira refused it: only Done's has a field, when it has one at all
		if (path.endsWith('/transitions')) {
			const resolution = { name: 'Resolution', required: true, schema: { type: 'resolution' }, allowedValues: [{ id: '1', name: 'Done' }, { id: '2', name: 'Won’t Do' }] };
			return json(route, { transitions: [{ id: url.searchParams.get('transitionId'), fields: jira.resolve ? { resolution } : {} }] });
		}
		// the project's versions: one to come (far off: never late), one out
		if (path === 'api/2/project/DEMO/versions')
			return json(route, [
				{ id: '19', name: '1.9', released: true, releaseDate: '2026-11-20' },
				{ id: '20', name: '2.0', released: false, startDate: '2099-12-01', releaseDate: '2099-12-20' }
			]);
		if (path === 'api/2/myself') return json(route, ME);
		// Search's catalog: a project no issue here is in
		if (path === 'api/2/project' || path === 'api/2/project/search') {
			const values = [{ key: 'DEMO', name: 'Demo' }, { key: 'OPS', name: 'Operations' }];
			return json(route, path.endsWith('search') ? { values, isLast: true } : values);
		}
		if (path === 'api/2/issuetype' || path === 'api/2/status' || path === 'api/2/priority') return json(route, []);
		if (path === 'api/2/field') return json(route, [{ id: 'customfield_1', name: 'Team', schema: { type: 'team' } }, { id: 'customfield_3', name: 'Start date', schema: { type: 'date' } }, { id: 'customfield_9', name: 'Reviewer', schema: { type: 'user' } }, { id: 'customfield_6', name: 'Sprint', custom: true, schema: { type: 'array', items: 'json', custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }]);
		if (path === 'api/2/issueLinkType') return json(route, { issueLinkTypes: LINK_TYPES });
		if (/^api\/3\/filter\/\d+$/.test(path)) {
			const f = jira.filters.find((entry) => entry.id === path.split('/').pop());
			if (f) return json(route, { sharePermissions: [], editPermissions: [], ...f });
		}
		if (path === 'api/2/filter/my') return json(route, jira.filters.map((f) => ({ sharePermissions: [], editPermissions: [], ...f, favourite: jira.favoriteFilters.has(f.id) })));
		if (path === 'api/2/filter/favourite') return json(route, jira.filters.filter((f) => jira.favoriteFilters.has(f.id)));
		if (path === 'agile/1.0/board') return json(route, { values: jira.scrum ? [{ id: 7, name: 'DEMO board', type: 'scrum' }] : [] });
		if (path === 'agile/1.0/board/7/configuration')
			return json(route, { filter: { id: '70' }, columnConfig: { columns: Object.values(STATUS).map((st) => ({ name: st.name, statuses: [{ id: st.id }] })) } });
		if (path === 'api/2/filter/70') return json(route, { id: '70', name: 'DEMO board', jql: 'project = DEMO ORDER BY Rank ASC' });
		if (path === 'agile/1.0/board/7/sprint') return json(route, { values: jira.sprints.filter((x) => x.state !== 'closed'), isLast: true });
		if (/createmeta\/DEMO\/issuetypes$/.test(path))
			return json(route, {
				issueTypes: [
					{ id: '100', name: 'Task' },
					{ id: '101', name: 'Bug' },
					{ id: '102', name: 'Sub-task', subtask: true }
				]
			});
		if (/createmeta\/DEMO\/issuetypes\/\d+$/.test(path))
			return json(route, {
				fields: [
					{ fieldId: 'summary', name: 'Summary', required: true, schema: { type: 'string' } },
					{ fieldId: 'assignee', name: 'Assignee', schema: { type: 'user' } },
					{ fieldId: 'priority', name: 'Priority', schema: { type: 'priority' }, allowedValues: PRIORITY },
					{ fieldId: 'labels', name: 'Labels', schema: { type: 'array', items: 'string' } },
					// a bug goes nowhere without a reviewer and its areas
					...(path.endsWith('/101')
						? [
								{ fieldId: 'customfield_9', name: 'Reviewer', required: true, schema: { type: 'user' } },
								{ fieldId: 'customfield_8', name: 'Areas', required: true, schema: { type: 'array', items: 'string' } }
							]
						: [])
				]
			});
		if (/user\/search$/.test(path)) return json(route, [ME, ANN].map((u) => ({ ...u, accountType: 'atlassian', active: true })));
		// anything the fake doesn't know (icons, avatars): not found, and never the network
		return json(route, { errorMessages: [`The fake Jira has no ${path}`] }, 404);
	});
	return jira;
}

/** Signs in through the login form (the fake answers /api/login) and waits for the first view. */
export async function signIn(page: Page, site = 'https://demo.atlassian.net') {
	await page.goto('/login');
	await page.getByPlaceholder('https://acme.atlassian.net').fill(site);
	await page.getByPlaceholder('Email').fill('egor@example.com');
	await page.getByPlaceholder('API token').fill('token');
	await page.getByRole('button', { name: 'Sign in' }).click();
	await page.getByRole('heading', { name: 'My issues' }).waitFor();
}
