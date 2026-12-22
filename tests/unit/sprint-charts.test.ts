import { expect, test } from 'bun:test';
import { chartRead, validChart } from '../../src/lib/shared/jira/sprint-chart.ts';
import { healthMonitor } from '../../src/lib/server/chart-health.ts';

test('chart access is limited to the exact read endpoint and applicable numeric IDs', () => {
	const chart = 'greenhopper/1.0/rapid/charts/sprintreport';
	const valid = new URLSearchParams('rapidViewId=4&sprintId=7');
	expect(chartRead('GET', chart, valid)).toBe('sprintreport');
	expect(chartRead('POST', chart, valid)).toBeUndefined();
	for (const suffix of ['/other', '/..', '?url=x', 's']) expect(chartRead('GET', chart + suffix, valid)).toBeUndefined();
	for (const params of ['rapidViewId=1', 'sprintId=1&rapidViewId=0', 'sprintId=foo&rapidViewId=2', valid + '&sprintId=2', valid + '&key=x'])
		expect(chartRead('GET', chart, new URLSearchParams(params))).toBeUndefined();
	for (const response of [null, {}, { sprint: {}, contents: {} }, { error: 'invalid' }])
		expect(validChart('sprintreport', response)).toBeFalse();
	for (const bad of [{ added: 'false' }, { column: { done: 'false' } }, { column: 'done' }, { statC: '2' }]) {
		expect(validChart('scopechangeburndownchart', { startTime: 9, endTime: 19, changes: { 10: [{ key: 'A-1', ...bad }] } })).toBeFalse();
	}
	expect(validChart('velocity', { sprints: [{ id: 2, name: 'Spring' }], velocityStatEntries: {} })).toBeFalse();
	expect(validChart('scopechangeburndownchart', { startTime: 9, endTime: 19, changes: { bad: [null] } })).toBeFalse();
});

test('three failures trigger one redacted alert per chart and authentication mode, then recovery and cooldown', () => {
	const events: unknown[] = [];
	let now = 100;
	const health = healthMonitor((event) => events.push(event), () => now);
	const bad = () => health('velocity', 'oauth', 'format');
	bad(); bad();
	health('sprintreport', 'oauth', 'network');
	health('velocity', 'token', 'missing');
	expect(events).toHaveLength(0);
	bad(); bad();
	expect(events).toEqual([{ source: 'jiro.sprint', chart: 'velocity', auth: 'oauth', state: 'unavailable', reason: 'format' }]);
	health('velocity', 'oauth', 'ok');
	health('velocity', 'oauth', 'ok');
	bad(); bad(); bad();
	expect(events).toHaveLength(2);
	expect(events[1]).toMatchObject({ state: 'recovered' });
	now += 3600001;
	bad();
	expect(events).toHaveLength(3);
});
