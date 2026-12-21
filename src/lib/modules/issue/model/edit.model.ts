// Changes to issues: shown at once, sent to Jira (or queued), put back when Jira refuses; and creating issues.
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { api, attachment, dur, JiraError, type Attachment, type Comment, type Issue, type Item, type Link, type LinkType, type Ref, type Rich, type Sprint, type Transition, type User } from '#lib/shared/jira/api.ts';
import { change, editor, rebuild, type Change, type Opt } from '#lib/shared/jira/fields.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { editable, editableOf, issues, mediaIdOf, open, path, put, sprintChange, sprintField, type Editable } from './issue.model.ts';
import type { Group, Grouping } from './grouping.ts';
import { queue, send } from './queue.model.ts';
import { ordinaryCommentTarget, postRequestComment, projectKind, requestAccess, sameSession, type RequestAudience } from './service-request.ts';
import { restoreDraft } from './drafts.model.ts';
import { sprints } from '#lib/modules/views/model/sprints.model.ts';

/**
 * The change that takes another back, as data: it outlives a reload (kept in SQLite). An issue's old value by what it
 * showed: a priority, type or option by its name, a status by its id, found again on the way back.
 */
export type Step =
	| { do: 'rename'; key: string; summary: string }
	| { do: 'describe'; key: string; description: Rich }
	| { do: 'assign'; key: string; user: User | null }
	| { do: 'priority' | 'type'; key: string; name: string | null }
	| { do: 'labels'; key: string; labels: string[] }
	| { do: 'field'; key: string; id: string; name: string; items: Item[] }
	| { do: 'status'; key: string; id: string; name: string }
	| { do: 'estimate'; key: string; seconds: number }
	| { do: 'watch'; key: string; on: boolean }
	| { do: 'sprint'; key: string; sprint: Sprint | null }
	| { do: 'unlink'; key: string; other: string; label: string }
	| { do: 'link'; key: string; label: string; issue: Ref }
	| { do: 'all'; steps: Step[] };
export type Undo = { label: string; step: Step };

/** The last changes that can be taken back, newest last: 30, this site's, kept across reloads. */
export const undos = atom<Undo[]>([]);
const keepUndos = (u: Undo[]) => (undos.set(u.slice(-30)), db.set('undo', undos.get()));
// a change to several issues collects theirs here, to be taken back as one
let batch: Undo[] | null = null;
// an undo running: the changes it makes aren't themselves remembered
let undoing = false;

/** Remembers how to take back the change about to go out; answers how to forget it, when Jira refuses the change. */
function remember(key: string, label: string, step: Step): () => void {
	if (undoing) return () => {};
	const u = { label: `${label} (${key})`, step };
	if (batch) batch.push(u);
	else keepUndos([...undos.get(), u]);
	return () => {
		if (batch?.includes(u)) batch.splice(batch.indexOf(u), 1);
		else keepUndos(undos.get().filter((x) => x !== u));
	};
}

/** Does a step: the change it describes, made as the user would. */
async function apply(s: Step): Promise<unknown> {
	const cloud = me.get()?.kind === 'cloud';
	switch (s.do) {
		case 'rename':
			return rename(s.key, s.summary);
		case 'describe':
			return describe(s.key, s.description);
		case 'assign':
			return assign(s.key, s.user);
		case 'priority':
			return prioritize(s.key, await choice(s.key, 'priority', s.name));
		case 'type':
			return retype(s.key, await choice(s.key, 'issuetype', s.name));
		case 'labels':
			return setLabels(s.key, s.labels);
		case 'field': {
			const f = (await editable(issues.get()[s.key]))[s.id];
			const kind = f && editor(f.schema);
			const undone = kind && rebuild(kind, s.items, f.options, cloud);
			if (!undone) throw new Error(`${s.name} can’t be put back here: set it again`);
			return setField(s.key, s.id, s.name, undone);
		}
		case 'status': {
			const back = (await transitionsOf(s.key)).find((t) => t.to.id === s.id);
			if (!back) throw new Error(`${s.key} has no way back to ${s.name}`);
			return transition(s.key, back);
		}
		case 'estimate':
			return estimate(s.key, s.seconds);
		case 'watch':
			return watch(s.key, s.on);
		case 'sprint':
			return toSprint(s.key, s.sprint);
		case 'unlink': {
			// Jira's id came with the issue fetched again after linking
			if (!issues.get()[s.key]?.links) await open(s.key);
			const l = issues.get()[s.key]?.links?.find((l) => l.issue.key === s.other && l.label === s.label && !l.id.startsWith('pending-'));
			return l && unlink(s.key, l.id);
		}
		case 'link': {
			// linked again by the kind whose side reads as it did
			const types = await linkTypes();
			const out = types.find((t) => t.outward === s.label);
			const type = out ?? types.find((t) => t.inward === s.label);
			if (!type) throw new Error(`No “${s.label}” link here any more`);
			return link(s.key, type, !!out, s.issue);
		}
		case 'all':
			return Promise.all(s.steps.map(apply));
	}
}

