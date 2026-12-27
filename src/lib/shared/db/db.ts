import { withoutPrivateComments } from '../jira/issue-access.ts';
import type { Issue } from '../jira/api.ts';
import { fieldIds } from '../jira/field-roles.ts';
import { durableStatuses } from '../jira/view-defaults.ts';
import { hasWorkReference, minimizeDrafts, workJson } from './work-data.ts';
import type { CachePolicy } from '../cache-policy.ts';
// The cache: SQLite in OPFS, in a worker (db-worker.ts), through @nanostores/sql. An issue is a row, so changing one
// writes one row. It can be missing (bun test, the server, a failed open): reads then come back empty and writes do
// nothing, so the app still works, only without its cache.
import { openDb, type Database } from '@nanostores/sql';
import { wasmDriver } from '@nanostores/sql/wasm';

let opened: Promise<Database | null> | undefined;

/** The database with its tables; null where there is none. */
function database() {
	return (opened ??= (async () => {
		if (typeof document === 'undefined') return null;
		// the browser is asked not to delete the cache when space runs low (it holds the unsent changes); granted or not
		void navigator.storage?.persisted?.().then((p) => p || navigator.storage.persist());
		const sql = openDb(wasmDriver(new Worker(new URL('./db-worker.ts', import.meta.url), { type: 'module', name: 'jiro-db' })));
		// one tab sets it up at a time
		await (navigator.locks ? navigator.locks.request('jiro:migrate', () => migrate(sql)) : migrate(sql));
		return sql;
	})().catch(() => {
		console.error('No database, Jiro runs without its cache');
		return null;
	}));
}

// the version is the file's own (user_version), not localStorage's: a new file (cleared site data, a private window) is
// set up again
async function migrate(sql: Database) {
	const [{ user_version }] = await sql.select<{ user_version: number }>`PRAGMA user_version`;
	if (user_version >= 3) return;
	// several sites: each row is one's
	await sql.exec`CREATE TABLE IF NOT EXISTS kv (site TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (site, key))`;
	await sql.exec`CREATE TABLE IF NOT EXISTS issues (site TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (site, key))`;
	await sql.exec`CREATE TABLE IF NOT EXISTS lists (site TEXT NOT NULL, view TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (site, view))`;
	// Existing Atlassian sessions also need their own namespace. A late reply in a
	// pre-upgrade token tab can never repopulate the new session's issue cache.
	await sql.transaction(async (tx) => {
		const accounts = await tx.select<{ value: string }>`SELECT value FROM kv WHERE key = 'me' AND json_extract(value, '$.oauth') = 1`;
		for (const { value } of accounts) {
			const account = JSON.parse(value);
			const old = scope({ ...account, oauth: false });
			const next = scope(account);
			await tx.exec`UPDATE OR IGNORE kv SET site = ${next} WHERE site = ${old}`;
			await tx.exec`UPDATE OR IGNORE issues SET site = ${next} WHERE site = ${old}`;
			await tx.exec`UPDATE OR IGNORE lists SET site = ${next} WHERE site = ${old}`;
		}
		await tx.exec`PRAGMA user_version = 3`;
	});
}

