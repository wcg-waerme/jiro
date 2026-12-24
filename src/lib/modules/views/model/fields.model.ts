import { fieldHints, people, type FieldHints } from '#lib/shared/jira/field-roles.ts';
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError } from '#lib/shared/jira/api.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { sprintField } from '#lib/modules/issue/model/issue.model.ts';

/** The site's Atlassian Team field (`customfield_N`), found once; null where it has none, undefined till asked. */
export const teamField = atom<string | null | undefined>(undefined);
/** The site's Start date field (Advanced Roadmaps' Target start where there's none), found with the Team field. */
export const startField = atom<string | null | undefined>(undefined);
/** The site's Reviewer field (a user, or several), found with the Team field. */
export const reviewerField = atom<string | null | undefined>(undefined);

/** What a site's field can be told to be, where its name doesn't say so. */
export type Role = 'start' | 'reviewer';
/** The fields the user named as the site's Start date and Reviewer, by site: a renamed or translated one isn't guessed. */
export const fieldChoices = kept<Record<string, Partial<Record<Role, string>>>>('siteFields', {});
const chosen = (role: Role) => fieldChoices.get()[me.get()?.site ?? '']?.[role];
const ROLE = { start: { atom: startField, key: 'startField' }, reviewer: { atom: reviewerField, key: 'reviewerField' } };

/** The site's fields a role can be (dates, people), by name; `current`: the one it is now. */
export async function fieldsFor(role: Role): Promise<{ fields: Array<{ id: string; name: string }>; current?: string }> {
	const all: any[] = await api('GET', 'api/2/field');
	const fields = all.filter(role === 'start' ? (f) => f.schema?.type === 'date' : people).map((f) => ({ id: String(f.id), name: String(f.name) }));
	return { fields: fields.sort((a, b) => a.name.localeCompare(b.name)), current: chosen(role) };
}

/**
 * Names the site's field for a role (null: Jira's name decides again) and lets the cached issues go: they were fetched
 * without it, and a sync never fetches an unchanged issue again. The page reloads after.
 */
export async function chooseField(role: Role, id: string | null) {
	const site = me.get()!.site;
	const { [role]: _, ...rest } = fieldChoices.get()[site] ?? {};
	fieldChoices.set({ ...fieldChoices.get(), [site]: id ? { ...rest, [role]: id } : rest });
	const now = id ?? fieldHints(await api('GET', 'api/2/field'))[role];
	ROLE[role].atom.set(now);
	const ids = [teamField.get(), startField.get(), reviewerField.get(), sprintField.get()];
	await db.set('fieldIds', db.fieldIds(ids) ? ids : null);
	await db.set(ROLE[role].key, now);
	await db.clearIssues();
}

/** The Team, Start date and Reviewer fields' ids, asked of Jira the first time: a view's sync fetches them with the rest. */
let pending: { current: () => boolean; result: ReturnType<typeof loadFields> } | undefined;
export async function findFields() {
	if (teamField.get() !== undefined && sprintField.get() !== undefined) return [teamField.get(), startField.get(), reviewerField.get()];
	if (pending?.current()) return pending.result;
	const account = me.get();
	const current = () => sameSession(account);
	const result = loadFields(current).finally(() => { if (pending?.result === result) pending = undefined; });
	pending = { current, result };
	return result;
}

async function loadFields(current: () => boolean) {
	try {
		const reply = await api<any[] | { fieldHints: FieldHints }>('GET', 'api/2/field', undefined, { catalog: true });
		if (!current()) return [];
		// Older servers, token sessions and uncacheable responses return the original Jira array.
		const hints = Array.isArray(reply) ? fieldHints(reply) : reply.fieldHints;
		teamField.set(hints.team);
		startField.set(chosen('start') ?? hints.start);
		reviewerField.set(chosen('reviewer') ?? hints.reviewer);
		sprintField.set(hints.sprint);
		const ids = [teamField.get(), startField.get(), reviewerField.get(), sprintField.get()];
		if (!db.canCache() && db.fieldIds(ids)) db.set('fieldIds', ids);
		db.set('sprintField', sprintField.get());
		db.set('teamField', teamField.get());
		db.set('startField', startField.get());
		db.set('reviewerField', reviewerField.get());
	} catch (e) {
		// Jira refused (no such API): no such fields; no answer at all: asked again on the next sync
		if (current() && e instanceof JiraError) teamField.set(null), startField.set(null), reviewerField.set(null), sprintField.set(null);
	}
	return [teamField.get(), startField.get(), reviewerField.get()];
}