/** Takes the last change back (⌘Z); answers what it was, or null when nothing is left to undo. */
export async function undo(): Promise<string | null> {
	const u = undos.get().at(-1);
	if (!u) return null;
	keepUndos(undos.get().slice(0, -1));
	undoing = true;
	try {
		await apply(u.step);
	} finally {
		undoing = false;
	}
	return u.label;
}

/**
 * Shows `local` on the issue at once and PUTs `body`; Jira's refusal puts the issue back and throws. `back`: the step
 * that undoes it.
 */
async function edit(key: string, local: Partial<Issue>, body: unknown, label: string, rich = false, back?: Step) {
	const before = issues.get()[key];
	put({ ...before, ...local });
	const forget = back ? remember(key, label, back) : () => {};
	try {
		await send(key, 'PUT', path(key, rich), body, label);
	} catch (e) {
		forget();
		put(before);
		throw e;
	}
}

/** The choice of the issue's edit screen called `name` (a priority, a type), to set it back. */
async function choice(key: string, field: string, name: string | null) {
	const opt = (await editable(issues.get()[key]))[field]?.options?.find((o) => o.name === name);
	if (!opt) throw new Error(`${key} can’t be ${name ?? 'empty'} again here`);
	return opt;
}

type Message = { audience: RequestAudience | 'ordinary'; text: string };
type Delivery =
	| { audience: 'public' | 'ordinary'; text: string; together: true }
	| { audience: RequestAudience; text: string; together: false };
type Answer = { fields: Record<string, unknown>; message?: Message };
export type ScreenField = Editable & { children?: Record<string, Opt[]> };

/** Create and transition screens use the same controls and Jira's set operation. */
function screenField(raw: any) {
	const field: ScreenField = editableOf(raw);
	if (field.schema.type === 'option-with-child' || field.schema.custom?.endsWith(':cascadingselect')) {
		field.schema.type = 'option';
		field.children = Object.fromEntries((raw.allowedValues ?? []).map((parent: any) => [
			String(parent.id), editableOf({ allowedValues: parent.children }).options ?? []
		]));
	}
	const kind = editor(field.schema);
	const supported = (!raw.operations || raw.operations.includes('set'))
		&& (field.schema.type === 'datetime' || (kind && kind !== 'team' && kind !== 'sprint'))
		&& ((kind !== 'option' && kind !== 'options') || !!field.options?.length);
	return { field, supported };
}

export type Asking = {
	key: string;
	to: string;
	fields: Array<[string, ScreenField]>;
	missing: string[];
	canReply: boolean;
	comment?: { name: string; required: boolean };
	refusal?: string;
	shared: boolean;
	answer: (fields: Record<string, unknown> | null, message?: Message) => void;
};
export const asking = atom<Asking | null>(null);
// Only one form can be open. A bulk move owns its answers, including cancellations, across all four-worker rounds.
// Separate actions never share an answer, even when the fields match.
type Answers = Map<string, Promise<Answer | null>>;
type Move = { answers: Answers; cancelled: number; single: boolean };
let asked = Promise.resolve();

