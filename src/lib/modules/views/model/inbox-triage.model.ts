import { atom, onMount } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud, preferenceLimit } from './cloud-preference.ts';

import { issueKey, active, invalid, encodeTriage, decodeTriage, type InboxEntry, type Triage } from '#lib/shared/jira/inbox-triage.ts';
export { INBOX_WINDOW_MS, type InboxEntry } from '#lib/shared/jira/inbox-triage.ts';

export const inboxTriage = atom<Triage>({});
export const canTriage = atom(false);
export const triageError = atom('');
export const triageNow = atom(Date.now());

onMount(triageNow, () => {
	const tick = () => triageNow.set(Date.now());
	tick();
	const timer = setInterval(tick, 60_000);
	return () => clearInterval(timer);
});

const preference = cloudPreference<Triage>('inbox', () => ({}),
	(text) => decodeTriage(text, preferenceLimit()), (entries) => encodeTriage(entries, preferenceLimit()));
let revision = 0;
let writing = false;

me.listen((_, previous) => {
	if (currentCloud(previous)) return;
	revision++;
	writing = false;
	canTriage.set(false);
	inboxTriage.set({});
	triageError.set('');
});

export async function loadTriage() {
	triageNow.set(Date.now());
	const account = me.get();
	if (account?.kind !== 'cloud' || writing) return;
	// A focus refresh may return after a newer refresh or a save.
	const reading = ++revision;
	try {
		const entries = await preference.read(account);
		if (reading !== revision) return;
		inboxTriage.set(entries);
		triageError.set('');
		canTriage.set(true);
	} catch (e) {
		if (reading !== revision) return;
		canTriage.set(false);
		triageError.set((e as Error).message);
	}
}

// The menu can outlive a refresh. Compare with what was visible when it opened.
export async function setInboxTriage(key: string, value: InboxEntry | null, before: InboxEntry | null = inboxTriage.get()[key] ?? null) {
	const account = me.get();
	if (!account || !canTriage.get()) throw new Error('Jira preferences are unavailable.');
	if (writing) throw new Error('Wait for the current Inbox change to save.');
	const saving = ++revision;
	writing = true;
	try {
		if (!issueKey.test(key)) throw invalid();
		const saved = await preference.change(account, (entries) => {
			const now = Date.now();
			const previous = before ? active(before, now) : undefined;
			const current = entries[key];
			if (previous?.dismissedAt !== current?.dismissedAt || previous?.snoozedUntil !== current?.snoozedUntil) {
				inboxTriage.set(entries);
				throw new Error('Inbox changed elsewhere. Review the updated item and try again.');
			}
			const next = value && active(value, now);
			if (value && !next) throw new Error('This Inbox change has expired. Refresh and try again.');
			if (next) entries[key] = next;
			else delete entries[key];
			return entries;
		});
		if (saving !== revision) throw new Error('The active account changed.');
		inboxTriage.set(saved);
		triageError.set('');
	} catch (e) {
		if (saving === revision) triageError.set((e as Error).message);
		throw e;
	} finally {
		if (saving === revision) writing = false;
	}
}
