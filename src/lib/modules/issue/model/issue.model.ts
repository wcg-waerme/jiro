import { issueDetailQuery, ordinaryAccess } from '#lib/shared/jira/issue-access.ts';
// The issues Jiro knows, kept in SQLite (db.ts): fetching one in full, what its fields are, what the user has read.
// Components read the stores as `$issues`, `$seen`…; every change replaces the object.
import { atom, computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, FIELDS, JiraError, normalize, OWN, rest, search, user, type Issue, type Ref, type Sprint, type User } from '#lib/shared/jira/api.ts';
import { pinsOf, stats, type Meta, type Opt } from '#lib/shared/jira/fields.ts';
import { mediaUuid, redirectedMediaId } from '#lib/shared/jira/adf.ts';
import { fail, me } from '#lib/modules/session/model/session.model.ts';
import { flush, queue } from './queue.model.ts';
import { projectKind, sameSession } from './service-request.ts';
import { cloudComments } from './comments.ts';

export const issues = atom<Record<string, Issue>>({});

/** Resolve only the current site's issue links, without fetching or copying issue data into the document. */
export function linkedIssue(url: URL) {
	if (url.origin !== me.get()?.site) return;
	const key = /^\/browse\/([a-z]\w*-\d+)\/?$/i.exec(url.pathname)?.[1];
	return key ? issues.get()[key.toUpperCase()] : undefined;
}

/** Per `project/type` (see metaKey): the fields its edit screen has and how its issues fill them. */
export const fieldMeta = atom<Record<string, Meta>>({});
/**
 * The `updated` of each issue when the user last looked at it, the last looked at last: an issue updated since is
 * unread, and the order is the palette's "recently opened".
 */
export const seen = atom<Record<string, string>>({});

/** The site's Sprint field (Jira Software's); null where there's none, undefined till a view's sync asks. */
export const sprintField = atom<string | null | undefined>(undefined);

/**
 * The sprint a Sprint field's value has the issue in now: its active one, else one to come; null when only closed ones
 * or none. Cloud gives objects, Server/DC strings (`…Sprint@1a2b[id=1,rapidViewId=3,state=ACTIVE,name=Sprint 1,…]`).
 */
