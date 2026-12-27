import { jiraCache } from './jira-cache.ts';
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { seal, unseal } from './seal.ts';
import { enrollSettings, ensureSettings, forgetSettings } from './preference-review.ts';

// A pending callback may be between decryption and commit when an erasure arrives.
let generation = 0;
export const privacyGeneration = () => generation;

// For deployments that never enabled the inventory, a single indexed sweep
// removes expired credentials and abandoned short-lived login challenges.
export function expireUntracked(db: DatabaseSync, now = Date.now()) {
	db.prepare('DELETE FROM grants WHERE expires <= ?').run(now);
}

const day = 86_400_000;
const endpoint = 'https://api.atlassian.com/app/report-accounts/';
type Identity = { account: string; site: string; session: string; collected?: number };
type Session = { handle: string; session: string };
type Entry = { id: string; oldest: number; sessions: Session[]; transient?: boolean; registered?: number };
type Authorize = (handle: string, session: string) => Promise<string | undefined>;
type Settings = { key: string; site: string; id: string; reporter?: string; onReview?: (due: boolean) => void };
export const reportFailures = ['no-session', 'unauthorized', 'forbidden', 'temporary', 'throttled', 'invalid', 'review', 'uncertain', 'unknown-age', 'alert-route'] as const;
type Failure = typeof reportFailures[number];

export class ReportingError extends Error {
	reason: Failure;
	constructor(reason: Failure) {
		super('Personal data reporting incomplete');
		this.reason = reason;
	}
}

export function knownAccount(account: unknown): account is string {
	return typeof account === 'string' && !!account.trim() && account !== 'unknown';
}

function checkCollection(time: number, now: number) {
	if (!Number.isSafeInteger(time) || time <= 0 || time > now) throw new ReportingError('invalid');
}

export function tag(c: Settings, account: string) {
	return createHmac('sha256', c.key).update(JSON.stringify(['privacy', c.id, c.site, account])).digest('hex');
}

function retryAt(value: string | null, now: number) {
	const date = value && /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value ?? '');
	return Number.isSafeInteger(date) && date > now ? date : now + 60_000;
}

async function decode(value: unknown, c: Settings) {
	const raw = typeof value === 'string' && value.startsWith('v1.') && await unseal(value, c.key);
	if (!raw) throw new ReportingError('invalid');
	return JSON.parse(raw);
}

export async function readGrant(value: unknown, c: Settings) {
	const decoded = await decode(value, c);
	const grant: Identity = decoded.grant ?? decoded;
	return { grant, pending: !!decoded.grant };
}

export function ensureSubjects(db: DatabaseSync) {
	db.exec(`CREATE TABLE IF NOT EXISTS privacy_subjects (
		tag TEXT PRIMARY KEY, data TEXT NOT NULL, oldest INTEGER NOT NULL, inactive INTEGER
	) STRICT`);
	db.exec(`CREATE TABLE IF NOT EXISTS privacy_unresolved (
		tag TEXT PRIMARY KEY, data TEXT NOT NULL, inactive INTEGER
	) STRICT`);
}

// A local queue can outlive a grant. Write only sealed identity metadata with the
// login, before the first scheduled pass or a possible immediate sign-out.
export async function prepareSubject(db: DatabaseSync, c: Settings, account: string, oldest: number) {
	if (!knownAccount(account)) throw new ReportingError('invalid');
	checkCollection(oldest, Date.now());
	ensureSubjects(db);
	const id = tag(c, account);
	const data = await seal(JSON.stringify({ account }), c.key);
	return () => {
		db.prepare(`INSERT INTO privacy_subjects (tag, data, oldest) VALUES (?, ?, ?)
			ON CONFLICT(tag) DO UPDATE SET oldest = min(oldest, excluded.oldest), inactive = NULL`).run(id, data, oldest);
	};
}

// A legacy session's expiry measures the login lifetime, not the profile request.
// Keep that gap separate even when another device contributes a reliable timestamp.
async function prepareEnrollment(db: DatabaseSync, c: Settings, grant: Identity) {
	if (grant.collected !== undefined) return prepareSubject(db, c, grant.account, grant.collected);
	const id = tag(c, grant.account);
	const data = await seal(JSON.stringify({ account: grant.account }), c.key);
	return () => db.prepare('INSERT OR IGNORE INTO privacy_unresolved (tag, data) VALUES (?, ?)').run(id, data);
}

