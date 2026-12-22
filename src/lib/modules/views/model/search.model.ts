import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { splitQuery, type View } from '#lib/shared/jira/api.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { teamField, reviewerField } from './fields.model.ts';
import { invalidate, sync } from './view-sync.model.ts';

/** Restored with this site's cache only for the account that ran the search. */
export const searched = atom('');
export const advancedSearch = atom(false);
export const SEARCH_LIFETIME = 4 * 60 * 60 * 1000;

// JQL reads as JQL by its operators; anything else is Jira's text search, as a prefix (the palette's way)
const JQL = /[=~<>]|\w\(|\border\s+by\b|\bis\s+(not\s+)?(?:empty|null)\b|\bin\s*\(|^\s*\(*\s*(?:\w+|cf\[\d+\]|"[^"]+"|'[^']+')\s+(?:was|changed)\b/i;

/**
 * Search's fields, Jira's basic search: values of each, any of them; all fields. A person (Assignee, Reporter,
 * Reviewer): an id, `me` or `none`. Team and Reviewer: in the site's field (none: the field is left out).
 */
export type Criteria = Partial<Record<'project' | 'issuetype' | 'status' | 'statusCategory' | 'priority' | 'assignee' | 'reporter' | 'reviewer' | 'labels' | 'team', string[]>>;
export const criteria = atom<Criteria>({});

const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
/** The fields whose values are people: `me` and `none` stand for currentUser() and EMPTY. */
const PERSON: string[] = ['assignee', 'reporter', 'reviewer'];
const value = (field: string, v: string) => (PERSON.includes(field) && v === 'me' ? 'currentUser()' : PERSON.includes(field) && v === 'none' ? 'EMPTY' : quote(v));

/**
 * The Search view of `q` and the fields: words are Jira's text search, as a prefix (the palette's way); JQL goes as it
 * is, the fields joined to it with AND, before its ORDER BY. Nothing typed or chosen: no JQL, nothing to sync.
 */
export function searchView(q: string, c: Criteria = {}): View {
	const t = q.trim();
	const typed = JQL.test(t);
	const { where: w, order } = splitQuery(asJql(t));
	const fields = Object.entries(c)
		.filter(([f, v]) => v?.length && jqlName(f as Field))
		.map(([f, v]) => `${jqlName(f as Field)} in (${v!.map((x) => value(f, x)).join(', ')})`);
	const where = w?.trim();
	// typed JQL in brackets: its ORs stay its own
	const jql = [where && typed && fields.length ? `(${where})` : where, ...fields].filter(Boolean).join(' AND ');
	return { id: 'search', name: 'Search', jql: jql && `${jql} ORDER BY ${order?.trim() || 'updated DESC'}` };
}

type Field = keyof Criteria;
/** A Search field's name in JQL: Team and Reviewer by the site's field's id (none where the site has no such field). */
export function jqlName(f: Field) {
	const id = f === 'team' ? teamField.get() : f === 'reviewer' ? reviewerField.get() : f;
	return id && f !== id ? `cf[${id.replace('customfield_', '')}]` : id || null;
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `name in (…)`, its list may hold a quoted ")" or a call (currentUser()); or `name = value`, one value: quoted, a call
// or a word (`!=` is no choice); a person's `name is EMPTY` too, the same as `in (EMPTY)`
const literal = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\w+\(\)|[\w.-]+)`;
const clauseOf = (name: string, person = false) =>
	new RegExp(String.raw`${escape(name)}\s*(?:\s+in\s*\((\s*${literal}(?:\s*,\s*${literal})*\s*)\)|=\s*(${literal})${person ? '|\\s+is\\s+(EMPTY)\\b' : ''})`, 'i');
// Only edit whole, top-level conjuncts. Quoted text, nested expressions and ORs belong to the user.
function fieldClause(q: string, f: Field, name: string) {
	const { terms, order, or } = splitQuery(q);
	const person = PERSON.includes(f);
	const re = clauseOf(name, person);
	const matches = terms.map((t) => t.match(re)).filter((m, i) => {
		if (!m || m[0] !== terms[i]) return false;
		// Literal account IDs named like our shortcuts must never turn into functions or empty values.
		return !person || !/(['"])(me|none)\1/i.test(m[0]);
	});
	const match = matches.length === 1 ? matches[0] : null;
	return { terms, order, or, match };
}

/**
 * The values a Search field has in the typed JQL, as its `field in (…)` lists them: the fields' buttons read the text.
 * `status = Open`, typed by hand, reads as Open chosen; a field's next choice makes it an `in (…)`.
 * A negation (`not in`, `!=`, `is not EMPTY`) is no choice of the field's: nothing chosen, and a choice adds to it with AND.
 */
export function valuesOf(q: string, f: Field): string[] {
	const name = jqlName(f);
	const m = name && fieldClause(q, f, name).match;
	if (!m) return [];
	return [...(m[1] ?? m[2] ?? m[3]).matchAll(new RegExp(literal, 'g'))]
		.map(([v]) => {
			if (/^["']/.test(v)) return v.slice(1, -1).replace(/\\(["'\\])/g, '$1');
			if (PERSON.includes(f) && /^currentUser\(\)$/i.test(v)) return 'me';
			if (PERSON.includes(f) && /^EMPTY$/i.test(v)) return 'none';
			return v;
		});
}

/**
 * Search's text with a field's values set: its `field in (…)` replaced where it stands, added at the end with AND, or
 * taken out. Words typed become Jira's text search first; a typed OR goes in brackets, so the field narrows all of it.
 */
export function withValues(q: string, f: Field, values: string[]): string {
	const name = jqlName(f);
	if (!name) return q;
	const { terms, order, or, match } = fieldClause(asJql(q), f, name);
	const clause = values.length ? `${name} in (${values.map((v) => value(f, v)).join(', ')})` : '';
	if (match) terms.splice(terms.indexOf(match[0]), 1, clause);
	else if (clause) {
		if (or) terms[0] = `(${terms[0]})`;
		terms.push(clause);
	} else return q;
	return [terms.filter(Boolean).join(' AND '), order && `ORDER BY ${order}`].filter(Boolean).join(' ');
}

/**
 * A saved filter's text as it is being edited on its page, by view id: Search's way (words or JQL, the fields), shown at
 * once, Jira's filter left as it was until saved. ponytail: in memory, gone with a reload; kept() it if drafts should last
 */
// A background sync may change the live filter while the user is still editing.
type QueryDraft = { text: string; name: string; original: string };
export const drafts = atom<Record<string, QueryDraft>>({});
/** JQL on one line, for a one-line field: Jira keeps a filter's line breaks, which a field would drop, gluing words. */
export const oneLine = (jql: string) => jql.replace(/\s*\n\s*/g, ' ').trim();
/** Words as Jira's text search, as Search reads them; JQL as it is. */
export function asJql(q: string) {
	const t = q.trim();
	if (/^[a-z][a-z0-9_]*-\d+$/i.test(t)) return `key = ${t.toUpperCase()}`;
	return !t || JQL.test(t) ? t : `text ~ ${quote(`${t}*`)}`;
}
// Visual filtering composes JQL behind the scenes. Only edit our own plain-text prefix
// or exact key, never a user's quoted terms or a branch of a compound expression.
export const isJql = (q: string) => JQL.test(q);
export function searchText(q: string, replacement?: string) {
	if (!isJql(q)) return replacement ?? q;
	const { terms, order, or } = splitQuery(q);
	const found = terms.map((term) => term.match(/^text ~ "((?:[^"\\]|\\.)*)\*"$/) ?? term.match(/^key = ([A-Z][A-Z0-9_]*-\d+)$/));
	const i = found.findIndex(Boolean);
	if (replacement === undefined) return found[i]?.[1].replace(/\\(["\\])/g, '$1') ?? '';
	const next = asJql(replacement);
	if (i >= 0) terms.splice(i, 1, next);
	else if (next) {
		if (or) terms[0] = '(' + terms[0] + ')';
		terms.unshift(next);
	}
	const where = terms.filter(Boolean).join(' AND ');
	return where && order ? where + ' ORDER BY ' + order : where;
}
/** The view as its page shows it: a filter with its draft's JQL. */
export const drafted = (v: View, d: Record<string, QueryDraft>): View => (d[v.id] !== undefined ? { ...v, jql: asJql(d[v.id].text) } : v);

/** Edits a filter's text: its list is asked again; the filter's own JQL, or nothing, puts it back. */
export function editFilter(v: View, q: string) {
	const { [v.id]: current, ...rest } = drafts.get();
	const next = { name: current?.name ?? v.name, original: current?.original ?? oneLine(v.jql), text: q };
	drafts.set(asJql(q) && oneLine(asJql(q)) !== oneLine(v.jql) ? { ...rest, [v.id]: next } : rest);
	invalidate(v.id);
	return sync(drafted(v, drafts.get()), true);
}

/** Searches again: the last search's list goes, so a refused JQL shows Jira's error, not the old results. */
export function searchFor(q = searched.get(), c = criteria.get(), advanced = isJql(q)) {
	advancedSearch.set(advanced);
	searched.set(q);
	criteria.set(c);
	invalidate('search');
	db.set('search', { q, c, advanced, at: Date.now(), user: me.get()?.user.id });
	return sync(searchView(q, c), true);
}