export function openSprint(value: unknown): Sprint | null {
	const all = [value ?? []].flat().map((s: any) =>
		typeof s === 'string' ? { id: Number(s.match(/[[,]id=(\d+)/)?.[1]), name: s.match(/,name=(.*?),\w+=/)?.[1] ?? '', state: s.match(/,state=(\w+)/)?.[1]?.toLowerCase() } : { id: s.id, name: s.name, state: s.state?.toLowerCase() }
	);
	const s = all.find((s) => s.state === 'active') ?? all.find((s) => s.state === 'future');
	return s ? { id: s.id, name: s.name, state: s.state as Sprint['state'] } : null;
}

/** The issue's open sprint, from its Sprint field (`raw`: as Jira sent it, with that field). */
export function sprintOf(issue: Issue, raw: any) {
	const f = sprintField.get();
	if (f && raw.fields && f in raw.fields) issue.sprint = openSprint(raw.fields[f]);
}

/** Keep the open sprint and its detail property in sync without dropping older, completed sprints. */
export function sprintChange(issue: Issue, sprint: Sprint | null): Partial<Issue> {
	const id = sprintField.get();
	if (!id || !issue.props) return { sprint };
	const { [id]: previous, ...props } = issue.props;
	const items = previous?.items.filter((it) => it.text !== issue.sprint?.name && it.text !== sprint?.name) ?? [];
	if (sprint) items.push({ text: sprint.name });
	if (items.length) props[id] = { name: previous?.name ?? 'Sprint', items };
	return { sprint, props };
}

/** Shows the issue as it is now and keeps it. */
export function put(issue: Issue) {
	issues.set({ ...issues.get(), [issue.key]: issue });
	db.putIssues([issue]);
}

// rich text (description, comments) goes through v3 on Cloud, where it is ADF; v2's wiki markup is all Server/DC has
export const path = (key: string, rich = false) => `api/${rich && me.get()?.kind === 'cloud' ? 3 : 2}/issue/${encodeURIComponent(key)}`;

/** Ask the proxy for only the ADF media ID, independently of any cached image bytes. */
export async function mediaIdOf(id: string): Promise<string | undefined> {
	const session = me.get()?.sessionId;
	const res = await fetch(rest(`api/3/attachment/content/${encodeURIComponent(id)}?redirect=true`), {
		cache: 'no-store',
		headers: { Range: 'bytes=0-0', 'X-Jiro-Media-Id': '1', ...(session && { 'X-Jiro-Session': session }) }
	}).catch(() => null);
	if (!res) return;
	// Older proxies may still return the bytes and the original redirect.
	void res.body?.cancel().catch(() => {});
	if (res.ok) return mediaUuid(res.headers.get('X-Jiro-Media-Id')) ?? redirectedMediaId(res.headers.get('X-Jira-Location'));
}

const opening = new Map<string, { promise: Promise<void>; inbox: boolean }>();
// A newer permission check takes precedence over detail requests still in flight.
// A full list response begun before an access change may still contain protected data.
export let accessRevision = 0;
export function invalidateIssueRead(key: string) {
	opening.delete(key);
	accessRevision++;
}
me.listen((_, previous) => { if (previous && !sameSession(previous)) opening.clear(); });

/**
 * Fetches one issue with all its fields, comments, changes and the transitions its status allows; an epic (a type above
 * the base level) with its issues. Then learns its project's fields, at most once an hour. One fetch per issue at a time
 * (a prefetch and the opening share it); `fresh`: a new one anyway, after a change.
 */
export function open(key: string, fresh = false): Promise<void> {
	return requestIssue(key, fresh ? 'fresh' : 'detail');
}

export function readInboxIssue(key: string) {
	return requestIssue(key, 'inbox');
}

function requestIssue(key: string, mode: 'detail' | 'fresh' | 'inbox') {
	const account = me.get();
	const inbox = mode === 'inbox' && !!account?.oauth && account.kind === 'cloud';
	const existing = opening.get(key);
	// A user opening the ticket needs transitions immediately. A background
	// refresh may join that read, but must never delay it or overwrite it.
	if (existing && mode !== 'fresh' && (inbox || !existing.inbox)) return existing.promise;
	const current = () => opening.get(key)?.promise === promise && sameSession(account);
	const promise: Promise<void> = fetchIssue(key, current, inbox).finally(() => {
		if (opening.get(key)?.promise === promise) opening.delete(key);
	});
	opening.set(key, { promise, inbox });
	return promise;
}

async function fetchIssue(key: string, current: () => boolean, inbox: boolean): Promise<void> {
	try {
		await flush();
		if (!current()) return;
		const cloud = me.get()!.kind === 'cloud';
		// Inbox needs the same comments and change history, but no workflow
		// actions. Interactive opens still show the detail before transitions.
		const slow = inbox ? undefined : api('GET', `${path(key)}?fields=status&expand=transitions,changelog`);
		slow?.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled
		const detail = path(key, true) + issueDetailQuery;
		const raw = inbox ? await api('GET', detail + ',changelog').catch((e) => {
			// A site may reject this combination of expansions. Never retry a denial.
			if (!(e instanceof JiraError && e.status === 400) || !current()) throw e;
			return api('GET', detail);
		}) : await api('GET', detail, undefined, { content: 'issues' });
		if (!current()) return;
		const cached = issues.get()[key];
		const issue = normalize(raw);
		const embedded = issue.comments ?? [];
		// The initial detail can omit relationships. Keep known parents until the
		// dedicated list arrives, and never replace pending edits with a stale GET.
		const pending = queue.get().some((w) => w.key === key && w.path.includes('/comment'));
		if (pending && cached?.comments) issue.comments = cached.comments;
		else if (cloud && cached?.comments) {
			const parents = new Map(cached.comments.filter((c) => c.parentId).map((c) => [c.id, c.parentId]));
			for (const c of embedded) c.parentId ??= parents.get(c.id);
		}
		sprintOf(issue, raw);
		// Only an interactive open will refresh actions and epic children.
		// Never carry old access to either into a background update.
		if (!inbox) {
			issue.history = cached?.history;
			if (cached?.status.id === issue.status.id) issue.transitions = cached.transitions;
			if (raw.fields.issuetype?.hierarchyLevel > 0) issue.subtasks = cached?.subtasks;
		}
		// the team comes with a view's sync, which knows the Team field's id
		issue.team = cached?.team;
		issue.start = cached?.start;
		issue.reviewers = cached?.reviewers;
		if (issue.sprint === undefined) issue.sprint = cached?.sprint;
		// the files' media ids found last time: the text shows its files at once
		const ids = new Map(cached?.attachments?.map((a) => [a.id, a.mediaId]));
		issue.attachments = issue.attachments?.map((a) => ({ ...a, mediaId: ids.get(a.id) }));
		const readComments = cloud && !pending && projectKind(issue) !== 'service' &&
			(embedded.length || raw.fields.comment?.total || !raw.fields.comment || cached?.comments?.some((c) => c.pending));
		const combined = inbox && !!issue.history;
		if (combined && !readComments) issue.detailed = issue.updated;
		put(issue);
		if (!inbox) learn(issue);
		const ordinary = ordinaryAccess(raw.fields);
		const comments = readComments && cloudComments(path(key, true) + '/comment', current, embedded, ordinary).catch((e) => {
			if (current() && e?.status === 401) fail(e);
			// The site may only allow comments embedded in the issue.
			if (e?.status === 403 || e?.status === 404) return embedded;
		}).then((all) => {
			const now = issues.get()[key];
			if (!all || !current() || !now || now.comments !== issue.comments || now.updated !== issue.updated) return false;
			put({ ...now, comments: all, ...(combined && { detailed: now.updated }) });
			return true;
		});
		if (combined) {
			await comments;
			return;
		}
		if (inbox) {
			// A site may omit history even on the separate read. Complete that
			// version after paging comments so the next batch can still advance.
			const fallback = api('GET', path(key) + '?fields=status&expand=changelog').catch((e) => {
				// Don't abandon an independently authorized comment page on denial.
				if (e?.status === 403 || e?.status === 404) return {};
				if (current()) fail(e);
				return null;
			});
			const [late, paged] = await Promise.all([fallback, comments]);
			const now = issues.get()[key];
			if (!late || !current() || !now || now.updated !== issue.updated || now.status.id !== issue.status.id) return;
			const history = late.changelog ? normalize({ ...raw, changelog: late.changelog }).history : undefined;
			put({ ...now, history, detailed: !readComments || paged ? now.updated : undefined });
			return;
		}
		// ponytail: an epic's first 100 issues
		const kids = raw.fields.issuetype?.hierarchyLevel > 0 ? search(me.get()!.kind, `parent = ${key} ORDER BY created ASC`, FIELDS, 100) : null;
		// A refused changelog or child search should neither delay nor discard working inline images.
		const details = Promise.all([slow, kids]).then(([late, children]) => {
			const now = issues.get()[key];
			if (!current() || !now || now.updated !== issue.updated || now.status.id !== issue.status.id) return;
			const full = normalize({ ...raw, changelog: late.changelog, transitions: late.transitions });
			const subtasks = children?.map((r) => {
				const c = normalize(r);
				return { key: c.key, summary: c.summary, status: c.status, type: c.type, typeIcon: c.typeIcon };
			});
			put({ ...now, history: full.history, detailed: now.updated, transitions: full.transitions, ...(subtasks && { subtasks }) });
		}).catch((e) => { if (current()) fail(e); });
		const missing = cloud && issue.attachments?.filter((a) => !a.mediaId);
		if (missing && missing.length) {
			// Merge by attachment ID into the latest issue. Uploads and removals can finish while we wait.
			const media = new Map(await Promise.all(missing.map(async (a) => [a.id, await mediaIdOf(a.id)] as const)));
			const now = issues.get()[key];
			if (current() && now?.attachments?.some((a) => !a.mediaId && media.get(a.id))) {
				put({ ...now, attachments: now.attachments.map((a) => a.mediaId ? a : { ...a, mediaId: media.get(a.id) }) });
			}
		}
		await Promise.all([details, comments]);
	} catch (e) {
		if (current()) fail(e);
	}
}

export const metaKey = (i: Pick<Issue, 'project' | 'type'>) => `${i.project.key}/${i.type}`;
const learning = new Set<string>();

/**
 * The fields of the issue's project and type: which its edit screen has (Jira's word on what is a real property), and
 * how the last 60 days' issues of that type fill them. Kept as counts only, an hour: a few small requests per type.
 */
export async function learn(issue: Issue) {
	const id = metaKey(issue);
	const old = fieldMeta.get()[id];
	// meta from before stages were counted, or Jira's pins read, is learned again at once
	if ((old?.stages && old.pinned && Date.now() - old.at < 3600_000) || learning.has(id) || !me.get()) return;
	learning.add(id);
	try {
		const fields = Object.fromEntries(
			Object.entries(await editable(issue))
				.filter(([f]) => !OWN.has(f))
				.map(([f, x]) => [f, { name: x.name, schema: x.schema }])
		);
		const q = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
		// ponytail: 200 recent issues sample a project; more is more requests per hour
		const sample = Object.keys(fields).length
			? await search(me.get()!.kind, `project = ${q(issue.project.key)} AND issuetype = ${q(issue.type)} AND updated >= -60d ORDER BY updated DESC`, [...Object.keys(fields), 'status'], 200)
			: [];
		// ponytail: Jira's pins are an undocumented preference (Cloud's new issue view); gone or changed, none, and Jiro's own pins still work
		const pinned = me.get()!.kind === 'cloud' ? await fetch(rest(`api/3/mypreferences?key=${encodeURIComponent(`jira.user.issue.details.pinned-fields.${issue.project.key}`)}`))
						.then((r) => (r.ok ? r.text() : ''))
						.then(pinsOf, () => []) : [];
		fieldMeta.set({ ...fieldMeta.get(), [id]: { at: Date.now(), ...stats(sample, fields), pinned } });
		db.set('fields', fieldMeta.get());
	} catch {
		// no meta: the issue shows its own properties only, and tries again on the next opening
	} finally {
		learning.delete(id);
	}
}

/** A field as Jira's edit or create screen has it: its name, schema and, for a field of choices, the choices. */
export type Editable = { name: string; schema: { type?: string; items?: string; custom?: string }; options?: Opt[]; required?: boolean };

export const editableOf = (x: any): Editable => ({
	name: x.name,
	schema: { type: x.schema?.type, items: x.schema?.items, custom: x.schema?.custom },
	options: x.allowedValues?.filter((v: any) => v.id).map((v: any) => ({ id: String(v.id), name: v.value ?? v.name, icon: v.iconUrl })),
	required: !!x.required && !x.hasDefaultValue
});

const editables = new Map<string, Promise<Record<string, Editable>>>();
/** The last answer for each project and type, kept: what is editable shows at once, and offline too. */
let editmeta: Record<string, Record<string, Editable>> = {};

/** The kept answers, as loaded from the cache (none: signed out). */
export function restoreEditable(kept: typeof editmeta = {}) {
	editables.clear();
	editmeta = kept;
}

/**
 * The fields the issue's edit screen lets change, by id, with their choices. They go by project and issue type: the
 * kept answer at once, asked again once for each in a session.
 */
export function editable(issue: Issue): Promise<Record<string, Editable>> {
	const id = metaKey(issue);
	if (!editables.has(id)) {
		const p = api('GET', `${path(issue.key)}/editmeta`).then((em) => {
			const fields = Object.fromEntries(Object.entries<any>(em.fields ?? {}).map(([f, x]) => [f, editableOf(x)]));
			editmeta = { ...editmeta, [id]: fields };
			db.set('editmeta', editmeta);
			return fields;
		});
		p.catch(() => editables.delete(id));
		editables.set(id, p);
	}
	return editmeta[id] ? Promise.resolve(editmeta[id]) : editables.get(id)!;
}

// a team's avatar by its id, as an issue of the team showed it; null: the team has no issue to show it
const teamIcons = new Map<string, string | null>();

/** Jira's JQL suggestions for a custom field (`id`: customfield_N): its values' ids and names, matching `query`. */
async function suggestions(id: string, query: string): Promise<Opt[]> {
	const field = `cf[${id.replace('customfield_', '')}]`;
	const r = await api('GET', `api/2/jql/autocompletedata/suggestions?fieldName=${encodeURIComponent(field)}&fieldValue=${encodeURIComponent(query)}`);
	// the match comes in <b>, as HTML
	return (r.results ?? []).map((t: { value: string; displayName: string }) => ({ id: t.value, name: new DOMParser().parseFromString(t.displayName, 'text/html').body.textContent ?? t.displayName }));
}

/**
 * A Team or Sprint field's last unfiltered choices, by field id, with the teams' avatars: a picker shows them at once
 * (`early`) while Jira is asked again, and they outlive a reload.
 */
export const choices = atom<Record<string, Opt[]>>({});
function remember(id: string, query: string, opts: Opt[]) {
	if (query) return opts;
	choices.set({ ...choices.get(), [id]: opts });
	db.set('choices', choices.get());
	return opts;
}

/** The sprints a Sprint field can take, as Jira's JQL suggestions have them. `early`: the cached ones, at once. */
export async function findSprints(id: string, query = '', early?: (sprints: Opt[]) => void): Promise<Opt[]> {
	if (!query && choices.get()[id]) early?.(choices.get()[id]);
	return remember(id, query, await suggestions(id, query));
}

/**
 * The Atlassian teams a Team field (`id`: customfield_N) can take, as Jira's JQL suggestions have them: the first ones,
 * or those matching `query`. `early` gets the cached choices at once, then the suggestions with the avatars known so far
 * (the cached choices', the cached issues'); the answer has each team's from one of its issues.
 * ponytail: a search per team not seen yet, once a session; Atlassian's Teams API if teams without issues need theirs.
 */
export async function findTeams(id: string, query = '', early?: (teams: Opt[]) => void): Promise<Opt[]> {
	const field = `cf[${id.replace('customfield_', '')}]`;
	const last = choices.get()[id];
	if (!query && last) early?.(last);
	const before = new Map(last?.filter((t) => t.icon).map((t) => [t.id, t.icon]));
	const cached = new Map(Object.values(issues.get()).flatMap((i) => i.props?.[id]?.items ?? []).map((it) => [it.text, it.icon]));
	const teams = (await suggestions(id, query)).map((t) => ({ ...t, icon: teamIcons.get(t.id) ?? before.get(t.id) ?? cached.get(t.name) }));
	early?.(teams);
	await Promise.all(
		teams
			.filter((t) => !t.icon && !teamIcons.has(t.id))
			.map(async (t) => {
				const found = await api('POST', 'api/2/search/jql', { jql: `${field} = "${t.id}"`, fields: [id], maxResults: 1 }).catch(() => null);
				const icon = found?.issues?.[0]?.fields?.[id]?.avatarUrl;
				if (found) teamIcons.set(t.id, typeof icon === 'string' ? icon : null);
			})
	);
	return remember(id, query, teams.map((t) => ({ ...t, icon: t.icon ?? teamIcons.get(t.id) ?? undefined })));
}

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/i;

/**
 * Issues to link to: the cached ones whose key or title has `query` first (`early`, at once), then Jira's text search
 * (a key typed: that issue). `except`: the issue itself.
 */
export async function findIssues(query: string, except: string, early?: (found: Ref[]) => void): Promise<Ref[]> {
	const q = query.trim().toLowerCase();
	const asRef = (i: Issue): Ref => ({ key: i.key, summary: i.summary, status: i.status, type: i.type, typeIcon: i.typeIcon });
	const found = new Map<string, Ref>();
	for (const i of Object.values(issues.get())) if (i.key !== except && (i.key.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q))) found.set(i.key, asRef(i));
	early?.([...found.values()].slice(0, 10));
	if (q.length >= 2) {
		const jql = KEY.test(q) ? `key = ${q.toUpperCase()}` : `text ~ "${q.replace(/["\\]/g, '')}*" ORDER BY updated DESC`;
		try {
			for (const r of await search(me.get()!.kind, jql, FIELDS, 10)) if (r.key !== except) found.set(r.key, asRef(normalize(r)));
		} catch {
			// offline, or no such key: the cached ones
		}
	}
	return [...found.values()].slice(0, 10);
}