function ask(a: Omit<Asking, 'answer'>, target: string, move?: Move) {
	const project = issues.get()[a.key].project?.key || a.key.replace(/-\d+$/, '');
	const fields = [...a.fields].sort(([x], [y]) => x.localeCompare(y)).map(([id, f]) => [
		id, f.name, f.schema, f.required, f.options?.map(({ id, name }) => [id, name]).sort(([x], [y]) => x.localeCompare(y))
	]);
	// One reply belongs to exactly one action, even when two tickets have identical screens.
	const same = a.shared ? JSON.stringify([project, target, a.to, fields]) : crypto.randomUUID();
	const answers = move?.answers;
	const previous = answers?.get(same);
	if (previous) return previous;
	const account = me.get();
	const next = asked.then(() => new Promise<Answer | null>((resolve) => {
		if (!sameSession(account)) return resolve(null);
		asking.set({ ...a, answer: (fields, message) => {
			asking.set(null);
			resolve(fields && { fields, message });
		} });
	}));
	answers?.set(same, next);
	asked = next.then(() => {}, () => {});
	return next;
}

// Jira exposes comments as an "add" operation, not a field value. Treat an
// unknown operation as unavailable even if a workflow validator demands one.
async function screen(issue: Issue, t: Transition, refusal?: JiraError) {
	const r = await api('GET', `${path(issue.key)}/transitions?transitionId=${encodeURIComponent(t.id)}&expand=transitions.fields`).catch((e) => {
		throw refusal ?? e;
	});
	const step = r?.transitions?.find((x: any) => x.id === t.id);
	if (!step || step.isAvailable === false || (step.to?.id && step.to.id !== t.to.id) || ((step.hasScreen || t.hasScreen) && !step.fields))
		throw refusal ?? new Error('Transition unavailable. Refresh the issue or open it in Jira.');
	const fields: Asking['fields'] = [];
	const missing: string[] = [];
	let comment: Asking['comment'];
	const named = refusal?.fields ?? {};
	const populated = (id: string) => {
		if (id === 'resolution') return false;
		if (id === 'duedate') return !!issue.due;
		if (id === 'labels') return !!issue.labels?.length;
		if (id === 'issuetype') return !!issue.type;
		return !!issue.props?.[id]?.items.length || (Object.hasOwn(issue, id) && !!issue[id as keyof Issue]);
	};
	for (const [id, raw] of Object.entries<any>(step.fields ?? {})) {
		if (id === 'comment') {
			const name = raw.name || 'Comment';
			const required = !!raw.required || Object.hasOwn(named, id);
			if (Array.isArray(raw.operations) && raw.operations.includes('add')) comment = { name, required };
			else if (required) missing.push(name);
			continue;
		}
		const { field: f, supported } = screenField(raw);
		f.required = Object.hasOwn(named, id) || (!!f.required && !populated(id));
		if (refusal && !f.required) continue;
		if (!supported) {
			if (f.required) missing.push(f.name || id);
		} else fields.push([id, f]);
	}
	for (const id of Object.keys(named)) {
		if (!Object.hasOwn(step.fields ?? {}, id)) missing.push(id === 'comment' ? 'Comment' : id);
	}
	return { fields, missing, comment };
}

// Never rely on the UI to enforce the audience boundary. Internal notes only
// go to JSM's dedicated endpoint with an explicit public:false.
function delivery(question: Omit<Asking, 'answer'>, message?: Message): Delivery | undefined {
	if (message?.text.trim()) {
		const { audience, text } = message;
		if (question.comment && (audience === 'ordinary' && !question.canReply || audience === 'public' && question.canReply))
			return { audience, text, together: true };
		if (question.canReply && !question.comment?.required && (audience === 'internal' || audience === 'public'))
			return { audience, text, together: false };
	}
	if (question.comment?.required) throw new Error('This move requires a comment. Add an internal note in Jira.');
	if (message) throw new Error('Choose a valid audience and enter a message.');
}

