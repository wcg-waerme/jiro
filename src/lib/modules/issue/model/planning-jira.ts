import { me } from '#lib/modules/session/model/session.model.ts';
import { api, ref } from '#lib/shared/jira/api.ts';
import type { JiraPage, PlanningItem, PlanningKind, PlanningRow } from '#lib/shared/jira/planning-directory.ts';
import {
	goalField, planningField, planningLinks, planningResource, planningSearch, readPlanningPage
} from '#lib/shared/jira/planning.ts';
import { readGuard } from './issue-reads.ts';
import { sameSession } from './service-request.ts';

type Field = {
	id: string;
	name?: string;
	untranslatedName?: string;
	clauseNames?: string[];
	searchable?: boolean;
	schema?: { custom?: string };
};

// Names only narrow the search. Even an exact name needs a typed Townsquare
// resource in the returned field. Jira's built-in project is always a Space.
function candidate(field: Field): PlanningKind | undefined {
	if (field.schema?.custom === goalField) return 'goal';
	const names = [field.untranslatedName, field.name, ...(field.clauseNames ?? [])];
	for (const name of names) {
		if (typeof name !== 'string') continue;
		if (/^(?:Atlassian[ -]Projects?|Atlassian[ -]Projekte?|Projet Atlassian|Proyecto (?:de )?Atlassian)$/i.test(name.trim())) return 'project';
		if (/^(?:Goals|Ziele|Objectifs|Objetivos|Atlassian[ -](?:Goals|Ziele))$/i.test(name.trim())) return 'goal';
	}
}

// One live search per requested page. The full field catalog is necessary here:
// the reduced catalog used by sync contains only date, team, sprint and reviewer hints.
// Keep only the relevant field ids and schemas during one open directory.
export function jiraPages(kind: PlanningKind, target?: PlanningItem) {
	const owner = me.get();
	const current = readGuard();
	function check() {
		if (!current() || !sameSession(owner) || owner.kind !== 'cloud') throw new Error('Planning session unavailable.');
	}
	let discovery: ReturnType<typeof discover> | undefined;
	return async (cursor?: string): Promise<JiraPage> => {
		check();
		const fields = await (discovery ??= discover(kind, target));
		check();
		if (!fields) return { rows: [], missing: true };
		const query = planningSearch(fields.primary, fields.related, target?.key, cursor);
		const raw = await api('POST', 'api/2/search/jql', query);
		check();
		return fields.page(raw);
	};
}

async function discover(kind: PlanningKind, target?: PlanningItem) {
	if (target && (target.kind !== kind || planningResource.exec(target.id)?.[2] !== kind ||
		(target.field !== undefined && !planningField.test(target.field)))) throw new Error('Invalid planning link.');

	const catalog = await api<Field[]>('GET', 'api/2/field');
	if (!Array.isArray(catalog)) throw new Error('Invalid Jira field catalog.');
	const kinds = new Map<string, PlanningKind>();
	const schema: Record<string, { custom?: string }> = {};
	for (const field of catalog) {
		if (typeof field?.id !== 'string' || !planningField.test(field.id)) continue;
		if (field.searchable === false) {
			if (field.id === target?.field) return;
			continue;
		}
		const role = candidate(field);
		if (role) kinds.set(field.id, role);
		if (field.schema?.custom === goalField) schema[field.id] = field.schema;
	}
	// A link opened from an issue can come from a renamed field.
	if (target?.field) kinds.set(target.field, kind);
	const fields = [...kinds.keys()].filter(id => kinds.get(id) === kind && (!target?.field || id === target.field)).sort();
	if (!fields.length) return;
	const related = [...kinds.keys()].filter(id => kinds.get(id) !== kind).sort();
	// Ignore fields outside the query before deduplicating by resource ID.
	// A second custom field may reference the same project as the requested one.
	const requested = new Map([...fields, ...related].map(id => [id, kinds.get(id)!]));
	return { primary: fields, related, page: (raw: Parameters<typeof readPlanningPage>[0]) => parse(raw, kind, target, requested, schema) };
}

function parse(raw: Parameters<typeof readPlanningPage>[0], kind: PlanningKind, target: PlanningItem | undefined,
	kinds: Map<string, PlanningKind>, schema: Record<string, { custom?: string }>) {
	const { issues, next } = readPlanningPage(raw);
	const rows: PlanningRow[] = [];
	const requested = [...kinds.keys()];
	for (const issue of issues) {
		const values = Object.fromEntries(requested.map(id => [id, issue.fields[id]]));
		const links = planningLinks(values, schema).filter(link => kinds.get(link.field) === link.kind);
		const match = links.find(link => link.kind === kind && (!target || link.id === target.id));
		if (!match) continue;
		const cloud = planningResource.exec(match.id)?.[1];
		rows.push({ issue: ref(issue), links: links.filter(link => planningResource.exec(link.id)?.[1] === cloud) });
	}
	return { rows, next };
}