/** People Jira's user search found, by id: kept (SQLite), so a picker has them at once next time, offline too. */
export const known = atom<Record<string, User>>({});

/**
 * Everyone Jiro knows: me first, then the cached issues' assignees and reporters and the people searches found, by
 * name. A picker filters it as it is typed; `searchPeople` adds to it behind.
 */
export const people = computed([issues, known, me], (all, k, m) => {
	const by = new Map<string, User>(Object.entries(k));
	for (const i of Object.values(all)) for (const u of [i.assignee, i.reporter]) if (u) by.set(u.id, u);
	if (m) by.delete(m.user.id);
	return [...(m ? [m.user] : []), ...[...by.values()].sort((a, b) => a.name.localeCompare(b.name))];
});

// Sharing looks up active accounts directly. Keep issue participants and offline
// suggestions out of that permission picker.
export async function directoryUsers(q: string): Promise<User[]> {
	const cloud = me.get()?.kind === 'cloud';
	const r: any[] = await api('GET', cloud ? `api/3/user/search?query=${encodeURIComponent(q)}&maxResults=20` : `api/2/user/search?username=${encodeURIComponent(q)}&maxResults=20`,
		undefined, cloud ? { content: 'profiles' } : undefined);
	return r.filter((u) => (!u.accountType || u.accountType === 'atlassian') && u.active !== false && (!cloud || u.accountId)).map((u) => user(u)!).filter((u) => u.id && u.name);
}

