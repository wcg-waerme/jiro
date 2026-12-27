// Imported from privacy.mjs. Synthetic transport only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReportingError } from '../src/lib/server/privacy.ts';
import { notify, privacyMonitor } from '../src/lib/server/report-health.ts';
import { createWorker } from '../src/lib/server/privacy-worker.ts';

const now = Date.now();

function route(t) {
	const values = {
		JIRO_REPORT_ALERT_URL: 'https://sprints.example.invalid/events',
		JIRO_PRIVACY_ALERT_URL: 'https://alerts.example.invalid/events',
		JIRO_PRIVACY_ALERT_RECIPIENT: 'operator@example.invalid',
		JIRO_PRIVACY_ALERT_TOKEN: crypto.randomUUID()
	};
	for (const [key, value] of Object.entries(values)) {
		const previous = process.env[key];
		process.env[key] = value;
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
	return values;
}

test('a failed alert target retries the outage before recovery and keeps reviews independent', async t => {
	let time = now;
	const requests = [];
	const warnings = [];
	t.mock.method(console, 'warn', message => warnings.push(message));
	const destination = route(t);
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		const { recipient, ...event } = JSON.parse(init.body);
		requests.push({ url: String(url), redirect: init.redirect, event, recipient, ...init.headers });
		return new Response(null, { status: requests.length === 1 ? 503 : 204 });
	});
	const worker = createWorker(undefined, () => time);
	assert.equal(worker.healthy(), false);
	await worker.check(async review => { review(false); });
	assert.equal(worker.healthy(), true);
	await worker.check(async review => { review(true); });
	assert.equal(worker.healthy(), false);
	assert.ok(warnings.includes('Jiro report alert delivery failed'));
	await worker.check(async review => { review(false); });
	assert.equal(worker.healthy(), true);
	await worker.check(async review => { review(true); throw new ReportingError('no-session'); });
	assert.equal(worker.healthy(), false);
	await worker.check(async review => { review(true); });
	assert.equal(worker.healthy(), true);
	await worker.check(async review => { review(false); });
	const due = { source: 'jiro.privacy.review', state: 'unavailable', reason: 'review' };
	const reviewed = { source: 'jiro.privacy.review', state: 'recovered', reason: 'ok' };
	assert.deepEqual(requests.map(r => r.event), [
		due, due, reviewed,
		{ source: 'jiro.privacy', state: 'unavailable', reason: 'no-session' }, due,
		{ source: 'jiro.privacy', state: 'recovered', reason: 'ok' }, reviewed
	]);
	assert.ok(requests.every(r => r.url === destination.JIRO_PRIVACY_ALERT_URL && r.redirect === 'error'
		&& r.recipient === destination.JIRO_PRIVACY_ALERT_RECIPIENT && r.Authorization === 'Bearer ' + destination.JIRO_PRIVACY_ALERT_TOKEN));
	assert.equal(requests[0]['Idempotency-Key'], requests[1]['Idempotency-Key']);
	assert.ok(requests[0]['Idempotency-Key']);
	await notify({ source: 'jiro.sprint', chart: 'velocity', auth: 'oauth', reason: 'missing', state: 'unavailable' });
	assert.equal(requests.at(-1).url, destination.JIRO_REPORT_ALERT_URL);
	assert.equal(requests.at(-1).recipient, undefined);
	assert.equal(requests.at(-1).Authorization, undefined);
	assert.equal(warnings.some(text => text.includes('example.invalid')), false);
	assert.equal(warnings.some(text => text.includes(destination.JIRO_PRIVACY_ALERT_TOKEN)), false);
	time += 15 * 60_000;
	assert.equal(worker.healthy(), false);
});

test('visible backoff, stalled worker and healthy recovery without regular provider calls', async () => {
	let time = now;
	const events = [];
	const worker = createWorker(event => events.push(event), () => time);
	await worker.check(async review => { review(false); return 'throttled'; });
	assert.equal(worker.healthy(), false);
	await worker.check(async review => { review(false); });
	assert.equal(worker.healthy(), true);
	const stalled = Promise.withResolvers();
	const running = worker.check(async review => { review(false); await stalled.promise; });
	time += 15 * 60_000;
	assert.equal(worker.healthy(), false);
	stalled.resolve();
	await running;
	assert.equal(worker.healthy(), true);
	assert.deepEqual(events.map(event => event.reason), ['throttled', 'ok']);
});

test('operational events contain only bounded states, remind hourly and recover once', async () => {
	const events = [];
	let time = now;
	const health = privacyMonitor(event => events.push(event), () => time);
	await health('ok');
	await health('no-session');
	await health('no-session');
	time += 3_600_000;
	await health('no-session');
	await health('ok');
	await health('ok');
	const down = { source: 'jiro.privacy', state: 'unavailable', reason: 'no-session' };
	assert.deepEqual(events, [down, down, { source: 'jiro.privacy', state: 'recovered', reason: 'ok' }]);
});