// Only the active login is indexed by host. A stale tab cannot overwrite another user's queue or cache.
type Account = { site: string; user: { id: string }; oauth?: boolean; sessionId?: string };
const scope = (a: Account) => JSON.stringify(a.oauth ? [a.site, a.user.id, 'oauth'] : [a.site, a.user.id]);
let site = '';
let policy: CachePolicy = 'allow';
export const barrier = 'jiro.cache.barrier';
let observed: string | null = null;
let oauth = false;
let cleaned: string | null = null;
// Even when normal caching returns, stale editor content must never restore a profile.
let minimizedPage = false;
export const draftJson = (value: unknown) => oauth ? workJson(value) : JSON.stringify(value);
let loginOwner: { site: string; sessionId?: string } | undefined;
export const currentBarrier = () => !oauth || observed === localStorage.getItem(barrier);
export const canCache = () => policy === 'allow' && currentBarrier();
export function suspend() { policy = 'unknown'; }
export function verified(setting: Exclude<CachePolicy, 'unknown'>) {
	// RAM models may still contain previously downloaded names. Resume general
	// writes only after a fresh load, once the new policy is verified again.
	if (minimizedPage && oauth) setting = 'minimize';
	if (setting === 'allow') cleaned = null;
	if (setting === 'allow' && localStorage.getItem(barrier)) localStorage.removeItem(barrier);
	observed = localStorage.getItem(barrier);
	policy = setting;
}
// Favorite folders are only cached following a successful Jira preference read or publish.
const retained = new Set(['queue', 'inboxSince', 'views', 'fieldIds', 'statusChoices']);
export { fieldIds };
if (typeof window !== 'undefined') window.addEventListener('storage', ({ key, oldValue, newValue }) => {
	if (!key || key === barrier || key.startsWith('jiro.session.')) cleaned = null;
	// A suspended tab may receive the set and clear events together after the
	// barrier is gone. This page's pre-purge models must stay memory-only.
	if (oauth && key === barrier && (newValue || oldValue)) {
		minimizedPage = true;
		suspend();
	}
});
const minimal = (a: Account) => ({ ...a, user: { id: a.user.id, name: '' } });
export async function use(account: Account) {
	const target = scope(account);
	site = target;
	cleaned = null;
	oauth = !!account.oauth;
	loginOwner = oauth ? { site: account.site, sessionId: account.sessionId } : undefined;
	policy = oauth ? 'unknown' : 'allow';
	const sql = await database();
	// An OAuth profile is not proof of ownership of pre-account browser data.
	if (!sql || account.oauth) return;
	// Migrate the original host-only cache once, to its recorded owner.
	const key = account.site;
	await sql.transaction(async (tx) => {
		await tx.exec`UPDATE OR IGNORE kv SET site = ${target} WHERE site = ${key} AND key != 'me'`;
		await tx.exec`UPDATE OR IGNORE issues SET site = ${target} WHERE site = ${key}`;
		await tx.exec`UPDATE OR IGNORE lists SET site = ${target} WHERE site = ${key}`;
	});
}

function clearQuickChoices(a: Account) {
	const owner = JSON.stringify([a.site, a.user.id]);
	for (const key of ['people', 'facets']) localStorage.removeItem('jiro.' + key + '.' + owner);
}