/** A known transition screen comes first. Some workflows only reveal validators on a 400. */
export async function transition(key: string, t: Transition, fields?: Record<string, unknown>, move?: Move): Promise<void> {
	const before = issues.get()[key];
	const account = me.get();
	const bulk = !!move && !move.single;
	const kind = before.project?.key ? projectKind(before) : 'unknown';
	const resolved = !bulk && account && before.project?.key && kind === 'unknown'
		? await requestAccess(before, account) : null;
	const ordinary = kind === 'ordinary' || resolved === 'ordinary';
	const service = kind === 'service' || resolved === 'agent';
	const current = () => sameSession(account) && issues.get()[key]?.status.id === before.status.id;
	const label = `Moving to ${t.to.name}`;
	let message: Delivery | undefined;
	async function prompt(refusal?: JiraError) {
		const form = await screen(before, t, refusal);
		// Avoid stamping the first issue's optional values or free text on a whole selection.
		if (bulk) form.fields = form.fields.filter(([, f]) => f.required);
		const canReply = !!(!bulk && !form.missing.length && service && account && await requestAccess(before, account) === 'agent');
		if (form.comment && (bulk || (!ordinary && !(canReply && account?.kind === 'cloud')))) {
			if (form.comment.required) form.missing.push(form.comment.name);
			form.comment = undefined;
		}
		if (!current()) throw new Error('Issue or session changed. Refresh and try again.');
		if (refusal && fields) {
			// A validator may reject an optional field after the user completed the rest.
			form.fields = form.fields.filter(([id]) => !Object.hasOwn(fields!, id) || Object.hasOwn(refusal.fields, id));
		}
		if (!form.fields.length && !form.missing.length && !form.comment) {
			if (refusal) throw refusal;
			if (!canReply) return true;
		}
		const shared = bulk && !fields && !form.missing.length && form.fields.every(([, f]) => !f.children && editor(f.schema) === 'option');
		const question = { key, to: t.to.name, ...form, canReply, shared, refusal: refusal?.message };
		const answer = await ask(question, t.to.id, move);
		if (!answer || form.missing.length) {
			if (move) move.cancelled++;
			return false;
		}
		fields = { ...fields, ...answer.fields };
		message = delivery(question, answer.message);
		return true;
	}

	const preflight = !fields && (service || t.hasScreen === true);
	if (preflight && !await prompt()) return;
	const restore = () => {
		if (!message || !sameSession(account)) return;
		const ordinary = message.audience === 'ordinary';
		const slot = ordinary ? key : `${key}:jsm:${message.audience}`;
		restoreDraft(account.site, account.user.id, slot, ordinary && account.kind === 'cloud' ? {
			type: 'doc', content: message.text.split(/\r?\n/).map((text) => ({
				type: 'paragraph', content: text ? [{ type: 'text', text }] : []
			}))
		} : message.text);
	};
	let retried = false;
	for (;;) {
		const release = message && holdUpdate();
		try {
			if (!current()) throw new Error('Issue or session changed. Refresh and try again.');
			if (fields && Object.hasOwn(fields, 'comment')) throw new Error('Use the workflow comment control.');
			if (message && account) {
				const allowed = message.audience === 'ordinary' ? await ordinaryCommentTarget(key)
					: await requestAccess(before, account) === 'agent';
				if (!allowed) throw new Error('Could not verify the comment audience. Nothing was sent.');
				if (queue.get().some((p) => p.key === key)) throw new Error('Wait for pending edits to sync before moving with a message.');
				if (!current()) throw new Error('Issue or session changed. Refresh and try again.');
			}
			const snapshot = issues.get()[key];
			put({ ...snapshot, status: t.to, transitions: undefined });
			const forget = remember(key, label, { do: 'status', key, id: before.status.id, name: before.status.name });
			try {
				const url = `${path(key)}/transitions`;
				const body = {
					transition: { id: t.id },
					...(fields && Object.keys(fields).length && { fields }),
					...(message?.together ? { update: { comment: [{ add: { body: message.text } }] } } : {})
				};
				// Never queue or replay a transition with a message, even on a timeout.
				if (message) await api('POST', url, body);
				else if (!await send(key, 'POST', url, body, label)) return;
			} catch (e) {
				forget();
				const issue = issues.get()[key];
				if (sameSession(account) && issue?.status.id === t.to.id) put({ ...issue, status: snapshot.status, transitions: snapshot.transitions });
				if (message && (!(e instanceof JiraError) || e.status >= 500))
					throw new Error('Jira did not confirm the move. Check the issue before trying again.');
				if (message || retried || !sameSession(account) || !(e instanceof JiraError) || e.status !== 400) throw e;
				retried = true;
				if (!await prompt(e)) return;
				continue;
			}
			if (message && !message.together && account) {
				try {
					await postRequestComment(before, account, message.audience, message.text);
				} catch (e) {
					if (sameSession(account)) await open(key, true).catch(() => {});
					throw new Error(`${key} moved. ${(e as Error).message} Check the request before resending.`);
				}
			}
			break;
		} catch (e) {
			restore();
			throw e;
		} finally {
			release?.();
		}
	}
	if (sameSession(account)) await open(key, true);
}

