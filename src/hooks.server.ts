import { building } from '$app/env';
import { env } from 'node:process';
import { runPrivacyReport } from '#lib/server/oauth.ts';
import { ReportingError } from '#lib/server/privacy.ts';
import { privacyMonitor } from '#lib/server/report-health.ts';

export function init() {
	if (building || env.JIRO_PRIVACY_REPORTING !== '1') return;
	const health = privacyMonitor();
	const review = privacyMonitor(undefined, Date.now, 'jiro.privacy.review');
	async function tick() {
		try {
			const result = await runPrivacyReport(due => review(due ? 'review' : 'ok'));
			health(result === 'throttled' ? result : 'ok');
		} catch (error) {
			health(error instanceof ReportingError ? error.reason : 'temporary');
		} finally {
			setTimeout(tick, 5 * 60_000).unref();
		}
	}
	void tick();
}
