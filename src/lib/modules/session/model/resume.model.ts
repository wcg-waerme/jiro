import { cachePolicy } from '#lib/shared/cache-policy.ts';
import * as db from '#lib/shared/db/db.ts';
import type { Me } from '#lib/shared/jira/api.ts';
import { me, offline } from './session.model.ts';

// One login per page. A reconnect supersedes pre-disconnect probes, even in the same tab.
let account: Me | undefined;
let generation = 0;
let checking: Promise<boolean> | undefined;
let validUntil = 0;
let retired = false;

export function startSession(m: Me) {
	account = m;
	if (!m.oauth) return Promise.resolve(true);
	// A 401 during a normal Jira request also retires this login. Do not
	// mistake a display-name refresh for an account change.
	me.listen((next, previous) => {
		if (!next && previous && !retired) void retire(m).catch(() => offline.set(true));
	});
	window.addEventListener('offline', suspend);
	window.addEventListener('pagehide', suspend);
	window.addEventListener('storage', (e) => {
		if (e.key === db.barrier) void revalidate(true);
	});
	return revalidate(true);
}

function suspend() {
	generation++;
	validUntil = 0;
	checking = undefined;
	db.suspend();
}

// Never pass a user's operation through another account. The proxy checks this
// session ID, and the authenticated response identifies the actual Jira account.
async function identity(m: Me) {
	if (!m.sessionId) return 'revoked';
	try {
		const res = await fetch('/api/jira/' + new URL(m.site).host + '/api/2/myself', {
			headers: { 'X-Jiro-Session': m.sessionId }, cache: 'no-store',
			redirect: 'error', signal: AbortSignal.timeout(8000)
		});
		if (res.status === 401) return 'revoked';
		if (res.ok) {
			const user = await res.json();
			if (user.accountId) return user.accountId === m.user.id ? 'valid' : 'revoked';
		}
	} catch {}
	return 'unknown';
}

async function retire(m: Me) {
	retired = true;
	suspend();
	me.set(null);
	await db.minimize(m, false);
}

async function verify(m: Me, epoch: number) {
	const before = localStorage.getItem(db.barrier);
	const policy = await cachePolicy();
	if (epoch !== generation || retired) return false;
	if (policy === 'minimize') await db.minimize(m, true);
	if (epoch !== generation || retired) return false;
	const status = policy === 'unknown' ? 'unknown' : await identity(m);
	if (epoch !== generation || retired) return false;
	if (status === 'revoked') {
		await retire(m);
		return false;
	}
	if (policy === 'unknown' || status !== 'valid' || (policy === 'allow' && before !== localStorage.getItem(db.barrier))) {
		offline.set(true);
		return false;
	}
	db.verified(policy);
	validUntil = Date.now() + 30_000;
	return true;
}

export function revalidate(force = false): Promise<boolean> {
	if (!account?.oauth) return Promise.resolve(true);
	if (retired) return Promise.resolve(false);
	if (!force && checking) return checking;
	if (!force && Date.now() < validUntil && db.currentBarrier()) return Promise.resolve(true);
	suspend();
	navigator.serviceWorker?.controller?.postMessage({ type: 'JIRO_RECHECK_PRIVACY' });
	const epoch = generation;
	checking = verify(account, epoch).catch(() => {
		if (epoch === generation) offline.set(true);
		return false;
	}).finally(() => {
		if (epoch === generation) checking = undefined;
	});
	return checking;
}

export const sessionRetired = () => retired;