/** The issue's transitions, fetched when it was never opened. */
export async function transitionsOf(key: string): Promise<Transition[]> {
	if (!issues.get()[key]?.transitions) await open(key);
	return issues.get()[key]?.transitions ?? [];
}

/** A board's drop into a column of `statuses`: the transition into one of them, when the workflow has one. */
export async function moveTo(key: string, statuses: string[]) {
	const i = issues.get()[key];
	if (!i || statuses.includes(i.status.id)) return;
	const t = (await transitionsOf(key)).find((t) => statuses.includes(t.to.id));
	if (!t) throw new Error(`${key} can’t go from ${i.status.name} to that column`);
	await transition(key, t);
}

/**
 * A list's drag to another group: the issue takes the group's value of what the list is grouped by. A status category
 * goes by the first transition into it; a priority or type, by the choices of the issue's edit screen.
 */
export async function moveToGroup(key: string, by: Grouping, g: Group) {
	const i = issues.get()[key];
	if (!i || g.issues.some((x) => x.key === key)) return;
	if (by === 'status') return moveTo(key, [g.id]);
	if (by === 'cat') {
		const t = (await transitionsOf(key)).find((t) => t.to.cat === g.cat);
		if (!t) throw new Error(`${key} can’t go from ${i.status.name} to ${g.label}`);
		return transition(key, t);
	}
	if (by === 'sprint') return toSprint(key, g.sprint ?? null);
	if (by === 'assignee') return assign(key, g.id === '-' ? null : g.issues[0].assignee);
	if (by === 'priority' || by === 'type') {
		const field = by === 'priority' ? 'priority' : 'issuetype';
		const opt = (await editable(i))[field]?.options?.find((o) => o.name === g.id);
		if (!opt) throw new Error(`${key} can’t be made ${g.label} here`);
		return by === 'priority' ? prioritize(key, opt) : retype(key, opt);
	}
}

const was = (key: string) => issues.get()[key];

export async function rename(key: string, summary: string): Promise<void> {
	const old = was(key).summary;
	if (!summary.trim() || summary === old) return;
	await edit(key, { summary }, { fields: { summary } }, 'Renaming', false, { do: 'rename', key, summary: old });
}

/** Shows the new description at once; Jira's refusal puts the old one back and throws. */
export function describe(key: string, description: Rich): Promise<void> {
	const old = was(key).description ?? null;
	return edit(key, { description }, { fields: { description } }, 'Editing the description', true, { do: 'describe', key, description: old });
}

export function assign(key: string, u: User | null): Promise<void> {
	const old = was(key).assignee;
	return edit(key, { assignee: u }, { fields: { assignee: change.user(u, me.get()?.kind === 'cloud').body } }, 'Assigning', false, { do: 'assign', key, user: old });
}

export function prioritize(key: string, p: Opt): Promise<void> {
	const old = was(key).priority;
	return edit(key, { priority: p.name, priorityIcon: p.icon }, { fields: { priority: { id: p.id } } }, 'Changing the priority', false, { do: 'priority', key, name: old });
}

/** Another type: Jira takes it when the type's workflow and fields are the same, else it wants a move, in Jira. */
export function retype(key: string, t: Opt): Promise<void> {
	const old = was(key).type;
	return edit(key, { type: t.name, typeIcon: t.icon }, { fields: { issuetype: { id: t.id } } }, 'Changing the type', false, { do: 'type', key, name: old });
}

export function setLabels(key: string, labels: string[]): Promise<void> {
	const old = was(key).labels;
	return edit(key, { labels }, { fields: { labels } }, 'Changing the labels', false, { do: 'labels', key, labels: old });
}

