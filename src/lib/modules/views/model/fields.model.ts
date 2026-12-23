import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { api, JiraError } from '#lib/shared/jira/api.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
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
const people = (f: any) => f.schema?.type === 'user' || f.schema?.items === 'user';
/** A role's field by Jira's English name for it, among all the site's. */
const GUESS: Record<Role, (all: any[]) => string | null> = {
	start: (all) => {
		const date = all.filter((f) => f.schema?.type === 'date');
		return (date.find((f) => /^start date$/i.test(f.name)) ?? date.find((f) => f.schema?.custom?.endsWith('jpo-custom-field-baseline-start')))?.id ?? null;
	},
	reviewer: (all) => all.find((f) => /^reviewers?$/i.test(f.name) && people(f))?.id ?? null
};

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
	const now = id ?? GUESS[role](await api('GET', 'api/2/field'));
	ROLE[role].atom.set(now);
	const ids = [teamField.get(), startField.get(), reviewerField.get(), sprintField.get()];
	await db.set('fieldIds', db.fieldIds(ids) ? ids : null);
	await db.set(ROLE[role].key, now);
	await db.clearIssues();
}

/** The Team, Start date and Reviewer fields' ids, asked of Jira the first time: a view's sync fetches them with the rest. */
export async function findFields() {
	if (teamField.get() !== undefined && sprintField.get() !== undefined) return [teamField.get(), startField.get(), reviewerField.get()];
	try {
		const all: any[] = await api('GET', 'api/2/field');
		teamField.set(all.find((f) => f.schema?.type === 'team')?.id ?? null);
		// the user's choice, else by its English name (the palette's "Start date field…" names a renamed or translated one)
		startField.set(chosen('start') ?? GUESS.start(all));
		reviewerField.set(chosen('reviewer') ?? GUESS.reviewer(all));
		sprintField.set(all.find((f) => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint')?.id ?? null);
		const ids = [teamField.get(), startField.get(), reviewerField.get(), sprintField.get()];
		if (!db.canCache() && db.fieldIds(ids)) db.set('fieldIds', ids);
		db.set('sprintField', sprintField.get());
		db.set('teamField', teamField.get());
		db.set('startField', startField.get());
		db.set('reviewerField', reviewerField.get());
	} catch (e) {
		// Jira refused (no such API): no such fields; no answer at all: asked again on the next sync
		if (e instanceof JiraError) teamField.set(null), startField.set(null), reviewerField.set(null), sprintField.set(null);
	}
	return [teamField.get(), startField.get(), reviewerField.get()];
}