test('missing or ambiguous privacy routing cannot fall back to sprint delivery or go healthy', async t => {
	const destination = route(t);
	const warnings = [];
	const requests = [];
	t.mock.method(console, 'warn', message => warnings.push(message));
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		requests.push(JSON.parse(init.body));
		return new Response(null, { status: 204 });
	});
	const worker = createWorker();
	const check = () => worker.check(async review => { review(false); });
	for (const change of [
		{ JIRO_PRIVACY_ALERT_URL: '' }, { JIRO_PRIVACY_ALERT_TOKEN: '' }, { JIRO_PRIVACY_ALERT_RECIPIENT: '' },
		{ JIRO_PRIVACY_ALERT_URL: 'http://example.invalid' }, { JIRO_PRIVACY_ALERT_URL: destination.JIRO_REPORT_ALERT_URL },
		{ JIRO_PRIVACY_ALERT_URL: 'https://u:pw@example.invalid/' }, { JIRO_PRIVACY_ALERT_URL: 'https://example.invalid/?token=test' },
		{ JIRO_PRIVACY_ALERT_RECIPIENT: 'a@example.invalid,b@example.invalid' },
		{ JIRO_PRIVACY_ALERT_RECIPIENT: 'a@example.invalid\r\nBcc: other@example.invalid' }
	]) {
		Object.assign(process.env, destination, change);
		await check();
		assert.equal(worker.healthy(), false);
	}
	assert.equal(requests.length, 0);
	assert.ok(warnings.every(message => !message.includes('invalid') && !message.includes(destination.JIRO_PRIVACY_ALERT_TOKEN)));
	Object.assign(process.env, destination);
	await check();
	assert.equal(worker.healthy(), true);
	assert.deepEqual(requests.map(event => event.reason), ['alert-route', 'ok']);
});

test('restart resumes failed outage and recovery acknowledgements with stable event IDs', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'jiro-alerts-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const requests = [];
	const destination = route(t);
	const warnings = [];
	t.mock.method(console, 'warn', line => warnings.push(line));
	t.mock.method(globalThis, 'fetch', async (url, init) => {
		requests.push({ id: init.headers['Idempotency-Key'], ...JSON.parse(init.body) });
		if (requests.length === 1 || requests.length === 3) throw new Error('synthetic provider body');
		return new Response(null, { status: 204 });
	});
	async function restart(failure) {
		const db = new DatabaseSync(join(dir, 'alerts.sqlite'));
		try {
			const worker = createWorker(undefined, () => now);
			await worker.check(async review => {
				review(false);
				if (failure) throw new Error('do not expose this provider error');
			}, () => db);
			const state = db.prepare('SELECT * FROM privacy_alerts').all();
			assert.ok(Object.values(destination).every(value => !JSON.stringify(state).includes(value)));
			assert.equal(state.length, worker.healthy() ? 0 : 1);
			return worker.healthy();
		} finally { db.close(); }
	}
	assert.equal(await restart(true), false);
	assert.equal(await restart(false), false);
	assert.equal(await restart(false), true);
	assert.equal(await restart(false), true);
	assert.deepEqual(requests.map(e => e.reason), ['temporary', 'temporary', 'ok', 'ok']);
	assert.equal(requests[0].id, requests[1].id);
	assert.equal(requests[2].id, requests[3].id);
	assert.notEqual(requests[0].id, requests[2].id);
	assert.ok(warnings.every(message => !message.includes('provider') && !message.includes('example.invalid')));
});

test('durable outage, 30-day subject and 90-day settings reviews recover independently', async t => {
	const { touchSettings, acknowledgeSettings } = await import('../src/lib/server/preference-review.ts');
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	const events = [];
	const check = (down, due) => {
		const worker = createWorker(event => events.push(event), () => now);
		return worker.check(async review => {
			review(due);
			if (down) throw new ReportingError('forbidden');
		}, () => db);
	};
	touchSettings(db, 'fixture', now - 90 * 86_400_000);
	await check(true, true);
	await check(true, true);
	await check(false, true);
	await check(false, false);
	acknowledgeSettings(db, 'fixture', db.prepare('SELECT anchor FROM privacy_settings').get().anchor, now);
	await check(false, false);
	assert.deepEqual(events.map(e => [e.source, e.reason]), [
		['jiro.privacy', 'forbidden'], ['jiro.privacy.review', 'review'], ['jiro.privacy.settings', 'review'],
		['jiro.privacy', 'ok'], ['jiro.privacy.review', 'ok'], ['jiro.privacy.settings', 'ok']
	]);
	assert.equal(db.prepare('SELECT count(*) AS n FROM privacy_alerts').get().n, 0);
});

for (const failed of [false, true]) test('storage returns after an outage with ' + (failed ? 'failed' : 'delivered') + ' alert', async t => {
	const db = new DatabaseSync(':memory:');
	t.after(() => db.close());
	t.mock.method(console, 'warn', () => {});
	const notifications = [];
	const worker = createWorker((e, id) => {
		notifications.push({ ...e, id });
		return !failed || notifications.length !== 1;
	}, () => now);
	const run = async review => { review(false); };
	await worker.check(run, () => { throw new Error('Storage unavailable'); });
	assert.equal(worker.healthy(), false);
	await worker.check(run, () => db);
	assert.equal(worker.healthy(), true);
	await worker.check(run, () => db);
	assert.deepEqual(notifications.map(e => e.reason), failed ? ['temporary', 'temporary', 'ok'] : ['temporary', 'ok']);
	if (failed) assert.equal(notifications[0].id, notifications[1].id);
	assert.equal(db.prepare('SELECT count(*) n FROM privacy_alerts').get().n, 0);
});