/**
 * Sets one of the issue's other fields (`id`, shown as `name`) to a change made by fields.ts; empty takes it off. Its
 * undo is rebuilt from what showed before; a team or sprint has none (fields.ts's `rebuild`).
 */
export function setField(key: string, id: string, name: string, c: Change): Promise<void> {
	const i = was(key);
	if (id === sprintField.get()) {
		const target = Object.values(sprints.get()).flat().find((s) => s.id === c.body);
		const local = c.body == null || target ? sprintChange(i, target ?? null) : { props: { ...i.props, [id]: { name, items: c.items } } };
		return edit(key, local, { fields: { [id]: c.body } }, `Changing ${name}`, false, { do: 'sprint', key, sprint: i.sprint ?? null }).then(() => {
			// A JQL suggestion from a different board has no state. Read it back instead of guessing.
			if (!target && c.body != null && !queue.get().some((w) => w.key === key)) return open(key, true);
		});
	}
	const old = i.props?.[id]?.items ?? [];
	const { [id]: _, ...rest } = i.props ?? {};
	return edit(key, { props: c.items.length ? { ...rest, [id]: { name, items: c.items } } : rest }, { fields: { [id]: c.body } }, `Changing ${name}`, false, { do: 'field', key, id, name, items: old });
}

/** Shows the comment at once, marked pending, until Jira has it (queued: until it is sent). */
export async function comment(key: string, body: Rich, queued?: () => void, parentId?: string) {
	const account = me.get()!;
	const cloud = account.kind === 'cloud';
	if (parentId != null && (!cloud || !parentId || typeof body !== 'object' || !body))
		throw new Error('Open the original comment in Jira to reply.');
	const pending: Comment = { id: `pending-${crypto.randomUUID()}`, author: account.user, body, created: new Date().toISOString(), pending: true, parentId };
	const show = () => {
		queued?.();
		const i = issues.get()[key];
		if (i) put({ ...i, comments: [...(i.comments ?? []), pending] });
	};
	// Once the composer shows a pending Cloud comment, reloading must be safe.
	if (!cloud) show();
	try {
		if (!(await send(key, 'POST', `${path(key, true)}/comment`, { body, parentId }, parentId ? 'Replying' : 'Commenting', cloud ? show : undefined))) return;
	} catch (e) {
		const now = issues.get()[key];
		if (now && sameSession(account)) put({ ...now, comments: now.comments?.filter((c) => c.id !== pending.id) });
		throw e;
	}
	// Native replies already refreshed the issue to verify the thread.
	if (!parentId && sameSession(account)) await open(key, true);
}

/** Puts `comments` on the issue at once, then sends the write; Jira's refusal puts the old ones back and throws. */
async function rewrite(key: string, comments: (all: Comment[]) => Comment[], method: string, id: string, body: unknown, label: string) {
	const before = issues.get()[key];
	put({ ...before, comments: comments(before.comments ?? []) });
	try {
		if (!(await send(key, method, `${path(key, true)}/comment/${id}`, body, label))) return;
	} catch (e) {
		put({ ...issues.get()[key], comments: before.comments });
		throw e;
	}
	await open(key, true);
}

/** Shows the comment's new text at once; Jira's refusal puts the old one back and throws. */
export const editComment = (key: string, id: string, body: Rich) =>
	rewrite(key, (all) => all.map((c) => (c.id === id ? { ...c, body } : c)), 'PUT', id, { body }, 'Editing a comment');

/** Takes the comment away at once; Jira's refusal puts it back and throws. */
export const deleteComment = (key: string, id: string) => rewrite(key, (all) => all.filter((c) => c.id !== id), 'DELETE', id, undefined, 'Deleting a comment');

/** Attaches files to the issue (a paste, a drop) and answers them, each with its media id on Cloud. Not queued offline. */
export async function attach(key: string, files: File[]): Promise<Attachment[]> {
	const owner = me.get();
	const release = holdUpdate();
	try {
		if (!owner || !await ordinaryCommentTarget(key) || !sameSession(owner))
			throw new Error('Check the audience before attaching files. Reopen the issue.');
		const form = new FormData();
		for (const f of files) form.append('file', f, f.name);
		const uploaded = await api<any[]>('POST', path(key) + '/attachments', form);
		if (!sameSession(owner)) throw new Error('Session changed. Check the files in Jira.');
		const added = await Promise.all(uploaded.map(attachment).map(async (a) => ({
			...a, mediaId: owner.kind === 'cloud' ? await mediaIdOf(a.id) : undefined
		})));
		if (!sameSession(owner)) throw new Error('Session changed. Check the files in Jira.');
		const i = issues.get()[key];
		if (i) put({ ...i, attachments: [...(i.attachments ?? []), ...added] });
		return added;
	} finally {
		release();
	}
}