// The installation policy covers every OAuth namespace, including inactive sites.
// Revocation by itself only retires this session. Keep user-authored work.
export async function minimize(account: Account | undefined, installation: boolean) {
	if (account) suspend();
	if (installation && account?.oauth) minimizedPage = true;
	if (installation && !localStorage.getItem(barrier)) localStorage.setItem(barrier, crypto.randomUUID());
	if (account) observed = localStorage.getItem(barrier);
	const guard = localStorage.getItem(barrier);
	// A sweep is local to this page and barrier. A reload or a change to any
	// account's login invalidates it. Renew network authorization on every wake.
	if (installation && guard && cleaned === guard) return;
	const sql = await database();
	if (!sql) throw new Error('Could not update cache protection.');
	await sql.transaction(async (tx) => {
		if (!installation) {
			if (!account) throw new Error('Missing account.');
			// A late 401 from another tab cannot retire a newer login, even for the same account.
			const removed = await tx.select`DELETE FROM kv WHERE site = ${account.site} AND key = 'me'
				AND json_extract(value, '$.oauth') = 1 AND coalesce(json_extract(value, '$.sessionId'), '') = ${account.sessionId ?? ''}
				RETURNING site`;
			if (!removed.length) return;
			clearQuickChoices(account);
		}
		const targets = new Set(account ? [scope(account)] : []);
		if (installation) {
			const rows = await tx.select<{ site: string }>`SELECT site FROM kv UNION SELECT site FROM issues UNION SELECT site FROM lists`;
			for (const { site } of rows) {
				if (!site.startsWith('[')) continue;
				let parts;
				try { parts = JSON.parse(site); } catch { continue; }
				if (Array.isArray(parts) && parts.length === 3 && parts[2] === 'oauth' &&
					typeof parts[0] === 'string' && typeof parts[1] === 'string') targets.add(site);
			}
			const owners = await tx.select<{ value: string }>`SELECT value FROM kv WHERE key = 'me'`;
			const tokens = new Set<string>();
			for (const { value } of owners) {
				const profile = JSON.parse(value);
				if (profile.oauth) targets.add(scope(profile));
				else tokens.add(scope(profile));
			}
			// Only clear disposable quick choices of known OAuth owners. A live token
			// profile on the same device can still own its separate preferences.
			for (const target of targets) {
				const [host, id] = JSON.parse(target);
				const suffix = JSON.stringify([host, id]);
				if (tokens.has(suffix)) continue;
				clearQuickChoices({ site: host, user: { id } });
			}
		}
		for (const target of targets) {
			const [host, id] = JSON.parse(target);
			minimizeDrafts(host, id);
			const rows = await tx.select<{ key: string; value: string }>`SELECT key, value FROM kv WHERE site = ${target} AND key IN ('queue', 'fieldIds', 'statusChoices')`;
			for (const { key, value } of rows) {
				const data = JSON.parse(value);
				if (key === 'fieldIds') {
					if (!fieldIds(data)) await tx.exec`DELETE FROM kv WHERE site = ${target} AND key = 'fieldIds'`;
					continue;
				}
				if (key === 'statusChoices') {
					const safe = JSON.stringify(durableStatuses(data ?? {}, {}));
					if (safe !== value) await tx.exec`UPDATE kv SET value = ${safe} WHERE site = ${target} AND key = 'statusChoices'`;
					continue;
				}
				const next = queueJson(data);
				if (next !== value) await tx.exec`UPDATE kv SET value = ${next} WHERE site = ${target} AND key = 'queue'`;
			}
		}
		const scopes = JSON.stringify([...targets]);
		await tx.exec`DELETE FROM issues WHERE site IN (SELECT value FROM json_each(${scopes}))`;
		await tx.exec`DELETE FROM lists WHERE site IN (SELECT value FROM json_each(${scopes}))`;
		await tx.exec`DELETE FROM kv WHERE site IN (SELECT value FROM json_each(${scopes}))
			AND key NOT IN (SELECT value FROM json_each(${JSON.stringify([...retained])}))`;
		if (installation) await tx.exec`UPDATE kv SET value = json_set(value, '$.user', json_object('id', json_extract(value, '$.user.id'), 'name', ''))
			WHERE key = 'me' AND json_extract(value, '$.oauth') = 1`;
	});
	// A fresh profile or an old installation can have a media cache but no controlling worker.
	if (installation) {
		// Controllers from the previous release don't yet share the page's probe.
		navigator.serviceWorker?.controller?.postMessage({ type: 'JIRO_RECHECK_PRIVACY', legacyOnly: true });
		await globalThis.caches?.delete('jiro-files');
		if (guard === localStorage.getItem(barrier)) cleaned = guard;
	}
}

// one statement for any number of issues: one message to the worker
const upsert = (sql: Database, issues: Array<{ key: string }>) =>
	sql.exec`INSERT INTO issues (site, key, data) SELECT ${site}, value ->> 'key', value FROM json_each(${JSON.stringify(issues)}) WHERE true
		ON CONFLICT (site, key) DO UPDATE SET data = excluded.data`;

// a failed query is reported by @nanostores/sql (console.error); the app goes on without the write
const run = (fn: (sql: Database) => Promise<unknown>) =>
	database()
		.then((sql) => sql && fn(sql))
		.then(
			() => {},
			() => {}
		);

