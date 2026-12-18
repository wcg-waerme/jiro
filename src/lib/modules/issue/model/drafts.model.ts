import { persistentMap } from '@nanostores/persistent';
import type { Pm } from '#lib/shared/jira/adf.ts';

type Draft = string | Pm;

/**
 * An unsent comment belongs to one site and user. One key per issue also lets two tabs
 * edit different drafts independently. Legacy jiro.drafts has no owner, so leave it untouched.
 */
export function draftsFor(site?: string, accountId?: string) {
	if (!site || !accountId) return null;
	return persistentMap<Record<string, Draft | undefined>>(
		`jiro.drafts.${JSON.stringify([site, accountId])}.`,
		{},
		{
			encode: JSON.stringify,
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
}

type Composer = { read: () => Draft | undefined; replace: (value: Draft) => void };
const composers = new Map<string, Composer>();

/** A reply may be refused after the original issue detail was closed and another opened. */
export function registerComposer(site: string, accountId: string, key: string, composer: Composer) {
	const id = JSON.stringify([site, accountId, key]);
	composers.set(id, composer);
	return () => {
		if (composers.get(id) === composer) composers.delete(id);
	};
}

export function restoreDraft(site: string, accountId: string, key: string, lost: Draft) {
	const drafts = draftsFor(site, accountId);
	if (!drafts) return;
	const composer = composers.get(JSON.stringify([site, accountId, key]));
	// A live editor may have newer input than storage. Otherwise hydrate a fresh map, never the sender's old one.
	const next = composer ? composer.read() : drafts.get()[key];
	const restored = typeof lost === 'string'
		? [lost, typeof next === 'string' && next].filter(Boolean).join('\n')
		: { ...lost, content: [...(lost.content ?? []), ...(typeof next === 'object' ? next.content ?? [] : [])] };
	drafts.setKey(key, restored);
	composer?.replace(restored);
}

/** Only an explicit sign-out discards drafts. A lost session can still be renewed. */
export function forgetDrafts(site: string, accountId?: string) {
	const drafts = draftsFor(site, accountId);
	if (!drafts) return;
	drafts.get(); // hydrate the keys before clearing
	drafts.set({});
}
