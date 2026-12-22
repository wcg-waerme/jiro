import { env } from 'node:process';
import type { Event as SprintEvent } from './chart-health.ts';
import type { ReportingError } from './privacy.ts';

type Reason = ReportingError['reason'] | 'ok';
type Source = 'jiro.privacy' | 'jiro.privacy.review';
type Event = SprintEvent | { source: Source; state: 'unavailable' | 'recovered'; reason: Reason };

export async function notify(event: Event) {
	// No URL, site, board, sprint, user, headers or response data in the event.
	console.warn(JSON.stringify(event));
	if (!env.JIRO_REPORT_ALERT_URL) return;
	try {
		const url = new URL(env.JIRO_REPORT_ALERT_URL);
		if (url.protocol !== 'https:' || url.username || url.password) throw new Error();
		const result = await fetch(url, {
			method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
			headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event)
		});
		await result.body?.cancel();
		if (!result.ok) throw new Error();
	} catch {
		console.warn('Jiro report alert delivery failed');
	}
}

// Alert on the first missed report, repeat hourly and announce recovery once.
export function privacyMonitor(send: (event: Event) => void = notify, now = Date.now, source: Source = 'jiro.privacy') {
	let last: Reason = 'ok';
	let sent = 0;
	return (reason: Reason) => {
		if (reason === last && (reason === 'ok' || now() - sent < 3_600_000)) return;
		last = reason;
		sent = now();
		send({ source, state: reason === 'ok' ? 'recovered' : 'unavailable', reason });
	};
}