/** Everything kept: the values by key, the issues, the views' lists. */
export async function load<List>() {
	const sql = await database();
	const out = { kv: {} as Record<string, any>, issues: [] as any[], lists: {} as Record<string, List> };
	if (!sql) return out;
	try {
		if (!canCache()) {
			const keys = JSON.stringify(policy === 'minimize' ? ['queue', 'inboxSince', 'fieldIds', 'statusChoices'] : ['queue']);
			const kv = await sql.select<{ key: string; value: string }>`SELECT key, value FROM kv WHERE site = ${site}
				AND key IN (SELECT value FROM json_each(${keys}))`;
			for (const row of kv) out.kv[row.key] = JSON.parse(row.value);
			return out;
		}
		const [kv, issues, lists] = await Promise.all([
			sql.select<{ key: string; value: string }>`SELECT key, value FROM kv WHERE site = ${site}`,
			sql.select<{ data: string }>`SELECT data FROM issues WHERE site = ${site}`,
			sql.select<{ view: string; data: string }>`SELECT view, data FROM lists WHERE site = ${site}`
		]);
		for (const r of kv) {
			if (oauth && r.key === 'views') continue; // Only load after a verified owner opens review.
			if (canCache() || (policy === 'minimize' && retained.has(r.key)) || r.key === 'queue') out.kv[r.key] = JSON.parse(r.value);
		}
		if (!canCache()) return out;
		// Older profiles may still contain restricted comments. Never
		// display them before Jira has confirmed current access.
		out.issues = issues.map((r) => withoutPrivateComments(JSON.parse(r.data)));
		for (const r of lists) out.lists[r.view] = JSON.parse(r.data);
	} catch {}
	return out;
}

/** The value of `key` on every site kept: who is signed in where. */
export async function everySite<T>(key: string): Promise<T[]> {
	const sql = await database();
	const rows = sql ? await sql.select<{ value: string }>`SELECT value FROM kv WHERE key = ${key}`.catch(() => []) : [];
	return rows.map((r) => {
		const item = JSON.parse(r.value);
		return key === 'me' && item.oauth ? minimal(item) : item;
	});
}
// Live editors keep current labels in memory. Persist only the reference
// and remember it needs verification even if the policy later changes.
export function queuedWork<T>(entry: T): T {
	if (!entry || typeof entry !== 'object' || !('body' in entry) || entry.body == null) return entry;
	return { ...entry, body: JSON.parse(workJson(entry.body)), ...(hasWorkReference(entry.body) && { verifyPeople: true }) };
}
const queueJson = (entries: unknown[]) => JSON.stringify(entries.map(queuedWork));

// The caller holds the cross-tab queue lock. A failed read must never be treated as an empty queue.
export async function writeQueue(entries: unknown[]) {
	const sql = await database();
	const owner = loginOwner;
	if (!owner) {
		if (sql) await sql.exec`INSERT OR REPLACE INTO kv VALUES (${site}, 'queue', ${JSON.stringify(entries)})`;
		return;
	}
	// A late write from a retired tab must never replace the new login's review holds.
	if (!sql || !owner.sessionId) throw new Error('Cannot verify the local queue.');
	const written = await sql.select`INSERT OR REPLACE INTO kv
		SELECT ${site}, 'queue', ${queueJson(entries)} FROM kv
		WHERE site = ${owner.site} AND key = 'me' AND json_extract(value, '$.oauth') = 1
		AND json_extract(value, '$.sessionId') = ${owner.sessionId} RETURNING site`;
	if (!written.length) throw new Error('The local session changed. Reopen Jiro.');
}

export async function readQueue<T>(account?: Account): Promise<T[] | undefined> {
	const sql = await database();
	if (!sql) return;
	const [row] = await sql.select<{ value: string }>`SELECT value FROM kv WHERE site = ${account ? scope(account) : site} AND key = 'queue'`;
	return row ? JSON.parse(row.value) : [];
}
// Recheck at dispatch, too: another tab may have invalidated this policy while SQLite opened.
function cache(fn: (sql: Database) => Promise<unknown>, key?: string) {
	const allowed = () => canCache() || (key && policy === 'minimize' && retained.has(key));
	return allowed() ? run((sql) => allowed() ? fn(sql) : Promise.resolve()) : Promise.resolve();
}

export const set = (key: string, value: unknown) =>
	cache((sql) => sql.exec`INSERT OR REPLACE INTO kv VALUES (${site}, ${key}, ${JSON.stringify(value)})`, key);
export const putIssues = (issues: Issue[]) => cache((sql) => upsert(sql, issues.map(withoutPrivateComments)));
export const dropIssues = (keys: string[]) =>
	cache((sql) => sql.exec`DELETE FROM issues WHERE site = ${site} AND key IN (SELECT value FROM json_each(${JSON.stringify(keys)}))`);
