// Optional, undocumented chart formats used by Jira's own reports. Fail closed on shape changes.
export const charts = ['sprintreport', 'scopechangeburndownchart', 'velocity'] as const;
export type Chart = typeof charts[number];

export function chartRead(method: string, path: string, query: URLSearchParams) {
	if (method !== 'GET') return;
	const chart = charts.find((name) => path === 'greenhopper/1.0/rapid/charts/' + name);
	if (!chart) return;
	const keys = chart === 'velocity' ? ['rapidViewId'] : ['rapidViewId', 'sprintId'];
	if (query.size === keys.length && keys.every((key) => /^[1-9]\d{0,14}$/.test(query.get(key) ?? ''))) return chart;
}

const record = (obj: unknown): obj is Record<string, any> => !!obj && typeof obj === 'object' && !Array.isArray(obj);
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const issue = (item: unknown) => record(item) && typeof item.key === 'string' && typeof item.summary === 'string' &&
	(item.estimateStatistic?.statFieldValue?.value == null || numeric(item.estimateStatistic.statFieldValue.value));

export function validChart(chart: Chart, data: unknown): boolean {
	if (!record(data)) return false;
	switch (chart) {
		case 'sprintreport': {
			const c = data.contents;
			return record(data.sprint) && typeof data.sprint.name === 'string' && record(c) &&
				(c.issueKeysAddedDuringSprint == null || (record(c.issueKeysAddedDuringSprint) &&
					Object.values(c.issueKeysAddedDuringSprint).every((flag) => typeof flag === 'boolean'))) &&
				['completedIssues', 'issuesNotCompletedInCurrentSprint', 'puntedIssues'].every((name) =>
					Array.isArray(c[name]) && c[name].every(issue));
		}
		case 'scopechangeburndownchart':
			return numeric(data.startTime) && numeric(data.endTime) && data.endTime > data.startTime &&
				(data.completeTime == null || numeric(data.completeTime)) && record(data.changes) &&
				Object.entries(data.changes).every(([time, list]) => /^\d+$/.test(time) && numeric(+time) &&
					Array.isArray(list) && list.every((event) => record(event) && typeof event.key === 'string' &&
					(!('added' in event) || typeof event.added === 'boolean') &&
					(event.column == null || (record(event.column) && typeof event.column.done === 'boolean')) &&
					(event.statC == null || (record(event.statC) && (event.statC.newValue == null || numeric(event.statC.newValue))))));
		case 'velocity':
			return Array.isArray(data.sprints) && record(data.velocityStatEntries) && data.sprints.every((s) => {
				if (!record(s) || !Number.isSafeInteger(s.id) || typeof s.name !== 'string') return false;
				const entry = data.velocityStatEntries[s.id];
				return record(entry) && numeric(entry.estimated?.value) && numeric(entry.completed?.value);
			});
	}
}
