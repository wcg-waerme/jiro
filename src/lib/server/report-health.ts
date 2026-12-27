import { env } from 'node:process';
import type { DatabaseSync } from 'node:sqlite';
import type { Event as SprintEvent } from './chart-health.ts';
import { reportFailures, type ReportingError } from './privacy.ts';

type Reason = ReportingError['reason'] | 'ok';
const channels = ['jiro.privacy', 'jiro.privacy.review', 'jiro.privacy.settings'] as const;
type Source = (typeof channels)[number];
type Event = { source: Source; state: 'unavailable' | 'recovered'; reason: Reason };

function endpoint(value?: string) {
	if (!value) return;
	try {
		const url = new URL(value);
		if (url.protocol === 'https:' && !url.username && !url.password) return url;
	} catch { /* Do not log the URL or an exception that might contain it. */ }
}

export function privacyRouteReady() {
	const url = endpoint(env.JIRO_PRIVACY_ALERT_URL);
	const sprint = endpoint(env.JIRO_REPORT_ALERT_URL);
	const recipient = env.JIRO_PRIVACY_ALERT_RECIPIENT;
	const token = env.JIRO_PRIVACY_ALERT_TOKEN;
	return !!url && !url.search && !url.hash && (!sprint || url.origin !== sprint.origin || url.pathname !== sprint.pathname)
		&& !!recipient && recipient.length <= 254 && /^[a-z\d._%+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(recipient)
		&& !!token && /^[a-z\d._~+\/-]+=*$/i.test(token);
}

async function post(url: URL, payload: unknown, headers: Record<string, string> = {}) {
	try {
		const result = await fetch(url, {
			method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
			headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload)
		});
		await result.body?.cancel();
		if (result.ok) return true;
	} catch { /* Only bounded events and a fixed delivery error belong in operational logs. */ }
	console.warn('Jiro report alert delivery failed');
	return false;
}

// Sprint monitoring has a separate, optional route and never receives privacy credentials.
export async function notify(event: SprintEvent) {
	console.warn(JSON.stringify(event));
	if (!env.JIRO_REPORT_ALERT_URL) return true;
	const url = endpoint(env.JIRO_REPORT_ALERT_URL);
	return !!url && post(url, event);
}

async function notifyPrivacy(event: Event, id: string) {
	console.warn(JSON.stringify(event));
	if (!privacyRouteReady()) return false;
	return post(new URL(env.JIRO_PRIVACY_ALERT_URL!), { ...event, recipient: env.JIRO_PRIVACY_ALERT_RECIPIENT }, {
		Authorization: 'Bearer ' + env.JIRO_PRIVACY_ALERT_TOKEN, 'Idempotency-Key': id
	});
}

type State = { reason: Reason; sent: number; pending: string | null };
export function ensureAlerts(db: DatabaseSync) {
	db.exec(`CREATE TABLE IF NOT EXISTS privacy_alerts (
		source TEXT PRIMARY KEY, reason TEXT NOT NULL, sent INTEGER NOT NULL, pending TEXT
	) STRICT`);
}

export function alertState(db: DatabaseSync) {
	if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'privacy_alerts' AND type = 'table'").get()) return [];
	const rows = db.prepare('SELECT source,reason,sent,pending FROM privacy_alerts').all() as (State & { source: Source })[];
	if (rows.length > channels.length || rows.some(r => !channels.includes(r.source) || !validState(r)))
		throw new Error('Invalid alert state.');
	return rows;
}

function validState(state: State) {
	return (state.reason === 'ok' || reportFailures.includes(state.reason)) && Number.isSafeInteger(state.sent) && state.sent >= 0
		&& (state.pending === null || /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(state.pending));
}

type Send = (event: Event, id: string) => unknown;

// At most one current state per channel. Persist intent before transport, including
// the idempotency key. A restart can then finish an outage before its recovery.
export function privacyMonitor(send: Send = notifyPrivacy, now = Date.now, source: Source = 'jiro.privacy') {
	let memory: State | undefined;
	let unsaved = false;
	return async (reason: Reason, db?: DatabaseSync) => {
		let state = memory;
		if (db) {
			ensureAlerts(db);
			state = db.prepare('SELECT reason, sent, pending FROM privacy_alerts WHERE source = ?').get(source) as State | undefined;
			if (state && !validState(state)) return false;
		}
		function save(next?: State) {
			if (db) {
				if (next) db.prepare('INSERT OR REPLACE INTO privacy_alerts VALUES (?, ?, ?, ?)').run(source, next.reason, next.sent, next.pending);
				else db.prepare('DELETE FROM privacy_alerts WHERE source = ?').run(source);
			}
			unsaved = !db;
			memory = state = next;
		}
		async function dispatch(value: Reason, id: string) {
			try {
				if (await send({ source, state: value === 'ok' ? 'recovered' : 'unavailable', reason: value }, id) === false) return false;
			} catch { return false; }
			return true;
		}
		// During a storage outage the latest alert can exist only in this process.
		// Finish any older persisted intent first, then persist our retry or recovery.
		if (db && unsaved) {
			if (state?.pending && state.pending !== memory?.pending && !await dispatch(state.reason, state.pending)) return false;
			save(memory);
		}
		async function deliver(value: Reason, id: string) {
			if (!await dispatch(value, id)) return false;
			save(value === 'ok' ? undefined : { reason: value, sent: now(), pending: null });
			return true;
		}
		if (state?.pending && !await deliver(state.reason, state.pending)) return false;
		if (!state && reason === 'ok') return true;
		if (state?.reason === reason && now() >= state.sent && now() - state.sent < 3_600_000) return true;
		const id = crypto.randomUUID();
		save({ reason, sent: now(), pending: id });
		return deliver(reason, id);
	};
}
