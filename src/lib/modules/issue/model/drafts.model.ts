import { draftJson } from '#lib/shared/db/db.ts';
import { draftPrefix, trackDraft } from './work-review.ts';
import { persistentMap } from '@nanostores/persistent';
import type { Pm } from '#lib/shared/jira/adf.ts';

/** Keep the thread with the local document across reloads. toAdf serializes only its contents. */
export type CommentDraft = Pm & { replyTo?: string };
type Draft = string | CommentDraft;

/**
 * An unsent comment belongs to one site and user. One key per issue also lets two tabs
 * edit different drafts independently. Legacy jiro.drafts has no owner, so leave it untouched.
 */
export function draftsFor(site?: string, accountId?: string) {
	if (!site || !accountId) return null;
	const prefix = draftPrefix(site, accountId);
	const store = persistentMap<Record<string, Draft | undefined>>(
		prefix,
		{},
		{
			encode: draftJson,
			decode(value) {
				try {
					const draft = JSON.parse(value);
					if (typeof draft === 'string' || draft?.type === 'doc') return draft;
				} catch {
					// A damaged draft must not prevent opening this or another issue.
				}
			}
		}
	);
	const write = store.setKey;
	store.setKey = (slot, value) => {
		const key = prefix + slot;
		const before = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
		write(slot, value);
		if (value === undefined || before !== draftJson(value)) {
			trackDraft(key, before === null, value === undefined);
			if (typeof window !== 'undefined') window.dispatchEvent(new Event('jiro-draft-change'));
		}
	};
	return store;
}

type Composer = {
	read: () => Draft | undefined;
	replace: (value: Draft | undefined) => void;
	review?: (slot: string, value: Draft) => void;
};
const composers = new Map<string, Composer>();

/** A reply may be refused after the original issue detail was closed and another opened. */
export function registerComposer(site: string, accountId: string, key: string, composer: Composer) {
	const id = JSON.stringify([site, accountId, key]);
	composers.set(id, composer);
	return () => {
		if (composers.get(id) === composer) composers.delete(id);
	};
}

const handoffs = new Map<string, { expected: Draft; keep?: Draft }>();
const same = (a: Draft | undefined, b: Draft) => draftJson(a) === draftJson(b);
const prepend = (lost: Draft, next?: Draft): Draft => typeof lost === 'string'
	? [lost, typeof next === 'string' && next].filter(Boolean).join('\n')
	: { ...lost, content: [...(lost.content ?? []), ...(typeof next === 'object' ? next.content ?? [] : [])] };

/** Claim exactly this draft while waiting for the queue. A rejection of an earlier comment
 * may arrive first. Keep its content separate from the text being handed off. */
export function beginDraft(site: string, accountId: string, key: string, submitted: Draft) {
	const id = JSON.stringify([site, accountId, key]);
	if (handoffs.has(id)) return;
	const pending: { expected: Draft; keep?: Draft } = { expected: submitted };
	handoffs.set(id, pending);
	return (queued: boolean) => {
		if (handoffs.get(id) !== pending) return;
		handoffs.delete(id);
		if (!queued) return;
		const drafts = draftsFor(site, accountId);
		const composer = composers.get(id);
		const current = composer ? composer.read() : drafts?.get()[key];
		if (!same(current, pending.expected)) return; // a newer edit belongs to the user
		if (same(drafts?.get()[key], pending.expected)) drafts?.setKey(key, pending.keep);
		composer?.replace(pending.keep);
	};
}

/** A different thread or uncertain delivery must never be prepended to the next message. */
export function holdDraft(site: string, accountId: string, key: string, lost: Draft, id: string = crypto.randomUUID()) {
	const slot = `${key}:review:${id}`;
	const composer = composers.get(JSON.stringify([site, accountId, key]));
	if (composer?.review) composer.review(slot, lost);
	else draftsFor(site, accountId)?.setKey(slot, lost);
}

export function restoreDraft(site: string, accountId: string, key: string, lost: Draft) {
	const drafts = draftsFor(site, accountId);
	if (!drafts) return;
	const composer = composers.get(JSON.stringify([site, accountId, key]));
	// A live editor may have newer input than storage. Otherwise hydrate a fresh map, never the sender's old one.
	const next = composer ? composer.read() : drafts.get()[key];
	if (next && (typeof next !== typeof lost ||
		(typeof next === 'object' && typeof lost === 'object' && next.replyTo !== lost.replyTo))) {
		holdDraft(site, accountId, key, lost);
		return;
	}
	const restored = prepend(lost, next);
	const pending = handoffs.get(JSON.stringify([site, accountId, key]));
	if (pending && same(next, pending.expected)) {
		pending.keep = prepend(lost, pending.keep);
		pending.expected = restored;
	}
	drafts.setKey(key, restored);
	composer?.replace(restored);
}

/** Only an explicit sign-out discards drafts. A lost session can still be renewed. */
export function forgetDrafts(site: string, accountId?: string) {
	const drafts = draftsFor(site, accountId);
	if (!drafts) return;
	const slots = Object.keys(drafts.get());
	drafts.set({});
	for (const slot of slots) trackDraft(draftPrefix(site, accountId!) + slot, false, true);
}