/** Takes the file off the issue at once; Jira's refusal (only its author or an admin may) puts it back and throws. */
export async function detach(key: string, id: string) {
	const before = issues.get()[key];
	put({ ...before, attachments: before.attachments?.filter((a) => a.id !== id) });
	try {
		await send(key, 'DELETE', `api/2/attachment/${encodeURIComponent(id)}`, undefined, 'Deleting a file');
	} catch (e) {
		put({ ...issues.get()[key], attachments: before.attachments });
		throw e;
	}
}

/** Logs `seconds` of work on the issue: shown at once (logged up, left down), then sent; Jira's refusal takes it back. */
export async function logWork(key: string, seconds: number) {
	const before = issues.get()[key];
	const t = before.time ?? { spent: 0, estimate: 0, remaining: 0 };
	put({ ...before, time: { ...t, spent: t.spent + seconds, remaining: Math.max(0, t.remaining - seconds) } });
	try {
		if (!(await send(key, 'POST', `${path(key)}/worklog`, { timeSpentSeconds: seconds }, `Logging ${dur(seconds)}`))) return;
	} catch (e) {
		put({ ...issues.get()[key], time: before.time });
		throw e;
	}
	await open(key, true);
}

/** Sets the original estimate; Jira puts what is left to it too while nothing is logged. */
export function estimate(key: string, seconds: number): Promise<void> {
	const t = issues.get()[key].time ?? { spent: 0, estimate: 0, remaining: 0 };
	const remaining = t.spent ? t.remaining : seconds;
	return edit(key, { time: { ...t, estimate: seconds, remaining } }, { fields: { timetracking: { originalEstimate: dur(seconds) } } }, 'Changing the estimate', false, { do: 'estimate', key, seconds: t.estimate });
}

let linkTypesOnce: Promise<LinkType[]> | undefined;
/** The site's kinds of link, asked once a page load. */
export function linkTypes(): Promise<LinkType[]> {
	linkTypesOnce ??= api('GET', 'api/2/issueLinkType').then((r) => r.issueLinkTypes.map((t: any) => ({ id: String(t.id), name: t.name, outward: t.outward, inward: t.inward })));
	linkTypesOnce.catch(() => (linkTypesOnce = undefined));
	return linkTypesOnce;
}

/**
 * Links the issue to `other` by `type`, from its `outward` side ("blocks") or its inward one ("is blocked by"): shown
 * at once, then the issue is fetched again for the link's id.
 */
export async function link(key: string, type: LinkType, outward: boolean, other: Ref) {
	const before = issues.get()[key];
	const pending: Link = { id: `pending-${Date.now()}`, label: outward ? type.outward : type.inward, issue: other };
	put({ ...before, links: [...(before.links ?? []), pending] });
	// Jira's issue link reads "inwardIssue <outward> outwardIssue": the one that blocks is the inward issue
	const [from, to] = outward ? [key, other.key] : [other.key, key];
	const body = { type: { id: type.id }, inwardIssue: { key: from }, outwardIssue: { key: to } };
	const forget = remember(key, `Linking ${other.key}`, { do: 'unlink', key, other: other.key, label: pending.label });
	try {
		if (!(await send(key, 'POST', 'api/2/issueLink', body, `Linking ${other.key}`))) return;
	} catch (e) {
		forget();
		const now = issues.get()[key];
		put({ ...now, links: now.links?.filter((l) => l.id !== pending.id) });
		throw e;
	}
	await open(key, true);
}

