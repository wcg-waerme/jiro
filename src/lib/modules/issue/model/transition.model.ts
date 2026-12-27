import { atom } from 'nanostores';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { api, JiraError, type Issue, type Transition } from '#lib/shared/jira/api.ts';
import { plainDocument } from '#lib/shared/jira/adf.ts';
import { editor } from '#lib/shared/jira/fields.ts';
import { planningOf } from '#lib/shared/jira/planning.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { issues, open, path, put } from './issue.model.ts';
import { each, remember } from './edit-history.ts';
import { screenField, type ScreenField } from './screen-field.ts';
import { queue, send } from './queue.model.ts';
import { ordinaryCommentTarget, postRequestComment, projectKind, requestAccess, sameSession, type RequestAudience } from './service-request.ts';
import { restoreDraft } from './drafts.model.ts';

type Message = { audience: RequestAudience | 'ordinary'; text: string };
type Delivery =
	| { audience: 'public' | 'ordinary'; text: string; together: true }
	| { audience: RequestAudience; text: string; together: false };
type Answer = { fields: Record<string, unknown>; message?: Message };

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
		if (planningOf(issue).some(link => link.field === id)) return true;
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
		restoreDraft(account.site, account.user.id, slot, ordinary && account.kind === 'cloud' ? plainDocument(message.text) : message.text);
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
