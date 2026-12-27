import { ref, type Issue, type Ref } from './api.ts';

export type PlanningLink = {
	field: string;
	id: string;
	kind: 'goal' | 'project';
	label: string;
	key?: string;
};
export type LinkedWork = { issue: Ref; projects: PlanningLink[] };
type Schema = Record<string, { custom?: string }>;
type Fields = Record<string, unknown>;

// Jira's system "project" is a Space. A display name, an issue key or a field
// named "Goals" is not evidence of an Atlassian Home relationship.
const customField = /^customfield_([1-9]\d{0,18})$/;
const resource = /^ari:cloud:townsquare:([a-zA-Z0-9][a-zA-Z0-9-]{0,127}):(goal|project)\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})$/;
const goalField = 'com.atlassian.jira.plugin.system.customfieldtypes:goals';
const validKey = (key: unknown): key is string => typeof key === 'string' && /^[A-Z][A-Z0-9_]{0,63}-\d{1,20}$/.test(key);

function linkOf(field: string, value: unknown, goals: boolean): PlanningLink | undefined {
	// The Cloud Goals field can be an array of objects with only an ARI in id.
	// Plain text is never a link outside the specific native field type.
	const entry = value && typeof value === 'object' ? value as Record<string, unknown> : {};
	const id = goals && typeof value === 'string' ? value : entry.ari ?? entry.id;
	if (typeof id !== 'string') return;
	const match = resource.exec(id);
	if (!match || (goals && match[2] !== 'goal')) return;
	const kind = match[2] === 'goal' ? 'goal' : 'project';
	// Teamwork Graph also documents project ARIs whose path ends in a key.
	const key = validKey(match[3]) ? match[3] : validKey(entry.key) ? entry.key : undefined;
	const name = typeof entry.name === 'string' && entry.name.trim();
	return { field, id, kind, key, label: name || key || match[3].slice(0, 8) };
}

export function planningLinks(fields: Fields, schema?: Schema) {
	const entries = new Map<string, PlanningLink>();
	for (const [field, raw] of Object.entries(fields)) {
		if (!customField.test(field) || !raw) continue;
		const goals = schema?.[field]?.custom === goalField;
		for (const value of Array.isArray(raw) ? raw : [raw]) {
			const link = linkOf(field, value, goals);
			if (link && !entries.has(link.id)) entries.set(link.id, link);
		}
	}
	return [...entries.values()].sort((a, b) => Number(a.kind === 'project') - Number(b.kind === 'project'));
}

// Attach context to an opened issue's live property table only. Neither the
// ARIs nor the related search results go into the issue cache or a saved View.
type Context = { links: PlanningLink[]; current: () => boolean };
const contexts = new WeakMap<NonNullable<Issue['props']>, Context>();

export function attachPlanning(issue: Issue, raw: { fields: Fields; schema?: Schema }, current: () => boolean) {
	const links = planningLinks(raw.fields, raw.schema);
	if (!links.length) return;
	const props = issue.props ??= {};
	for (const { field } of links) delete props[field]; // avoid a second, generic copy of the label
	contexts.set(props, { links, current });
}

export function planningOf(issue: Issue) {
	const context = issue.props && contexts.get(issue.props);
	return context?.current() ? context.links : [];
}

// Optimistic edits copy the property table. Carry over the existing access
// fence for unrelated edits only. Fresh server responses never inherit it.
export function withPlanning(issue: Issue, props: NonNullable<Issue['props']>) {
	const context = issue.props && contexts.get(issue.props);
	if (context?.current() && !context.links.some(link => Object.hasOwn(props, link.field))) contexts.set(props, context);
	return props;
}

// A goal/project key can narrow JQL. Some responses expose only an ARI,
// which isn't a JQL key. Fetch one bounded page of the specific field and
// require an exact ARI match in both cases. Never search by label.
export function planningQuery(target: PlanningLink, projects: string[], nextPageToken?: string) {
	const field = customField.exec(target.field)?.[1];
	if (!field || resource.exec(target.id)?.[2] !== target.kind) throw new Error('Invalid planning link.');
	const predicate = validKey(target.key) ? '= "' + target.key + '"' : 'IS NOT EMPTY';
	const related = target.kind === 'goal' ? projects.filter(id => customField.test(id)) : [];
	return {
		jql: 'cf[' + field + '] ' + predicate + ' ORDER BY updated DESC, key ASC',
		fields: ['summary', 'status', 'issuetype', ...new Set([target.field, ...related])],
		maxResults: 50, nextPageToken
	};
}

type RawPage = { issues?: { key?: string; fields?: Fields }[]; nextPageToken?: string; isLast?: boolean };

export function planningPage(page: RawPage, target: PlanningLink, source: string) {
	if (!Array.isArray(page?.issues) || (page.isLast === false && !page.nextPageToken) ||
		(page.nextPageToken != null && typeof page.nextPageToken !== 'string'))
		throw new Error('Incomplete linked work page.');
	const rows: LinkedWork[] = [];
	const site = resource.exec(target.id)?.[1];
	const schema = target.kind === 'goal' ? { [target.field]: { custom: goalField } } : undefined;
	for (const row of page.issues) {
		if (!row?.fields || !validKey(row.key) || row.key === source || typeof row.fields.summary !== 'string') continue;
		const links = planningLinks(row.fields, schema);
		if (!links.some(link => link.id === target.id && link.field === target.field)) continue;
		const projects = links.filter(link => target.kind === 'goal' && link.kind === 'project' && resource.exec(link.id)?.[1] === site);
		rows.push({ issue: ref(row), projects });
	}
	const next = page.isLast !== true && page.nextPageToken || undefined;
	return { rows, next };
}