// Revocation is an eviction, even when revalidation temporarily suspends
// cache writes. Never copy a RAM snapshot into an unverified namespace.
// Remove disposable rows that still contain the reference. Active models
// publish their sanitized versions separately when normal caching is allowed.
export function evictIssue(account: Account, key: string) {
	const target = scope(account);
	const quoted = JSON.stringify(key);
	return run(sql => sql.transaction(async tx => {
		const [profile] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${account.site} AND key = 'me'`;
		const owner = profile && JSON.parse(profile.value);
		if (!owner || scope(owner) !== target || owner.sessionId !== account.sessionId) return;
		await tx.exec`DELETE FROM issues WHERE site = ${target} AND (key = ${key} OR instr(data, ${'"key":' + quoted}))`;
		await tx.exec`UPDATE lists SET data = json_set(data, '$.at', 0, '$.keys',
			json((SELECT json_group_array(e.value) FROM json_each(lists.data, '$.keys') e WHERE e.value != ${key})))
			WHERE site = ${target} AND instr(data, ${quoted})`;
		// In suspended tabs drop the entire affected undo group rather than
		// reviving old values. Drafts and queued edits are independent.
		await tx.exec`UPDATE kv SET value = (SELECT json_group_array(json(e.value)) FROM json_each(kv.value) e
			WHERE instr(e.value, ${quoted}) = 0)
			WHERE site = ${target} AND key IN ('undo', 'pipelines') AND instr(value, ${quoted})`;
	}));
}
export const putList = (view: string, list: unknown) =>
	cache((sql) => sql.exec`INSERT OR REPLACE INTO lists VALUES (${site}, ${view}, ${JSON.stringify(list)})`);
/** Schema migration only, never a substitute for privacy cleanup. */
export const clearIssues = () => cache((sql) => sql.transaction(async (tx) => {
	await tx.exec`DELETE FROM issues WHERE site = ${site}`;
	await tx.exec`DELETE FROM lists WHERE site = ${site}`;
}));

// When the user changes, keep the old account's unsent work only. Its queue stays in its own scope
// even if the next user signs out before the original account returns.
export async function login(next: Account, previous?: Account) {
	cleaned = null;
	if (previous && (previous.user.id !== next.user.id || previous.oauth !== next.oauth)) await use(previous);
	const profile = next.oauth ? minimal(next) : next;
	const sql = await database();
	if (!sql) throw new Error('Could not open local storage. Check your browser settings and try again.');
	await sql.transaction(async (tx) => {
		const [row] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${next.site} AND key = 'me'`;
		const active = row && JSON.parse(row.value);
		if (previous ? !active || scope(active) !== scope(previous) || active.sessionId !== previous.sessionId : active)
			throw new Error('The local sign-in changed. Reopen Jiro.');
		if (active?.oauth && scope(active) !== scope(next)) {
			minimizeDrafts(active.site, active.user.id);
			clearQuickChoices(active);
			const [queued] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${scope(active)} AND key = 'queue'`;
			if (queued) await tx.exec`UPDATE kv SET value = ${queueJson(JSON.parse(queued.value))} WHERE site = ${scope(active)} AND key = 'queue'`;
		}
		if (previous && previous.user.id !== next.user.id) {
			await tx.exec`DELETE FROM kv WHERE site = ${scope(previous)} AND key NOT IN ('queue', 'views')`;
			await tx.exec`DELETE FROM issues WHERE site = ${scope(previous)}`;
			await tx.exec`DELETE FROM lists WHERE site = ${scope(previous)}`;
		}
		if (next.oauth) {
			// A fresh grant may have narrower scopes, even on a returning OAuth account.
			const target = scope(next);
			await tx.exec`DELETE FROM kv WHERE site = ${target}
				AND key NOT IN ('queue', 'favorites', 'inboxSince', 'seen', 'search', 'views')`;
			await tx.exec`DELETE FROM issues WHERE site = ${target}`;
			await tx.exec`DELETE FROM lists WHERE site = ${target}`;

			const old = scope({ ...next, oauth: false });
			if (!previous?.oauth || previous.user.id !== next.user.id) {
				// The active token profile wins over settings from an older OAuth session.
				await tx.exec`UPDATE OR REPLACE kv SET site = ${target} WHERE site = ${old}
					AND key IN ('favorites', 'inboxSince', 'seen', 'search', 'views')`;
			}
			const pending = await tx.select<{ site: string; value: string }>`SELECT site, value FROM kv
				WHERE site IN (${old}, ${target}) AND key = 'queue' ORDER BY site = ${old}`;
			if (pending.length) {
				// Preserve unsent work, but a new OAuth grant must not inherit a prior retry decision.
				const queue = pending.flatMap(({ value }) => {
					const items: Record<string, unknown>[] = JSON.parse(value);
					return items.map(({ reviewedAt, ...entry }) => ({ ...entry, reviewRequired: true }));
				});
				await tx.exec`INSERT OR REPLACE INTO kv VALUES (${target}, 'queue', ${queueJson(queue)})`;
			}
			await tx.exec`DELETE FROM kv WHERE site = ${old}`;
			await tx.exec`DELETE FROM issues WHERE site = ${old}`;
			await tx.exec`DELETE FROM lists WHERE site = ${old}`;
		}
		await tx.exec`INSERT OR REPLACE INTO kv VALUES (${next.site}, 'me', ${JSON.stringify(profile)})`;
	});
}

/** Sign-out clears only this account's cache. */
export async function clear(account: Account) {
	const sql = await database();
	if (!sql) throw new Error('Local cleanup could not be verified.');
	const target = scope(account);
	await sql.transaction(async tx => {
		const [row] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${account.site} AND key = 'me'`;
		const profile = row && JSON.parse(row.value);
		if (profile && (scope(profile) !== target || profile.sessionId !== account.sessionId))
			throw new Error('The local sign-in changed. Reopen Jiro.');
		await tx.exec`DELETE FROM kv WHERE site = ${account.site} AND key = 'me'`;
		await tx.exec`DELETE FROM kv WHERE site = ${target}`;
		await tx.exec`DELETE FROM issues WHERE site = ${target}`;
		await tx.exec`DELETE FROM lists WHERE site = ${target}`;
	});
	clearQuickChoices(account);
}

// Never upload a locally authored query just to inspect it. List only a count
// before the user opens the review and revalidates the current grant.
export async function localViewCount(account: Account) {
	const sql = await database();
	if (!sql || !account.oauth || scope(account) !== site) return 0;
	const [row] = await sql.select<{ n: number }>`SELECT json_array_length(value) AS n
		FROM kv WHERE site = ${site} AND key = 'views' AND json_valid(value)`;
	return row?.n ?? 0;
}

export type LocalView = { id: string; name: string; jql: string };
export async function reviewLocalViews(account: Account, discard?: { index: number; expected: LocalView }) {
	const sql = await database();
	const changed = 'Local views or sign-in changed. Reopen the review.';
	const target = scope(account);
	if (!sql || !account.oauth || !account.sessionId || target !== site) throw new Error(changed);
	let views: LocalView[] = [];
	await sql.transaction(async tx => {
		const [profile] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${account.site} AND key = 'me'`;
		const owner = profile && JSON.parse(profile.value);
		if (!owner?.oauth || scope(owner) !== target || owner.sessionId !== account.sessionId) throw new Error(changed);
		const [row] = await tx.select<{ value: string }>`SELECT value FROM kv WHERE site = ${target} AND key = 'views'`;
		views = row ? JSON.parse(row.value) : [];
		if (!Array.isArray(views) || views.some(v => typeof v?.name !== 'string' || typeof v.jql !== 'string'))
			throw new Error('Unable to read the stored queries. No changes made.');
		if (!discard) return;
		const { index, expected } = discard;
		if (!views[index] || JSON.stringify(views[index]) !== JSON.stringify(expected)) throw new Error(changed);
		views.splice(index, 1);
		if (views.length) await tx.exec`UPDATE kv SET value = ${JSON.stringify(views)} WHERE site = ${target} AND key = 'views'`;
		else await tx.exec`DELETE FROM kv WHERE site = ${target} AND key = 'views'`;
	});
	return views;
}
