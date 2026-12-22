// Offline staging only. Never copy the source file, its journals, or any grant.
// The enclosing backup still needs independent encryption and access control.
import { createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ensureSchedule, ensureSubjects, tag } from './privacy.ts';
import { seal, unseal } from './seal.ts';

type Binding = { id: string; site: string; key: string };
type Row = { account: string; oldest: number; inactive: number | null; due: number | null; lastSuccess: number | null };
type Snapshot = { captured: number; retry: number | null; rows: Row[] };

function requireValid(value: unknown): asserts value {
	if (!value) throw new Error('Reporting register requires reconciliation');
}
function recoveryKey(c: Binding) {
	requireValid(c.id && c.site && c.key);
	return createHmac('sha256', c.key).update(JSON.stringify(['privacy-recovery-v1', c.id, c.site])).digest('hex');
}

function timestamp(value: unknown, max = Number.MAX_SAFE_INTEGER) {
	requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max);
	return value;
}
const optional = (value: unknown, max?: number) => value === null ? null : timestamp(value, max);

// Take one consistent read without holding a transaction open across awaits.
export async function captureRegister(source: DatabaseSync, c: Binding) {
	const key = recoveryKey(c);
	const captured = Date.now();
	source.exec('BEGIN');
	let entries, retry;
	try {
		entries = source.prepare(`SELECT s.tag, s.data, s.oldest, s.inactive, p.due, p.lastSuccess
			FROM privacy_subjects s LEFT JOIN privacy p ON s.tag = p.tag`).all();
		retry = optional(source.prepare("SELECT due FROM privacy WHERE tag = 'retry'").get()?.due ?? null);
	} finally {
		source.exec('ROLLBACK');
	}
	const rows: Row[] = [];
	for (const entry of entries) {
		requireValid(typeof entry.data === 'string' && entry.data.startsWith('v1.'));
		const raw = await unseal(entry.data, c.key);
		requireValid(raw);
		const identity = JSON.parse(raw);
		requireValid(identity && Object.keys(identity).length === 1 && typeof identity.account === 'string' &&
			identity.account && identity.account !== 'unknown' && entry.tag === tag(c, identity.account));
		rows.push({ account: identity.account, oldest: timestamp(entry.oldest, captured),
			inactive: optional(entry.inactive, captured), due: optional(entry.due), lastSuccess: optional(entry.lastSuccess, captured) });
	}
	const payload = JSON.stringify({ captured, retry, rows });
	// The existing seal helper is for small payloads. Fail closed, never truncate.
	requireValid(Buffer.byteLength(payload) <= 64 * 1024);
	return seal(payload, key);
}

// The caller must check every keyed tag against trusted changes since capture.
// No default decision, no merging into an existing installation, no reusable credentials.
export async function stageRegister(target: DatabaseSync, c: Binding, snapshot: string,
	decide: (tag: string, captured: number) => 'retain' | 'erase' | undefined) {
	requireValid(snapshot.startsWith('v1.'));
	const raw = await unseal(snapshot, recoveryKey(c));
	requireValid(raw);
	const { captured, retry, rows }: Snapshot = JSON.parse(raw);
	timestamp(captured, Date.now());
	const retained = [];
	for (const row of rows) {
		const id = tag(c, row.account);
		const decision = decide(id, captured);
		requireValid(decision === 'retain' || decision === 'erase');
		if (decision === 'retain') retained.push({ id, row, data: await seal(JSON.stringify({ account: row.account }), c.key) });
	}
	target.exec('BEGIN IMMEDIATE');
	try {
		requireValid(!target.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get());
		ensureSchedule(target);
		ensureSubjects(target);
		const schedule = target.prepare('INSERT INTO privacy VALUES (?, ?, ?)');
		if (retry !== null) schedule.run('retry', retry, null);
		for (const { id, row, data } of retained) {
			target.prepare('INSERT INTO privacy_subjects (tag, data, oldest, inactive) VALUES (?, ?, ?, ?)')
				.run(id, data, row.oldest, row.inactive ?? captured);
			if (row.due !== null) schedule.run(id, row.due, row.lastSuccess);
		}
		target.exec('COMMIT');
	} catch (error) {
		target.exec('ROLLBACK');
		throw error;
	}
}
