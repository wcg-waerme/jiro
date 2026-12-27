// Field, comment and relationship edits, including replay of inverse steps for Undo.
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { api, attachment, dur, type Attachment, type Comment, type Issue, type Link, type LinkType, type Ref, type Rich, type Sprint, type User } from '#lib/shared/jira/api.ts';
import { change, editor, rebuild, type Change, type Opt } from '#lib/shared/jira/fields.ts';
import { withPlanning } from '#lib/shared/jira/planning.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { readGuard, trackCommentDeletion } from './issue-reads.ts';
import { editable, issues, mediaIdOf, open, path, put, sprintChange, sprintField } from './issue.model.ts';
import type { Group, Grouping } from './grouping.ts';
import { queue, send } from './queue.model.ts';
import { ordinaryCommentTarget, sameSession } from './service-request.ts';
import { remember, undoLast, type Step } from './edit-history.ts';
import { moveTo, transition, transitionsOf } from './transition.model.ts';
import { sprints } from '#lib/modules/views/model/sprints.model.ts';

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
export const undo = () => undoLast(apply);

/**
 * Shows `local` on the issue at once and PUTs `body`; Jira's refusal puts the issue back and throws. `back`: the step
 * that undoes it.
 */
async function edit(key: string, local: Partial<Issue>, body: unknown, label: string, rich = false, back?: Step) {
	const before = issues.get()[key];
	const current = readGuard(key);
	if (local.props) withPlanning(before, local.props);
	put({ ...before, ...local });
	const forget = back ? remember(key, label, back) : () => {};
	try {
		await send(key, 'PUT', path(key, rich), body, label);
	} catch (e) {
		forget();
		const latest = issues.get()[key];
		if (current() && latest) {
			const restored = { ...latest };
			for (const field of Object.keys(local) as (keyof Issue)[]) {
				if (latest[field] === local[field]) Object.assign(restored, { [field]: before[field] });
			}
			put(restored);
		}
		throw e;
	}
}

/** The choice of the issue's edit screen called `name` (a priority, a type), to set it back. */
async function choice(key: string, field: string, name: string | null) {
	const opt = (await editable(issues.get()[key]))[field]?.options?.find((o) => o.name === name);
	if (!opt) throw new Error(`${key} can’t be ${name ?? 'empty'} again here`);
	return opt;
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
	const current = readGuard(key);
	const optimistic = comments(before.comments ?? []);
	const finish = method === 'DELETE' ? trackCommentDeletion(before) : undefined;
	put({ ...before, comments: optimistic });
	try {
		if (!(await send(key, method, `${path(key, true)}/comment/${id}`, body, label))) return;
	} catch (e) {
		const latest = issues.get()[key];
		if (current() && latest?.comments === optimistic) put({ ...latest, comments: before.comments });
		throw e;
	} finally {
		finish?.();
	}
	if (current()) await open(key, true);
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
