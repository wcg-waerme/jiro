import { api } from '#lib/shared/jira/api.ts';
import type { Opt } from '#lib/shared/jira/fields.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { open } from './issue.model.ts';
import { screenField, type ScreenField } from './screen-field.ts';

const metaList = (r: any, cloud: string): any[] => r[cloud] ?? r.values ?? [];

/**
 * The issue types a project's create screen offers. Sub-tasks need a parent: left out, or with `child` (an issue made
 * under another) first, the others after them (an epic's issues are of those).
 */
export async function issueTypes(project: string, child = false): Promise<Opt[]> {
	const r = await api('GET', `api/2/issue/createmeta/${encodeURIComponent(project)}/issuetypes?maxResults=100`);
	return metaList(r, 'issueTypes')
		.filter((t) => child || !t.subtask)
		.sort((a, b) => Number(!!b.subtask) - Number(!!a.subtask))
		.map((t) => ({ id: String(t.id), name: t.name, icon: t.iconUrl }));
}

/** The fields a project's create screen has for an issue type, by id. */
export async function createFields(project: string, type: string): Promise<Record<string, ScreenField>> {
	const r = await api('GET', `api/2/issue/createmeta/${encodeURIComponent(project)}/issuetypes/${encodeURIComponent(type)}?maxResults=200`);
	const fields: Record<string, ScreenField> = {};
	for (const raw of metaList(r, 'fields')) {
		const id = raw.fieldId ?? raw.key;
		if (!id || id === 'comment') continue;
		const { field, supported } = screenField(raw);
		if (supported) fields[id] = field;
		// Still explain why a required field cannot be completed here.
		else if (field.required) fields[id] = { name: field.name || id, required: true, schema: {} };
	}
	return fields;
}

/**
 * Creates an issue from its fields as Jira takes them and answers its key. Not queued offline: the issue has no key to
 * show until Jira gives it one.
 */
export async function create(fields: Record<string, unknown>): Promise<string> {
	const r = await api('POST', `api/${me.get()?.kind === 'cloud' ? 3 : 2}/issue`, { fields });
	await open(r.key);
	return r.key;
}
