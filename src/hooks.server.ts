import { building } from '$app/env';
import { env } from 'node:process';
import { inventoryEnabled } from '#lib/server/minimization.ts';
import { config, expireSessions, reportingStore, runPrivacyInventory, runPrivacyReport } from '#lib/server/oauth.ts';
import { createWorker, privacyWorker } from '#lib/server/privacy-worker.ts';

export function init() {
	if (building || (!inventoryEnabled() && !config())) return;
	const reporting = env.JIRO_PRIVACY_REPORTING === '1';
	const worker = reporting ? privacyWorker : createWorker(event => console.warn(JSON.stringify(event)));
	async function tick() {
		try {
			if (reporting) await worker.check(runPrivacyReport, reportingStore);
			else if (inventoryEnabled()) await worker.check(runPrivacyInventory);
			else expireSessions();
		} catch {
			console.warn('Jiro session maintenance failed');
		} finally {
			setTimeout(tick, 5 * 60_000).unref();
		}
	}
	void tick();
}

// Keep request URLs, payloads, identifiers, upstream errors and stack traces
// out of application logs. An operator can aggregate this fixed event by status.
export function handleError({ status }: { status: number }) {
	console.error('Jiro request failed', status);
	return { message: 'Unexpected server error.' };
}
