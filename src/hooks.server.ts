import { building } from '$app/env';
import { env } from 'node:process';
import { runPrivacyReport } from '#lib/server/oauth.ts';

export function init() {
	if (building || env.JIRO_PRIVACY_REPORTING !== '1') return;
	async function tick() {
		try {
			await runPrivacyReport();
		} catch {
			console.warn('Personal data reporting incomplete. Check OAuth and reporting availability.');
		} finally {
			setTimeout(tick, 5 * 60_000).unref();
		}
	}
	void tick();
}