/** Takes the link away at once; Jira's refusal puts it back and throws. */
export async function unlink(key: string, id: string) {
	const before = issues.get()[key];
	const gone = before.links?.find((l) => l.id === id);
	put({ ...before, links: before.links?.filter((l) => l.id !== id) });
	const forget = gone ? remember(key, `Removing the link to ${gone.issue.key}`, { do: 'link', key, label: gone.label, issue: gone.issue }) : () => {};
	try {
		await send(key, 'DELETE', `api/2/issueLink/${encodeURIComponent(id)}`, undefined, 'Removing a link');
	} catch (e) {
		forget();
		put({ ...issues.get()[key], links: before.links });
		throw e;
	}
}

/** Starts or stops watching the issue as me: shown at once; Jira's refusal puts it back and throws. */
export async function watch(key: string, on: boolean) {
	const before = issues.get()[key];
	const m = me.get()!;
	put({ ...before, watching: on, watchers: Math.max(0, (before.watchers ?? 0) + (on ? 1 : -1)) });
	const who = m.kind === 'cloud' ? `accountId=${encodeURIComponent(m.user.id)}` : `username=${encodeURIComponent(m.user.id)}`;
	const forget = remember(key, on ? 'Watching' : 'Unwatching', { do: 'watch', key, on: !on });
	try {
		// Jira takes the person as a JSON string
		await send(key, on ? 'POST' : 'DELETE', `${path(key)}/watchers${on ? '' : `?${who}`}`, on ? m.user.id : undefined, on ? 'Watching' : 'Unwatching');
	} catch (e) {
		forget();
		put({ ...issues.get()[key], watching: before.watching, watchers: before.watchers });
		throw e;
	}
}

/** Moves the issue to a sprint (only its own: Jira takes it out of the open one it was in), or to the backlog: null. */
export async function toSprint(key: string, s: Sprint | null) {
	const before = issues.get()[key];
	const old = before.sprint ?? null;
	if (old?.id === s?.id) return;
	put({ ...before, ...sprintChange(before, s) });
	const label = s ? `Moving to ${s.name}` : 'Moving to the backlog';
	const forget = remember(key, label, { do: 'sprint', key, sprint: old });
	try {
		await send(key, 'POST', s ? `agile/1.0/sprint/${s.id}/issue` : 'agile/1.0/backlog/issue', { issues: [key] }, label);
	} catch (e) {
		forget();
		put({ ...issues.get()[key], ...sprintChange(issues.get()[key], old) });
		throw e;
	}
}

/** Moves the issue to the status called `name`, by the transition its workflow has into it. */
export async function moveToStatus(key: string, name: string, move?: Move) {
	const t = (await transitionsOf(key)).find((t) => t.to.name === name);
	if (!t) throw new Error(`${key} can’t go to ${name}`);
	await transition(key, t, undefined, move);
}

/** Move the marked issues together. Report cancellations separately from changes refused by Jira. */
export async function moveAllToStatus(keys: string[], name: string): Promise<string> {
	const move: Move = { answers: new Map(), cancelled: 0, single: keys.length === 1 };
	const failed = await each(keys, async (key) => {
		if (issues.get()[key]?.status.name !== name) await moveToStatus(key, name, move);
	});
	const cancelled = move.cancelled ? `${move.cancelled} of ${keys.length} cancelled` : '';
	return [failed, cancelled].filter(Boolean).join(' · ');
}

/**
 * Does `fn` to each issue, a few at a time (not a hundred requests at once); answers what Jira refused, as one message,
 * or '' when all went through.
 */
export async function each(keys: string[], fn: (key: string) => Promise<unknown>): Promise<string> {
	const failed: string[] = [];
	const rest = [...keys];
	const worker = async () => {
		for (let k = rest.shift(); k; k = rest.shift()) await fn(k).catch((e) => failed.push((e as Error).message));
	};
	// the changes to them all are one undo; a reading run (transitions) has none to collect
	const outer = batch;
	const mine: Undo[] = (batch = []);
	try {
		await Promise.all(Array.from({ length: 4 }, worker));
	} finally {
		batch = outer;
	}
	if (mine.length) {
		const u = { label: `${mine.length} changes`, step: { do: 'all', steps: mine.map((x) => x.step) } as Step };
		if (batch) batch.push(u);
		else keepUndos([...undos.get(), u]);
	}
	return failed.length ? `${failed.length} of ${keys.length} failed: ${failed[0]}` : '';
}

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
