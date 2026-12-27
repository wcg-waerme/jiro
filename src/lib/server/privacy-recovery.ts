import { ensureSettings, settingsFollowup } from './preference-review.ts';
// Offline only. Take logical, authenticated checkpoints without copying a session DB,
// a journal or reusable credentials. Read from a quiesced, inventoried installation.
import { createHash, createHmac } from 'node:crypto';
import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CLOUD_SITE } from '../shared/jira/oauth.ts';
import { symbols } from '../shared/jira/team-view.ts';
import { restrictedDefaults, validDefaults } from '../shared/jira/view-defaults.ts';
import { alertState, ensureAlerts } from './report-health.ts';
import { bindInventory, requireInventory, ensureSchedule, ensureSubjects, knownAccount, readGrant, tag } from './privacy.ts';
import { ensureUpgrades, ensureViews } from './recovery-catalog.ts';
import { seal, unseal } from './seal.ts';

type Binding = { id: string; site: string; key: string };
type Subject = { account: string; oldest: number; inactive: number | null; preferences?: { anchor: number; pending: number } };
type Schedule = { tag: string; due: number; lastSuccess: number | null };
type View = { cloud: string; id: string; symbol: string; revision: string; defaults: string | null };
type State = { captured: number; alerts: ReturnType<typeof alertState>; followup?: string | null };
type Snapshot = State & { subjects: Subject[]; schedules: Schedule[]; views: View[]; upgrades: string[] };
type Reconciliation = State & {
	base: string;
	subjects: (Subject | number)[]; schedules: (Schedule | number)[]; views: (View | number)[]; upgrades: string[];
};

function check(value: unknown): asserts value {
	if (!value) throw new Error('Recovery requires reconciliation');
}

export const fingerprint = (blob: string) => createHash('sha256').update(blob).digest('hex');
function recoveryKey(c: Binding, kind: 'capture' | 'reconcile') {
	check(c.id?.trim() && CLOUD_SITE.test(c.site) && c.key?.length >= 32);
	return createHmac('sha256', c.key).update(JSON.stringify(['privacy-recovery-v2', kind, c.id, c.site])).digest('hex');
}

function timestamp(value: unknown, max = Number.MAX_SAFE_INTEGER) {
	check(typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max);
	return value;
}
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function views(db: DatabaseSync) {
	const current = db.prepare('PRAGMA table_info(views)').all().some(column => column.name === 'defaults');
	const fields = current ? 'defaults' : 'NULL AS defaults';
	return db.prepare(`SELECT cloud, id, symbol, revision, ${fields} FROM views ORDER BY cloud, id`).all() as View[];
}

function inspect(rows: View[]) {
	const counts = { total: rows.length, hidden: 0, blocked: 0, hiddenBlocked: 0, invalid: 0 };
	for (const { cloud, id, symbol, revision, defaults } of rows) {
		const hidden = symbol === '';
		if (hidden) counts.hidden++;
		try {
			check(uuid.test(cloud) && /^\d{1,20}$/.test(id) && uuid.test(revision) && (hidden || symbols.some(s => s === symbol)));
			if (defaults === null) continue;
			const value = JSON.parse(defaults);
			check(validDefaults(value));
			if (restrictedDefaults(value)) {
				counts.blocked++;
				if (hidden) counts.hiddenBlocked++;
			}
		} catch {
			counts.invalid++;
		}
	}
	return counts;
}

export function inspectViews(dir: string) {
	const db = new DatabaseSync(join(dir, 'views.sqlite'), { readOnly: true });
	try {
		check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok');
		return inspect(views(db));
	} finally {
		db.close();
	}
}

