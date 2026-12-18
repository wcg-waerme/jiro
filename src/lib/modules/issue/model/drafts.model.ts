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

/** Only an explicit sign-out discards drafts. A lost session can still be renewed. */
export function forgetDrafts(site: string, accountId?: string) {
	const drafts = draftsFor(site, accountId);
	if (!drafts) return;
	drafts.get(); // hydrate the keys before clearing
	drafts.set({});
}
