import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { unseal } from './seal.ts';

// A pending callback may be between decryption and commit when an erasure arrives.
// Fail concurrent sign-ins closed rather than retaining identifiers for erased accounts.
let generation = 0;
export const privacyGeneration = () => generation;

const day = 86_400_000;
const endpoint = 'https://api.atlassian.com/app/report-accounts/';

type Identity = { account: string; site: string; session: string; collected?: number };
type Entry = { id: string; oldest: number; sessions: { handle: string; session: string }[] };
type Authorize = (handle: string, session: string) => Promise<string | undefined>;
type Settings = { key: string; site: string; id: string };

// Keep the schedule beside the grants, never in a backup. No additional clear-text account IDs.
function tag(c: Settings, account: string) {
	return createHmac('sha256', c.key).update(JSON.stringify(['privacy', c.id, c.site, account])).digest('hex');
}

function retryAt(value: string | null, now: number) {
	const date = value && /^\d+$/.test(value) ? now + Number(value) * 1000 : Date.parse(value ?? '');
	return Number.isSafeInteger(date) && date > now ? date : now + 60_000;
}

async function inventory(db: DatabaseSync, c: Settings, now: number) {
	const entries = new Map<string, Entry>();
	db.prepare('DELETE FROM grants WHERE expires <= ?').run(now);
	const rows = db.prepare('SELECT handle, data, expires FROM grants ORDER BY expires DESC').all();
	for (const row of rows) {
		const text = String(row.data);
		const raw = text.startsWith('v1.') && await unseal(text, c.key);
		if (!raw) throw new Error('Unreadable grant');
		const decoded = JSON.parse(raw);
		const pending = !!decoded.grant;
		const grant: Identity = pending ? decoded.grant : decoded;
		if (grant.site !== c.site || !grant.account || grant.account === 'unknown') continue;
		const id = tag(c, grant.account);
		// Legacy sessions have a fixed lifetime. Token rotation never extends that deadline.
		const collected = grant.collected ?? Number(row.expires) - (pending ? 600_000 : 30 * day);
		const entry: Entry = entries.get(grant.account) ?? { id, oldest: collected, sessions: [] };
		entry.oldest = Math.min(entry.oldest, collected);
		if (!pending) entry.sessions.push({ handle: String(row.handle), session: grant.session });
		entries.set(grant.account, entry);
	}
	return entries;
}

// Use the affected account's own 3LO session. Never send other users' identities with that token.
export async function report(db: DatabaseSync, c: Settings, authorize: Authorize, now = Date.now()) {
	db.exec('CREATE TABLE IF NOT EXISTS privacy (tag TEXT PRIMARY KEY, due INTEGER NOT NULL) STRICT');
	const due = db.prepare('SELECT due FROM privacy WHERE tag = ?');
	const schedule = db.prepare('INSERT OR REPLACE INTO privacy VALUES (?, ?)');
	db.prepare('DELETE FROM privacy WHERE due <= ?').run(now);
	const entries = await inventory(db, c, now);
	if (due.get('retry')) return;
	let failed = false;
	for (const [account, entry] of entries) {
		if (due.get(entry.id) || !entry.sessions.length) continue;
		try {
			let authorization;
			for (const s of entry.sessions) {
				authorization = await authorize(s.handle, s.session);
				if (authorization) break;
			}
			if (!authorization) {
				// A revoked refresh can remove the last copy. A retained grant still needs attention.
				const exists = db.prepare('SELECT 1 FROM grants WHERE handle = ?');
				if (entry.sessions.some(s => exists.get(s.handle))) failed = true;
				continue;
			}
			const accounts = [{ accountId: account, updatedAt: new Date(entry.oldest).toISOString() }];
			const response = await fetch(endpoint, {
				method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
				headers: { Authorization: authorization, 'Content-Type': 'application/json', Accept: 'application/json' },
				body: JSON.stringify({ accounts })
			});
			if (response.status === 429 || response.status === 503) {
				schedule.run('retry', retryAt(response.headers.get('Retry-After'), Date.now()));
				failed = true;
				break;
			}
			const days = Number(response.headers.get('Cycle-Period') ?? 7);
			if (!Number.isSafeInteger(days) || days < 1 || !Number.isSafeInteger(now + days * day))
				throw new Error('Invalid reporting period');
			if (response.status === 200) {
				const actions = (await response.json()).accounts;
				if (!Array.isArray(actions) || actions.length !== 1 || actions[0].accountId !== account ||
					!['closed', 'updated'].includes(actions[0].status)) throw new Error('Invalid reporting response');
				// Both actions require erasure. Reauthorize to acquire fresh data. A concurrent refresh
				// cannot restore the row because it updates only a matching existing handle.
				await erase(db, c, account);
			} else if (response.status !== 204) throw new Error('Reporting refused');
			schedule.run(entry.id, Math.max(now, Date.now()) + days * day);
		} catch {
			failed = true;
		}
	}
	if (failed) throw new Error('Personal data reporting incomplete');
}

// Decrypt outside the write transaction. Retry if a callback, logout or rotation changed the snapshot.
async function erase(db: DatabaseSync, c: Settings, account: string) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const changes = db.prepare('SELECT total_changes() AS n').get()!.n;
		const rows = db.prepare('SELECT handle, data FROM grants').all();
		const targets = [];
		for (const row of rows) {
			const text = String(row.data);
			const raw = text.startsWith('v1.') && await unseal(text, c.key);
			if (!raw) throw new Error('Unreadable grant');
			const decoded = JSON.parse(raw);
			const grant: Identity = decoded.grant ?? decoded;
			if (grant.site === c.site && grant.account === account) targets.push(row.handle);
		}
		if (db.prepare('SELECT total_changes() AS n').get()!.n !== changes) continue;
		db.exec('BEGIN IMMEDIATE');
		try {
			const remove = db.prepare('DELETE FROM grants WHERE handle = ?');
			for (const handle of targets) remove.run(handle);
			db.exec('COMMIT');
			generation++;
			return;
		} catch (error) {
			db.exec('ROLLBACK');
			throw error;
		}
	}
	throw new Error('Grant inventory changed');
}
