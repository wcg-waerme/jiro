import { env } from 'node:process';
import { validChart, type Chart } from '../shared/jira/sprint-chart.ts';

type Mode = 'oauth' | 'token';
type Outcome = 'ok' | 'missing' | 'server' | 'format' | 'network';
type Event = { source: 'jiro.sprint'; chart: Chart; auth: Mode; state: 'unavailable' | 'recovered'; reason: Outcome };

async function notify(event: Event) {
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
		console.warn('Jiro sprint alert delivery failed');
	}
}

// A bounded set of counters per process. No polling and no Jira data stored.
export function healthMonitor(send: (event: Event) => void = notify, now = Date.now) {
	const states = new Map<string, { failures: number; alerted: boolean; lastAlert: number }>();
	return (chart: Chart, auth: Mode, reason: Outcome) => {
		const key = chart + ':' + auth;
		const state = states.get(key) ?? { failures: 0, alerted: false, lastAlert: -Infinity };
		states.set(key, state);
		if (reason === 'ok') {
			state.failures = 0;
			if (!state.alerted) return;
			state.alerted = false;
			send({ source: 'jiro.sprint', chart, auth, state: 'recovered', reason });
		} else if (++state.failures >= 3 && !state.alerted && now() - state.lastAlert >= 3600000) {
			state.alerted = true;
			state.lastAlert = now();
			send({ source: 'jiro.sprint', chart, auth, state: 'unavailable', reason });
		}
	};
}

export const health = healthMonitor();

export async function inspectChart(chart: Chart, auth: Mode, res: Response) {
	if (!res.ok) {
		// Lack of access or throttling is not evidence that the endpoint has disappeared.
		if ([404, 405, 410].includes(res.status)) health(chart, auth, 'missing');
		else if (res.status >= 500) health(chart, auth, 'server');
		return;
	}
	const data = await res.clone().json().catch(() => null);
	const valid = validChart(chart, data);
	health(chart, auth, valid ? 'ok' : 'format');
	return valid;
}
