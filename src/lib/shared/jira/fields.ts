// Which of an issue's other fields show, with no list of field names: Jira's own signals (only fields its edit screen
// has, so computed and internal ones like Rank, Votes, Development stay out) and how the project fills each field.
import { items, type Cat, type Item, type Prop, type User } from './api.ts';
import { assetFieldType } from './assets.ts';

/** A field of a project's issue type, from Jira's edit screen, with how its recent issues fill it. */
export type Field = {
	name: string;
	/** `custom`: a custom field's plugin type (Jira Software's sprint). */
	schema: { type?: string; items?: string; custom?: string };
	/** Share of the sample that has it filled. */
	fill: number;
	/** How many different values the sample has (counted up to 50). */
	distinct: number;
	/** The value, when every filled issue has the same one. */
	only?: string;
	/** Share filled among the sample's issues in each status category: a field is filled at a stage of the work. */
	stage?: Partial<Record<Cat, number>>;
};
/**
 * What Jiro knows of a project's issue type: `n` issues sampled at `at`, `stages` of them in each status category, and
 * the fields the user pinned in Jira's own issue view (Cloud).
 */
export type Meta = { at: number; n: number; stages?: Partial<Record<Cat, number>>; fields: Record<string, Field>; pinned?: string[] };

/**
 * The field ids in Jira's pinned-fields preference, however it comes: a JSON list, a JSON string of one, ids or ARIs
 * ending in one (the Team field). Anything else: none.
 */
export function pinsOf(v: unknown): string[] {
	if (typeof v === 'string') {
		try {
			return pinsOf(JSON.parse(v));
		} catch {
			return v.split(',').map((x) => x.trim().match(/(customfield_\d+|[a-z]+)$/i)?.[1] ?? '').filter(Boolean);
		}
	}
	if (Array.isArray(v)) return v.flatMap((x) => (typeof x === 'string' ? pinsOf(x) : []));
	return [];
}
export type Row = { id: string; name: string; items: Item[]; schema: Field['schema'] };

/** A value's identity, to count different ones. */
export const sig = (it: Item[]) => it.map((i) => i.user?.id ?? i.key ?? i.at ?? i.text).join('|');

/** Each field's fill (overall and per status category) and spread over `raws`, issues searched with these fields and status. */
export function stats(raws: any[], fields: Record<string, Pick<Field, 'name' | 'schema'>>): Omit<Meta, 'at'> {
	const cat = (r: any): Cat => r.fields?.status?.statusCategory?.key ?? 'new';
	const stages: Partial<Record<Cat, number>> = {};
	for (const r of raws) stages[cat(r)] = (stages[cat(r)] ?? 0) + 1;
	const out: Record<string, Field> = {};
	for (const [id, f] of Object.entries(fields)) {
		const seen = new Set<string>();
		const filled: Partial<Record<Cat, number>> = {};
		for (const r of raws) {
			const it = items(r.fields?.[id], f.schema);
			if (!it.length) continue;
			filled[cat(r)] = (filled[cat(r)] ?? 0) + 1;
			if (seen.size < 50) seen.add(sig(it));
		}
		const total = Object.values(filled).reduce((a, b) => a + b, 0);
		const stage = Object.fromEntries(Object.entries(stages).map(([c, n]) => [c, (filled[c as Cat] ?? 0) / n]));
		out[id] = { ...f, fill: raws.length ? total / raws.length : 0, distinct: seen.size, only: seen.size === 1 ? [...seen][0] : undefined, stage };
	}
	return { n: raws.length, stages, fields: out };
}

// ponytail: fixed thresholds, picked on one real project (VN): tune when another project shows too much or too little
const SAMPLE = 10; // fewer issues than this and the stats say nothing
const MOST = 0.5; // filled on most issues at this stage, an empty field is worth showing empty
const ALL = 0.9; // filled this often with one value, it is the default, not information

/**
 * The issue's fields in two piles. Shown: filled with something that tells (not the one value every issue has), and
 * empty ones most of the project's issues at the same stage (`cat`) have filled. Under More: the rest. Shown ones go by how often the project fills them, so
 * they keep their places from issue to issue (filled before empty). `own`: what Jiro shows itself, by name and sig, so a
 * same-named field with the same value (or none) doesn't show twice. An empty field Jiro can't edit is no invitation:
 * under More, and so is an empty one named as a filled one (a custom "Components" beside Jira's): two fields of one
 * name that both show get the custom one called "(custom)". `pinned`: fields the user keeps shown whatever the stats say. No meta yet: nothing, rather than flashing
 * fields that then hide.
 */
