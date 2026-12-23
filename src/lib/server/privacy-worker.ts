import type { DatabaseSync } from 'node:sqlite';
import { privacyMonitor, privacyRouteReady } from './report-health.ts';
import { ReportingError } from './privacy.ts';
import { settingsDue } from './preference-review.ts';

type Pass = (onReview: (due: boolean) => void) => Promise<'review' | 'throttled' | undefined>;

// A separate observer can detect a hung pass or a failed alert transport even
// when no provider calls are due. Reviews do not imply failed reporting.
export function createWorker(send?: Parameters<typeof privacyMonitor>[0], now = Date.now) {
	const health = privacyMonitor(send, now);
	const review = privacyMonitor(send, now, 'jiro.privacy.review');
	const settings = privacyMonitor(send, now, 'jiro.privacy.settings');
	const routeReady = () => !!send || privacyRouteReady();
	let lastSuccess: number | undefined;
	return {
		async check(run: Pass, store?: () => DatabaseSync) {
			let due: boolean | undefined;
			let reason: ReportingError['reason'] | 'ok' = 'ok';
			try {
				if (await run(flag => due = flag) === 'throttled') reason = 'throttled';
			} catch (error) {
				reason = error instanceof ReportingError ? error.reason : 'temporary';
			}
			if (reason === 'ok' && !routeReady()) reason = 'alert-route';
			try {
				const db = store?.();
				// Only reporting installs supply a store. A failed preference read
				// must not suppress a reporting failure or an inactive-subject review.
				const status = await Promise.allSettled([
					health(reason, db), due === undefined ? false : review(due ? 'review' : 'ok', db),
					db ? Promise.resolve().then(() => settings(settingsDue(db, now()) ? 'review' : 'ok', db)) : true
				]);
				if (status[0].status === 'rejected') throw new Error();
				if (status.some(result => result.status === 'rejected')) console.warn('Jiro review alert storage unavailable');
				const ok = status.every(result => result.status === 'fulfilled' && result.value);
				lastSuccess = ok && reason === 'ok' ? now() : undefined;
			} catch {
				// If SQLite itself fails, never report healthy or expose an exception.
				lastSuccess = undefined;
				console.warn('Jiro privacy alert storage unavailable');
				await health('temporary');
			}
		},
		healthy() {
			if (lastSuccess === undefined || !routeReady()) return false;
			const elapsed = now() - lastSuccess;
			return elapsed >= 0 && elapsed < 15 * 60_000;
		}
	};
}

export const privacyWorker = createWorker();