async function register(db: DatabaseSync, c: Binding, captured: number) {
	check(!db.prepare('SELECT 1 FROM privacy_attempts LIMIT 1').get());
	check(!db.prepare('SELECT 1 FROM privacy_unresolved LIMIT 1').get());
	const subjects: Subject[] = [];
	const ages = new Map<string, number>();
	const activity = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='privacy_settings'").get()
		? db.prepare('SELECT anchor,pending FROM privacy_settings WHERE tag = ?') : null;
	for (const row of db.prepare('SELECT tag, data, oldest, inactive FROM privacy_subjects ORDER BY tag').all()) {
		check(typeof row.data === 'string' && row.data.startsWith('v1.'));
		const raw = await unseal(row.data, c.key);
		check(raw);
		const identity = JSON.parse(raw);
		check(identity && Object.keys(identity).length === 1 && knownAccount(identity.account) && row.tag === tag(c, identity.account));
		const oldest = timestamp(row.oldest, captured);
		ages.set(identity.account, oldest);
		const settings = activity?.get(row.tag);
		const preferences = settings && {
			anchor: settings.anchor === 0 && settings.pending === 1 ? 0 : timestamp(settings.anchor, captured),
			pending: Number(settings.pending)
		};
		check(!preferences || preferences.pending === 0 || preferences.pending === 1);
		subjects.push({ account: identity.account, oldest, inactive: row.inactive === null ? null : timestamp(row.inactive, captured), preferences });
	}
	// Verify even expired grants still on disk. A missing age or pending login needs review.
	for (const { data } of db.prepare('SELECT data FROM grants').iterate()) {
		const { grant, pending } = await readGrant(data, c);
		check(!pending && grant.site === c.site && knownAccount(grant.account));
		const collected = timestamp(grant.collected, captured);
		check((ages.get(grant.account) ?? Infinity) <= collected);
	}
	// Preserve cooldowns for erased subjects too, without their account IDs.
	const schedules = db.prepare('SELECT tag, due, lastSuccess FROM privacy ORDER BY tag').all() as Schedule[];
	for (const row of schedules) {
		check(row.tag === 'retry' ? row.lastSuccess === null : digest.test(row.tag));
		timestamp(row.due);
		if (row.lastSuccess !== null) check(timestamp(row.lastSuccess, captured) < row.due);
	}
	const followup = settingsFollowup(db);
	check(followup == null || uuid.test(followup));
	return { subjects, schedules, followup };
}

async function readState(dir: string, c: Binding): Promise<Snapshot> {
	const open: { db: DatabaseSync; version: unknown }[] = [];
	function source(name: string) {
		const db = new DatabaseSync(join(dir, name + '.sqlite'), { readOnly: true });
		const version = db.prepare('PRAGMA data_version').get()?.data_version;
		open.push({ db, version });
		db.exec('BEGIN');
		check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok');
		return db;
	}
	try {
		const grants = source('grants');
		requireInventory(grants, c);
		const alerts = alertState(grants);
		const rows = views(source('views'));
		const counts = inspect(rows);
		check(!counts.invalid && !counts.blocked);
		const upgrades = source('upgrades').prepare('SELECT identity FROM upgrades ORDER BY identity').all().map(row => {
			check(typeof row.identity === 'string' && digest.test(row.identity));
			return row.identity;
		});
		const captured = Date.now();
		const result = await register(grants, c, captured);
		for (const { db, version } of open) {
			db.exec('ROLLBACK');
			check(db.prepare('PRAGMA data_version').get()?.data_version === version);
		}
		return { captured, alerts, ...result, views: rows, upgrades };
	} finally {
		for (const { db } of open) db.close();
	}
}

export async function capture(dir: string, c: Binding) {
	const key = recoveryKey(c, 'capture');
	return seal(JSON.stringify(await readState(dir, c)), key);
}

async function decode(blob: string, key: string) {
	check(blob.startsWith('v1.'));
	const raw = await unseal(blob, key);
	check(raw);
	const result = JSON.parse(raw);
	timestamp(result.captured, Date.now());
	return result;
}

// Represent the complete verified inventory at the cutoff. Only changed rows need
// new payloads. An index refers to an identical row in this exact base checkpoint.
function changes<T>(before: T[], after: T[]) {
	const index = new Map(before.map((r, i) => [JSON.stringify(r), i]));
	return after.map(row => index.get(JSON.stringify(row)) ?? row);
}

function reconcileSchedules(before: Snapshot, after: Snapshot) {
	const current = new Map(after.schedules.map(row => [row.tag, row]));
	for (const prior of before.schedules) {
		if (prior.due > after.captured) check((current.get(prior.tag)?.due ?? 0) >= prior.due);
	}
}

// Legacy pairs omit this field. Only a verified newer cutoff can clear a marker.
function checkFollowup(before: State, after: State) {
	check(after.followup === undefined ? !before.followup : after.followup === null || uuid.test(after.followup));
}