let searching: ReturnType<typeof setTimeout> | undefined;
let waiting: (() => void) | undefined;
const searched = new Set<string>();

/**
 * Asks Jira's user search for `query` (two letters or more, once per query, after a pause in the typing) and keeps who
 * it finds in `known`; answers when it is in. People who left still turn up: only active ones are kept.
 */
export function searchPeople(query: string): Promise<void> {
	const q = query.trim().toLowerCase();
	// a newer query replaces the one still waiting: that one's caller is answered with who is known
	clearTimeout(searching);
	waiting?.();
	if (q.length < 2 || searched.has(q) || !me.get()) return Promise.resolve();
	return new Promise((done) => {
		waiting = done;
		searching = setTimeout(async () => {
			waiting = undefined;
			try {
				const account = me.get();
				if (!account) return done();
				const found = await directoryUsers(q);
				if (!sameSession(account)) return done();
				searched.add(q);
				if (found.some((u) => !known.get()[u.id] || known.get()[u.id].avatar !== u.avatar)) {
					known.set({ ...known.get(), ...Object.fromEntries(found.map((u) => [u.id, u])) });
					db.set('people', known.get());
				}
			} catch {
				// offline: who is known is enough
			}
			done();
		}, 250);
	});
}

const matching = (q: string) => people.get().filter((u) => u.name.toLowerCase().includes(q.toLowerCase()));

/** People for an `@` mention: the known ones matching at once (`early`), then with Jira's search added. */
export async function findPeople(query: string, early?: (cached: User[]) => void): Promise<User[]> {
	early?.(matching(query).slice(0, 8));
	await searchPeople(query);
	return matching(query).slice(0, 8);
}

/** The user has the issue in front of them: read as of its `updated`, and the most recently opened. */
export function look(issue: Issue) {
	const { [issue.key]: was, ...rest } = seen.get();
	if (was === issue.updated && Object.keys(seen.get()).at(-1) === issue.key) return;
	// ponytail: the last 300 issues looked at; older ones just read as never opened
	const kept = Object.entries(rest).slice(-299);
	seen.set({ ...Object.fromEntries(kept), [issue.key]: issue.updated });
	db.set('seen', seen.get());
}

/** Updated since the user last looked; never opened is not unread (it would make every issue so). */
export const unread = (s: Record<string, string>, i: Issue) => !!s[i.key] && s[i.key] !== i.updated && Date.parse(s[i.key]) < Date.parse(i.updated);