export function arrange(props: Record<string, Prop> = {}, meta?: Meta, own: Record<string, string> = {}, cat?: Cat, pinned: readonly string[] = []): { shown: Row[]; more: Row[] } {
	const shown: Array<Row & { fill: number }> = [];
	const more: Row[] = [];
	if (!meta) return { shown, more };
	pinned = [...pinned, ...(meta.pinned ?? [])];
	const enough = meta.n >= SAMPLE;
	// a field under the same name with the same value as one already on screen (a custom "Labels" next to labels)
	const seen = new Set(Object.entries(own).map(([name, v]) => `${name}\n${v}`));
	const nameOf = (id: string) => props[id]?.name ?? meta.fields[id].name;
	const ids = Object.keys(meta.fields);
	const filled = new Set(ids.filter((id) => props[id]?.items.length).map(nameOf));
	// ponytail: "(custom)" tells a custom field from Jira's own; two custom fields of one name stay alike
	const named = (id: string) => (id.startsWith('customfield_') && ids.some((x) => x !== id && nameOf(x) === nameOf(id)) ? `${nameOf(id)} (custom)` : nameOf(id));
	for (const [id, f] of Object.entries(meta.fields)) {
		const row = { id, name: named(id), items: props[id]?.items ?? [], schema: f.schema, fill: f.fill };
		const twin = `${nameOf(id)}\n${sig(row.items)}`;
		const pin = pinned.includes(id);
		if (!pin && (seen.has(twin) || (!row.items.length && nameOf(id) in own))) continue;
		seen.add(twin);
		if (!pin && !row.items.length && filled.has(nameOf(id))) {
			more.push(row);
			continue;
		}
		// at the issue's stage when the sample has enough issues there: a new issue has no MR url yet, a done one does
		const usual = cat && (meta.stages?.[cat] ?? 0) >= SAMPLE ? (f.stage?.[cat] ?? 0) : f.fill;
		const tells = row.items.length ? !(enough && f.fill >= ALL && f.distinct <= 1 && sig(row.items) === f.only) : enough && usual >= MOST && !!editor(f.schema);
		(pin || tells ? shown : more).push(row);
	}
	// filled first, then the empty invitations; each by how often the project fills it
	shown.sort((a, b) => Number(!a.items.length) - Number(!b.items.length) || b.fill - a.fill || a.name.localeCompare(b.name));
	more.sort((a, b) => Number(!a.items.length) - Number(!b.items.length) || a.name.localeCompare(b.name));
	return { shown, more };
}

/**
 * A changelog item not worth a line: a custom field the edit screen doesn't have (Rank, Development…) or whose value
 * is the same on every issue. Jiro's own fields (no customfield_ id) always tell. No meta yet: everything shows.
 */
export function quiet(id: string | undefined, meta?: Meta) {
	if (!meta || !id?.startsWith('customfield_')) return false;
	const f = meta.fields[id];
	return !f || (meta.n >= SAMPLE && f.fill >= ALL && f.distinct <= 1);
}

/** A value Jira offers for a field (its edit screen's allowedValues): an option, a version, a component, a priority. */
export type Opt = { id: string; name: string; icon?: string };
/**
 * How a field is edited, by its schema: a picker of one or many choices, labels, a person, a date, a number, text, an
 * Atlassian team or a sprint (their choices are Jira's JQL suggestions: the edit screen has none).
 */
export type Editor = 'option' | 'options' | 'labels' | 'user' | 'date' | 'number' | 'text' | 'team' | 'sprint';

const CHOICE = new Set(['option', 'priority', 'version', 'component', 'resolution']);

/** The editor for a field's schema; null where Jiro only shows (cascading options, anything unknown). */
export function editor(s: Field['schema']): Editor | null {
	if (s.custom === assetFieldType) return null;
	if (s.type === 'team') return 'team';
	if (s.custom?.endsWith(':gh-sprint')) return 'sprint';
	if (CHOICE.has(s.type ?? '')) return 'option';
	if (s.type === 'array') return CHOICE.has(s.items ?? '') ? 'options' : s.items === 'string' ? 'labels' : null;
	return s.type === 'user' || s.type === 'date' || s.type === 'number' ? s.type : s.type === 'string' ? 'text' : null;
}

/** A field's new value: what Jira takes (`body`) and the items that show at once. */
export type Change = { body: unknown; items: Item[] };

/** A change of each kind of editor, from what its control gives. */
export const change = {
	option: (o: Opt | null): Change => ({ body: o && { id: o.id }, items: o ? [{ text: o.name, icon: o.icon }] : [] }),
	// Jira takes a team by its id alone
	team: (o: Opt | null): Change => ({ body: o?.id ?? null, items: o ? [{ text: o.name, icon: o.icon }] : [] }),
	// a sprint by its number: the issue moves to it (out of the open one it was in)
	sprint: (o: Opt | null): Change => ({ body: o ? Number(o.id) : null, items: o ? [{ text: o.name }] : [] }),
	options: (os: Opt[]): Change => ({ body: os.map((o) => ({ id: o.id })), items: os.map((o) => ({ text: o.name })) }),
	labels: (ls: string[]): Change => ({ body: ls, items: ls.map((text) => ({ text })) }),
	// Cloud names people by account id, Server/DC by user name
	user: (u: User | null, cloud: boolean): Change => ({ body: u && (cloud ? { accountId: u.id } : { name: u.id }), items: u ? [{ user: u }] : [] }),
	date: (d: string): Change => ({ body: d || null, items: d ? [{ at: d }] : [] }),
	number: (v: string): Change => (v.trim() === '' || isNaN(Number(v)) ? { body: null, items: [] } : { body: Number(v), items: [{ text: String(Number(v)) }] }),
	text: (v: string): Change => ({ body: v.trim() || null, items: items(v.trim()) })
};

/**
 * The change that puts a field back to `items`, as it showed before an edit: options found again by name among
 * `options`. Null where the items don't say enough (a team or sprint is set by an id they don't keep).
 */
export function rebuild(kind: Editor, items: Item[], options: Opt[] = [], cloud = true): Change | null {
	const first = items[0];
	const byName = (it: Item) => options.find((o) => o.name === it.text);
	switch (kind) {
		case 'text':
			return change.text(first?.text ?? first?.key ?? '');
		case 'number':
			return change.number(first?.text ?? '');
		case 'date':
			return change.date(first?.at?.slice(0, 10) ?? '');
		case 'user':
			return change.user(first?.user ?? null, cloud);
		case 'labels':
			return change.labels(items.map((i) => i.text ?? ''));
		case 'option':
			return first && !byName(first) ? null : change.option(first ? byName(first)! : null);
		case 'options': {
			const found = items.map(byName);
			return found.every(Boolean) ? change.options(found as Opt[]) : null;
		}
		default:
			return null;
	}
}
