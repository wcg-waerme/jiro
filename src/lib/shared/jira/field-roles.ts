// Field detection runs on either side of the proxy. The user's explicit choices always win in the client.
export type FieldHints = { team: string | null; start: string | null; reviewer: string | null; sprint: string | null };

export const people = (f: any) => f.schema?.type === 'user' || f.schema?.items === 'user';

export function fieldHints(all: any[]): FieldHints {
	const dates = all.filter((f) => f.schema?.type === 'date');
	const start = dates.find((f) => /^start date$/i.test(f.name)) ??
		dates.find((f) => f.schema?.custom?.endsWith('jpo-custom-field-baseline-start'));
	return {
		team: all.find((f) => f.schema?.type === 'team')?.id ?? null,
		start: start?.id ?? null,
		reviewer: all.find((f) => /^reviewers?$/i.test(f.name) && people(f))?.id ?? null,
		sprint: all.find((f) => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint')?.id ?? null
	};
}

export function fieldIds(value: unknown): value is (string | null)[] {
	return Array.isArray(value) && value.length === 4 && value.every(id =>
		id === null || (typeof id === 'string' && /^customfield_[0-9]{1,20}$/.test(id)));
}