export async function reconcile(dir: string, c: Binding, base: string) {
	const before: Snapshot = await decode(base, recoveryKey(c, 'capture'));
	const after = await readState(dir, c);
	check(after.captured >= before.captured);
	reconcileSchedules(before, after);
	checkFollowup(before, after);
	const previous = new Set(before.upgrades);
	const delta: Reconciliation = {
		base: fingerprint(base), captured: after.captured, alerts: after.alerts, followup: after.followup,
		subjects: changes(before.subjects, after.subjects),
		schedules: changes(before.schedules, after.schedules),
		views: changes(before.views, after.views),
		upgrades: after.upgrades.filter(id => !previous.has(id))
	};
	return seal(JSON.stringify(delta), recoveryKey(c, 'reconcile'));
}

function resolve<T>(base: T[], changes: (T | number)[]) {
	return changes.map(row => {
		if (typeof row !== 'number') return row;
		check(Number.isInteger(row) && row >= 0 && row < base.length);
		return base[row];
	});
}

function create(dir: string, name: string, write: (db: DatabaseSync) => void) {
	const file = join(dir, name + '.sqlite');
	closeSync(openSync(file, 'wx', 0o600));
	const db = new DatabaseSync(file);
	try {
		db.exec('BEGIN IMMEDIATE');
		write(db);
		db.exec('COMMIT');
		check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok');
	} finally {
		db.close();
	}
}

// No restore from the backup alone. Require a separately pinned digest from the
// last trusted freeze. No running instance, alternate binding or overwrite.
export async function stage(dir: string, c: Binding, base: string, delta: string, expected: string) {
	check(fingerprint(delta) === expected);
	const before: Snapshot = await decode(base, recoveryKey(c, 'capture'));
	const after: Reconciliation = await decode(delta, recoveryKey(c, 'reconcile'));
	check(after.base === fingerprint(base) && after.captured >= before.captured);
	checkFollowup(before, after);
	const rows = resolve(before.subjects, after.subjects);
	const subjects = await Promise.all(rows.map(async ({ account, oldest, inactive }) =>
		[tag(c, account), await seal(JSON.stringify({ account }), c.key), oldest, inactive ?? after.captured] as const));
	const schedules = resolve(before.schedules, after.schedules);
	const layouts = resolve(before.views, after.views);
	// A later erasure may retire a subject, never a permanent OAuth-only choice.
	const upgrades = new Set([...before.upgrades, ...after.upgrades]);
	mkdirSync(dir, { mode: 0o700 });
	try {
		create(dir, 'upgrades', db => {
			ensureUpgrades(db);
			const add = db.prepare('INSERT INTO upgrades (identity) VALUES (?)');
			for (const id of upgrades) add.run(id);
		});
		create(dir, 'views', db => {
			ensureViews(db);
			const add = db.prepare('INSERT INTO views (cloud,id,symbol,revision,defaults) VALUES (?,?,?,?,?)');
			for (const row of layouts) add.run(row.cloud, row.id, row.symbol, row.revision, row.defaults);
		});
		create(dir, 'grants', db => {
			ensureSchedule(db);
			ensureSubjects(db);
			const add = db.prepare('INSERT INTO privacy_subjects (tag,data,oldest,inactive) VALUES (?,?,?,?)');
			ensureSettings(db);
			if (after.followup) db.prepare('INSERT INTO privacy_settings_followup VALUES (1, ?)').run(after.followup);
			const settings = db.prepare('INSERT INTO privacy_settings (tag,anchor,pending) VALUES (?,?,?)');
			for (const [index, subject] of subjects.entries()) {
				add.run(...subject);
				const state = rows[index].preferences;
				settings.run(subject[0], state?.anchor ?? 0, state?.pending ?? 1);
			}
			bindInventory(db, c);
			ensureAlerts(db);
			const addAlert = db.prepare('INSERT INTO privacy_alerts (source,reason,sent,pending) VALUES (?,?,?,?)');
			for (const alert of after.alerts) addAlert.run(alert.source, alert.reason, alert.sent, alert.pending);
			alertState(db);
			const schedule = db.prepare('INSERT INTO privacy (tag,due,lastSuccess) VALUES (?,?,?)');
			for (const row of schedules) schedule.run(row.tag, row.due, row.lastSuccess);
		});
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
	return { views: layouts.length, upgrades: upgrades.size, subjects: subjects.length, schedules: schedules.length };
}