// Make a logout synchronous with its prepared cookie replacement. A provider
// erasure during decryption must win over the prepared registration.
export async function prepareRemoval(db: DatabaseSync, c: Settings, handle: string, session?: string) {
	const row = db.prepare('SELECT data FROM grants WHERE handle = ?').get(handle);
	if (!row) return () => {};
	const { grant, pending } = await readGrant(row.data, c);
	if (pending || grant.session !== session || grant.site !== c.site || !knownAccount(grant.account))
		throw new ReportingError('invalid');
	ensureSubjects(db);
	const remember = await prepareEnrollment(db, c, grant);
	return () => {
		if (!db.prepare('SELECT 1 FROM grants WHERE handle = ?').get(handle)) return;
		remember();
		db.prepare('DELETE FROM grants WHERE handle = ?').run(handle);
	};
}

// The operator must first retire sessions lacking an acquisition time. The
// independently verified oldest surviving copy can predate every current login.
export async function reconcileAge(db: DatabaseSync, c: Settings, id: string, oldest: number) {
	const row = db.prepare('SELECT data, inactive FROM privacy_unresolved WHERE tag = ?').get(id);
	if (!row) throw new ReportingError('unknown-age');
	const { account } = await decode(row.data, c);
	if (!knownAccount(account) || tag(c, account) !== id) throw new ReportingError('invalid');
	const changes = db.prepare('SELECT total_changes() AS n');
	const before = changes.get()!.n;
	for (const { data } of db.prepare('SELECT data FROM grants').all()) {
		const { grant, pending } = await readGrant(data, c);
		if (!pending && grant.site === c.site && grant.account === account && grant.collected === undefined)
			throw new ReportingError('unknown-age');
	}
	const remember = await prepareSubject(db, c, account, oldest);
	if (changes.get()!.n !== before) throw new ReportingError('unknown-age');
	db.exec('BEGIN IMMEDIATE');
	try {
		remember();
		db.prepare('UPDATE privacy_subjects SET inactive = ? WHERE tag = ?').run(row.inactive, id);
		db.prepare('DELETE FROM privacy_unresolved WHERE tag = ?').run(id);
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

// Enroll surviving credentials before expiry can remove the only copy of their
// retrieval time. No credential, profile or user-authored text leaves this store.
export async function inventory(db: DatabaseSync, c: Settings, now: number) {
	ensureSubjects(db);
	const sessions = new Map<string, Session[]>();
	const existing = db.prepare('SELECT oldest FROM privacy_subjects WHERE tag = ?');
	const missing = db.prepare('SELECT 1 FROM privacy_unresolved WHERE tag = ?');
	for (const row of db.prepare('SELECT handle, data, expires FROM grants ORDER BY expires DESC').all()) {
		const { grant, pending } = await readGrant(row.data, c);
		if (grant.site !== c.site) continue;
		if (!pending && knownAccount(grant.account)) {
			const id = tag(c, grant.account);
			const collected = grant.collected;
			if (collected !== undefined) checkCollection(collected, Math.max(now, Date.now()));
			if (collected === undefined ? !missing.get(id) : Number(existing.get(id)?.oldest ?? Infinity) > collected) {
				const remember = await prepareEnrollment(db, c, grant);
				if (!db.prepare('SELECT 1 FROM grants WHERE handle = ?').get(row.handle)) continue;
				remember();
			}
			if (Number(row.expires) > now) {
				const list = sessions.get(id) ?? [];
				list.push({ handle: String(row.handle), session: grant.session });
				sessions.set(id, list);
			}
		}
		if (Number(row.expires) <= now) db.prepare('DELETE FROM grants WHERE handle = ?').run(row.handle);
	}

	const entries = new Map<string, Entry>();
	const unresolved = new Set<string>();
	let review = false;
	for (const table of ['privacy_unresolved', 'privacy_subjects']) {
		const mark = db.prepare(`UPDATE ${table} SET inactive = ? WHERE tag = ?`);
		for (const row of db.prepare(`SELECT * FROM ${table}`).all()) {
			const { account } = await decode(row.data, c);
			if (!knownAccount(account) || tag(c, account) !== row.tag) throw new ReportingError('invalid');
			const active = sessions.get(row.tag) ?? [];
			const inactive = active.length ? null : row.inactive ?? now;
			if (inactive !== row.inactive) mark.run(inactive, row.tag);
			if (inactive !== null && Number(inactive) <= now - 30 * day) review = true;
			if (table === 'privacy_unresolved') unresolved.add(row.tag);
			else if (!unresolved.has(row.tag)) {
				checkCollection(Number(row.oldest), Math.max(now, Date.now()));
				entries.set(account, { id: row.tag, oldest: Number(row.oldest), sessions: active });
			}
		}
	}
	enrollSettings(db);
	// A RAM-only subject never becomes a login or a durable profile. An existing
	// subject can have an earlier copy here than in the grant register.
	for (const [account, oldest] of jiraCache.people(c, Math.max(now, Date.now()))) {
		if (!knownAccount(account)) continue;
		const id = tag(c, account);
		if (unresolved.has(id)) continue;
		const entry = entries.get(account);
		if (entry) {
			if (oldest >= entry.oldest) continue;
			entry.registered = entry.oldest;
			entry.oldest = oldest;
		} else entries.set(account, { id, oldest, sessions: [], transient: true });
	}
	return { entries, review, unknownAge: unresolved.size > 0 };
}

type Attempt = { tag: string; started: number };

// Persist the intent before dispatch. A crash or an unreadable success response
// leaves the affected account on hold until the provider outcome is reconciled.
function complete(db: DatabaseSync, attempt: Attempt, apply?: () => void) {
	db.exec('BEGIN IMMEDIATE');
	try {
		const result = db.prepare('DELETE FROM privacy_attempts WHERE tag = ? AND started = ?').run(attempt.tag, attempt.started);
		if (!result.changes) throw new ReportingError('uncertain');
		apply?.();
		db.exec('COMMIT');
	} catch (error) {
		db.exec('ROLLBACK');
		throw error;
	}
}

function pause(db: DatabaseSync, until: number) {
	db.prepare(`INSERT INTO privacy (tag, due) VALUES ('retry', ?)
		ON CONFLICT(tag) DO UPDATE SET due = max(due, excluded.due)`).run(until);
}

// Never route Jira operations through a different account. Only the fixed reporting
// endpoint may use the explicitly designated reporter after the subject's sessions.
async function submit(db: DatabaseSync, c: Settings, account: string, entry: Entry, fallback: Session[], authorize: Authorize, now: number) {
	let failure: Failure = 'no-session';
	for (const s of [...entry.sessions, ...fallback]) {
		let authorization;
		try {
			authorization = await authorize(s.handle, s.session);
		} catch {
			failure = 'temporary';
			continue;
		}
		if (!authorization) continue;
		// The oldest entry can expire while authorization is in progress.
		// Another entry for the same person can still be live.
		const live = jiraCache.oldest(c, account);
		if (entry.transient && live === undefined) return;
		const oldest = Math.min(live ?? Infinity, entry.transient ? Infinity : entry.registered ?? entry.oldest);
		const accounts = [{ accountId: account, updatedAt: new Date(oldest).toISOString() }];
		const attempt = { tag: entry.id, started: Math.max(now, Date.now()) };
		const intent = db.prepare('INSERT OR IGNORE INTO privacy_attempts (tag, started, transient) VALUES (?, ?, ?)');
		if (!intent.run(attempt.tag, attempt.started, entry.transient ? clientBinding(c) : null).changes) throw new ReportingError('uncertain');
		let response;
		try {
			response = await fetch(endpoint, {
				method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
				headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
				body: JSON.stringify({ accounts })
			});
		} catch {
			throw new ReportingError('uncertain');
		}
		if (response.status !== 401 && response.status !== 403) return { response, attempt };
		jiraCache.clear(s.session);
		complete(db, attempt);
		await response.body?.cancel();
		failure = response.status === 401 ? 'unauthorized' : 'forbidden';
	}
	throw new ReportingError(failure);
}

// The sending process must never silently bootstrap a new register. This
// attests to a completed local inventory, not to the quality of the source.
export function bindInventory(db: DatabaseSync, c: Settings) {
	db.exec('CREATE TABLE IF NOT EXISTS privacy_client (slot INTEGER PRIMARY KEY CHECK(slot = 1), binding TEXT NOT NULL) STRICT');
	db.prepare('INSERT OR IGNORE INTO privacy_client VALUES (1, ?)').run(clientBinding(c));
	requireInventory(db, c);
}

const clientBinding = (c: Settings) =>
	createHmac('sha256', c.key).update(JSON.stringify(['inventory', c.site, c.id])).digest('hex');

export function requireInventory(db: DatabaseSync, c: Settings) {
	const count = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_schema WHERE type = 'table'
		AND name IN ('privacy_subjects','privacy_unresolved','privacy','privacy_attempts','privacy_settings','privacy_client')`).get()?.n;
	if (count !== 6 || db.prepare('SELECT binding FROM privacy_client WHERE slot = 1').get()?.binding !== clientBinding(c))
		throw new ReportingError('invalid');
}

export function ensureSchedule(db: DatabaseSync) {
	db.exec('CREATE TABLE IF NOT EXISTS privacy (tag TEXT PRIMARY KEY, due INTEGER NOT NULL, lastSuccess INTEGER) STRICT');
	db.exec('CREATE TABLE IF NOT EXISTS privacy_attempts (tag TEXT PRIMARY KEY, started INTEGER NOT NULL) STRICT');
	// A lost receipt for an ephemeral account can be reconciled by its keyed
	// tag and client binding after restart, without persisting the account ID.
	if (!db.prepare('PRAGMA table_info(privacy_attempts)').all().some(row => row.name === 'transient'))
		db.exec('ALTER TABLE privacy_attempts ADD COLUMN transient TEXT');
	if (!db.prepare('PRAGMA table_info(privacy)').all().some(row => row.name === 'lastSuccess'))
		db.exec('ALTER TABLE privacy ADD COLUMN lastSuccess INTEGER');
}

export async function report(db: DatabaseSync, c: Settings, authorize: Authorize, now = Date.now()): Promise<'review' | 'throttled' | undefined> {
	ensureSchedule(db);
	const due = db.prepare('SELECT due FROM privacy WHERE tag = ?');
	const held = db.prepare('SELECT tag FROM privacy_attempts WHERE tag = ?');
	const { entries, review, unknownAge } = await inventory(db, c, now);
	// The absence of a session is often precisely why an inactive subject needs review.
	c.onReview?.(review);
	db.prepare('DELETE FROM privacy WHERE due <= ? AND tag NOT IN (SELECT tag FROM privacy_subjects)').run(now);
	if (due.get('retry')) return 'throttled';
	let failure: Failure | undefined = db.prepare('SELECT 1 FROM privacy_attempts LIMIT 1').get() ? 'uncertain' : undefined;
	for (const [account, entry] of entries) {
		if (Number(due.get(entry.id)?.due) > now || held.get(entry.id)) continue;
		try {
			const fallback = c.reporter && c.reporter !== account ? entries.get(c.reporter)?.sessions : undefined;
			if (entry.transient && jiraCache.oldest(c, account) === undefined) continue;
			const result = await submit(db, c, account, entry, fallback ?? [], authorize, now);
			if (!result) continue;
			const { response, attempt } = result;
			const at = Math.max(now, Date.now());
			if (response.status === 429 || response.status === 503) {
				complete(db, attempt, () => pause(db, retryAt(response.headers.get('Retry-After'), at)));
				void response.body?.cancel().catch(() => {});
				failure = 'throttled';
				break;
			}
			if (response.status === 200) {
				const actions = (await response.json().catch(() => null))?.accounts;
				if (!Array.isArray(actions) || actions.length !== 1 || actions[0]?.accountId !== account ||
					!['closed', 'updated'].includes(actions[0].status)) throw new ReportingError('invalid');
			} else if (response.status !== 204) {
				// A gateway error can arrive after the upstream accepted our POST.
				// Only release an explicit client rejection. Timeouts remain ambiguous.
				const rejected = response.status === 400;
				if (rejected) complete(db, attempt);
				void response.body?.cancel().catch(() => {});
				throw new ReportingError(rejected ? 'invalid' : 'uncertain');
			}
			const cycle = response.headers.get('Cycle-Period') ?? '7';
			const next = at + Number(cycle) * day;
			const valid = /^[1-9]\d*$/.test(cycle) && Number.isSafeInteger(next);
			// A malformed interval must never veto a verified erasure.
			await accepted(db, c, attempt, at, valid ? next : at + 7 * day, response.status === 200);
			if (!valid) throw new ReportingError('invalid');
		} catch (error) {
			failure ??= error instanceof ReportingError ? error.reason : 'temporary';
		}
	}
	if (failure) throw new ReportingError(failure);
	if (unknownAge) throw new ReportingError('unknown-age');
	if (review) return 'review';
}

// Reconcile offline, with the worker stopped and independent evidence of the exact attempt.
// No network, no operator endpoint and no automatic release based on elapsed time.
type Evidence = { result: 'rejected'; retryUntil: number | null }
	| { result: 'unchanged' | 'closed' | 'updated'; acceptedAt: number; cycleDays: number };

export async function reconcileAttempt(db: DatabaseSync, c: Settings, attempt: Attempt, evidence: Evidence, now = Date.now()) {
	const row = db.prepare(`SELECT a.*, s.data FROM privacy_attempts a LEFT JOIN privacy_subjects s ON a.tag = s.tag
		WHERE a.tag = ? AND a.started = ?`).get(attempt.tag, attempt.started);
	if (!row) throw new ReportingError('uncertain');
	if (row.transient != null && (row.transient !== clientBinding(c) || !/^[a-f0-9]{64}$/.test(attempt.tag)))
		throw new ReportingError('invalid');
	if (row.data != null || row.transient == null) {
		const { account } = await decode(row.data, c);
		if (!knownAccount(account) || tag(c, account) !== attempt.tag) throw new ReportingError('invalid');
	}
	checkCollection(attempt.started, now);
	if (evidence.result === 'rejected') {
		const until = evidence.retryUntil;
		if (until !== null && (!Number.isSafeInteger(until) || until < attempt.started)) throw new ReportingError('invalid');
		return complete(db, attempt, () => { if (until !== null) pause(db, until); });
	}
	const { acceptedAt, cycleDays } = evidence;
	checkCollection(acceptedAt, now);
	const next = acceptedAt + cycleDays * day;
	if (!['unchanged', 'closed', 'updated'].includes(evidence.result) || acceptedAt < attempt.started ||
		!Number.isSafeInteger(cycleDays) || cycleDays < 1 || !Number.isSafeInteger(next)) throw new ReportingError('invalid');
	await accepted(db, c, attempt, acceptedAt, next, evidence.result !== 'unchanged', now);
}

async function accepted(db: DatabaseSync, c: Settings, attempt: Attempt, at: number, next: number, erase: boolean, now = at) {
	const schedule = () => db.prepare('INSERT OR REPLACE INTO privacy (tag, due, lastSuccess) VALUES (?, ?, ?)').run(attempt.tag, next, at);
	if (!erase) return complete(db, attempt, schedule);
	ensureSettings(db);
	// Decrypt outside the write transaction. Retry if a callback, logout or rotation changed the snapshot.
	for (let count = 0; count < 3; count++) {
		const changes = db.prepare('SELECT total_changes() AS n').get()!.n;
		const rows = db.prepare('SELECT handle, data FROM grants').all();
		const targets: string[] = [];
		for (const row of rows) {
			if (typeof row.handle !== 'string') throw new ReportingError('invalid');
			const { grant } = await readGrant(row.data, c);
			if (grant.site === c.site && tag(c, grant.account) === attempt.tag) targets.push(row.handle);
		}
		if (db.prepare('SELECT total_changes() AS n').get()!.n !== changes) continue;
		complete(db, attempt, () => {
			const remove = db.prepare('DELETE FROM grants WHERE handle = ?');
			for (const handle of targets) remove.run(handle);
			db.prepare('DELETE FROM privacy_subjects WHERE tag = ?').run(attempt.tag);
			forgetSettings(db, attempt.tag, Math.max(now, Date.now()));
			schedule();
		});
		jiraCache.clear();
		generation++;
		return;
	}
	throw new ReportingError('temporary');
}
