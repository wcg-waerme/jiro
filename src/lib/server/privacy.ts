import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { seal, unseal } from './seal.ts';

// A pending callback may be between decryption and commit when an erasure arrives.
let generation = 0;
export const privacyGeneration = () => generation;

const day = 86_400_000;
const endpoint = 'https://api.atlassian.com/app/report-accounts/';
type Identity = { account: string; site: string; session: string; collected?: number };
type Session = { handle: string; session: string };
type Entry = { id: string; oldest: number; sessions: Session[] };
type Authorize = (handle: string, session: string) => Promise<string | undefined>;
type Settings = { key: string; site: string; id: string; reporter?: string; onReview?: (due: boolean) => void };
type Failure = 'no-session' | 'unauthorized' | 'forbidden' | 'temporary' | 'throttled' | 'invalid' | 'review';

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

async function readGrant(value: unknown, c: Settings) {
	const decoded = await decode(value, c);
	const grant: Identity = decoded.grant ?? decoded;
	return { grant, pending: !!decoded.grant };
}

export function ensureSubjects(db: DatabaseSync) {
	db.exec(`CREATE TABLE IF NOT EXISTS privacy_subjects (
		tag TEXT PRIMARY KEY, data TEXT NOT NULL, oldest INTEGER NOT NULL, inactive INTEGER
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

async function inventory(db: DatabaseSync, c: Settings, now: number) {
	const entries = new Map<string, Entry>();
	const known = new Set<string>();
	let review = false;
	ensureSubjects(db);
	for (const row of db.prepare('SELECT * FROM privacy_subjects').all()) {
		const { account } = await decode(row.data, c);
		checkCollection(Number(row.oldest), now);
		if (!knownAccount(account) || tag(c, account) !== row.tag) throw new ReportingError('invalid');
		known.add(account);
		entries.set(account, { id: row.tag, oldest: Number(row.oldest), sessions: [] });
	}
	db.prepare('DELETE FROM grants WHERE expires <= ?').run(now);
	const rows = db.prepare('SELECT handle, data, expires FROM grants ORDER BY expires DESC').all();
	for (const row of rows) {
		const { grant, pending } = await readGrant(row.data, c);
		if (grant.site !== c.site || !knownAccount(grant.account)) continue;
		const id = tag(c, grant.account);
		const collected = grant.collected ?? Number(row.expires) - (pending ? 600_000 : 30 * day);
		checkCollection(collected, Math.max(now, Date.now()));
		const entry: Entry = entries.get(grant.account) ?? { id, oldest: collected, sessions: [] };
		entry.oldest = Math.min(entry.oldest, collected);
		if (!pending) entry.sessions.push({ handle: String(row.handle), session: grant.session });
		entries.set(grant.account, entry);
	}
	for (const [account, entry] of entries) {
		if (entry.sessions.length) {
			if (!known.has(account)) (await prepareSubject(db, c, account, entry.oldest))();
			else db.prepare(`UPDATE privacy_subjects SET inactive = NULL, oldest = min(oldest, ?)
				WHERE tag = ? AND (inactive IS NOT NULL OR oldest > ?)`).run(entry.oldest, entry.id, entry.oldest);
		} else if (known.has(account)) {
			const row = db.prepare('UPDATE privacy_subjects SET inactive = coalesce(inactive, ?) WHERE tag = ? RETURNING inactive').get(now, entry.id);
			if (row && Number(row.inactive) <= now - 30 * day) review = true;
		} else entries.delete(account); // Unfinished login only.
	}
	return { entries, review };
}

// Never route Jira operations through a different account. Only the fixed reporting
// endpoint may use the explicitly designated reporter after the subject's sessions.
async function submit(account: string, entry: Entry, fallback: Session[], authorize: Authorize) {
	let failure: Failure = 'no-session';
	const accounts = [{ accountId: account, updatedAt: new Date(entry.oldest).toISOString() }];
	for (const s of [...entry.sessions, ...fallback]) {
		let authorization;
		try {
			authorization = await authorize(s.handle, s.session);
		} catch {
			failure = 'temporary';
			continue;
		}
		if (!authorization) continue;
		const response = await fetch(endpoint, {
			method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
			headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
			body: JSON.stringify({ accounts })
		});
		if (response.status !== 401 && response.status !== 403) return response;
		await response.body?.cancel();
		failure = response.status === 401 ? 'unauthorized' : 'forbidden';
	}
	throw new ReportingError(failure);
}

export function ensureSchedule(db: DatabaseSync) {
	db.exec('CREATE TABLE IF NOT EXISTS privacy (tag TEXT PRIMARY KEY, due INTEGER NOT NULL, lastSuccess INTEGER) STRICT');
	if (!db.prepare('PRAGMA table_info(privacy)').all().some(row => row.name === 'lastSuccess'))
		db.exec('ALTER TABLE privacy ADD COLUMN lastSuccess INTEGER');
}

export async function report(db: DatabaseSync, c: Settings, authorize: Authorize, now = Date.now()): Promise<'review' | 'throttled' | undefined> {
	ensureSchedule(db);
	const due = db.prepare('SELECT due FROM privacy WHERE tag = ?');
	const schedule = db.prepare('INSERT OR REPLACE INTO privacy (tag, due, lastSuccess) VALUES (?, ?, ?)');
	const { entries, review } = await inventory(db, c, now);
	// The absence of a session is often precisely why an inactive subject needs review.
	c.onReview?.(review);
	db.prepare('DELETE FROM privacy WHERE due <= ? AND tag NOT IN (SELECT tag FROM privacy_subjects)').run(now);
	if (due.get('retry')) return 'throttled';
	let failure: Failure | undefined;
	for (const [account, entry] of entries) {
		if (Number(due.get(entry.id)?.due) > now) continue;
		try {
			const fallback = c.reporter && c.reporter !== account ? entries.get(c.reporter)?.sessions : undefined;
			const response = await submit(account, entry, fallback ?? [], authorize);
			const at = Math.max(now, Date.now());
			if (response.status === 429 || response.status === 503) {
				schedule.run('retry', retryAt(response.headers.get('Retry-After'), at), null);
				failure = 'throttled';
				break;
			}
			if (response.status === 200) {
				const actions = (await response.json())?.accounts;
				if (!Array.isArray(actions) || actions.length !== 1 || actions[0]?.accountId !== account ||
					!['closed', 'updated'].includes(actions[0].status)) throw new ReportingError('invalid');
				// An invalid interval must never veto a verified erasure.
				await erase(db, c, account);
			} else if (response.status !== 204) throw new ReportingError(response.status >= 500 ? 'temporary' : 'invalid');
			const cycle = response.headers.get('Cycle-Period') ?? '7';
			const next = at + Number(cycle) * day;
			if (!/^[1-9]\d*$/.test(cycle) || !Number.isSafeInteger(next)) {
				// Respect the default minimum interval even on a malformed success.
				schedule.run(entry.id, at + 7 * day, at);
				throw new ReportingError('invalid');
			}
			schedule.run(entry.id, next, at);
		} catch (error) {
			failure ??= error instanceof ReportingError ? error.reason : 'temporary';
		}
	}
	if (failure) throw new ReportingError(failure);
	if (review) return 'review';
}

// Decrypt outside the write transaction. Retry if a callback, logout or rotation changed the snapshot.
async function erase(db: DatabaseSync, c: Settings, account: string) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const changes = db.prepare('SELECT total_changes() AS n').get()!.n;
		const rows = db.prepare('SELECT handle, data FROM grants').all();
		const targets = [];
		for (const row of rows) {
			const { grant } = await readGrant(row.data, c);
			if (grant.site === c.site && grant.account === account) targets.push(row.handle);
		}
		if (db.prepare('SELECT total_changes() AS n').get()!.n !== changes) continue;
		db.exec('BEGIN IMMEDIATE');
		try {
			const remove = db.prepare('DELETE FROM grants WHERE handle = ?');
			for (const handle of targets) remove.run(handle);
			db.prepare('DELETE FROM privacy_subjects WHERE tag = ?').run(tag(c, account));
			db.exec('COMMIT');
			generation++;
			return;
		} catch (error) {
			db.exec('ROLLBACK');
			throw error;
		}
	}
	throw new ReportingError('temporary');
}
