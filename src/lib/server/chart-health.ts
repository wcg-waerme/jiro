import { notify } from './report-health.ts';
import { validChart, type Chart } from '../shared/jira/sprint-chart.ts';

type Mode = 'oauth' | 'token';
type Outcome = 'ok' | 'missing' | 'server' | 'format' | 'network';
export type Event = { source: 'jiro.sprint'; chart: Chart; auth: Mode; state: 'unavailable' | 'recovered'; reason: Outcome };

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
