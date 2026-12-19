import { atom, computed } from 'nanostores';
import { JiraError, rest, type Me } from '#lib/shared/jira/api.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { fail, me } from '#lib/modules/session/model/session.model.ts';
import { alphabeticalGroups, changedFolder, decodeGroups, emptyGroups, encodeGroups, moved, reordered, type FavoriteGroup } from './favorites.ts';
export { orderedIds } from './favorites.ts';

// A Cloud user preference is scoped by Jira to this site and account. Keep only IDs and folder names there.
const path = 'api/3/mypreferences?key=jiro.favorites.v1';
export const favoriteGroups = atom<FavoriteGroup[] | null>(null);
export const canPin = computed([me, favoriteGroups], (m, groups) => m?.kind === 'cloud' && !!groups);
export const favoritesError = atom('');
let writing = false;

// These are plain text. Bypass the proxy's long-lived cache for non-JSON responses, even across sign-ins.
async function preference(account: Me, value?: string) {
	if (me.get() !== account) throw new Error('The active account changed.');
	const response = await fetch(rest(path), {
		method: value === undefined ? 'GET' : 'PUT',
		headers: {
			...(account.sessionId && { 'X-Jiro-Session': account.sessionId }),
			...(value !== undefined && { 'Content-Type': 'text/plain' })
		},
		cache: 'no-store',
		body: value
	});
	if (me.get() !== account) throw new Error('The active account changed.');
	if (response.status === 404 && value === undefined) return emptyGroups();
	if (!response.ok) {
		const err = new JiraError(`Jira refused the favorites preference (${response.status}).`, response.status);
		if (response.status === 401) fail(err);
		throw err;
	}
	return value === undefined ? decodeGroups(await response.text()) : undefined;
}

export async function loadFavorites() {
	const account = me.get();
	if (account?.kind !== 'cloud' || writing) return;
	const before = favoriteGroups.get();
	try {
		const groups = await preference(account);
		if (groups && me.get() === account && before === favoriteGroups.get() && !writing) {
			favoriteGroups.set(groups);
			favoritesError.set('');
		}
	} catch (e) {
		if (me.get() === account) favoritesError.set((e as Error).message);
	}
}

async function change(update: (current: FavoriteGroup[]) => FavoriteGroup[]) {
	const account = me.get();
	if (!account || !canPin.get()) throw new Error('Jira preferences are unavailable.');
	if (writing) throw new Error('Wait for the current favorite to save.');
	writing = true;
	const release = holdUpdate();
	try {
		// Serialize read-modify-write across tabs. Different devices still share Jira's last write.
		const save = async () => {
			const groups = update((await preference(account))!);
			await preference(account, encodeGroups(groups));
			favoriteGroups.set(groups);
			favoritesError.set('');
		};
		const owner = JSON.stringify([account.site, account.user.id]);
		if (navigator.locks) await navigator.locks.request(`jiro:favorites:${owner}`, save);
		else await save();
	} finally {
		writing = false;
		release();
	}
}

export const moveFavorite = (id: string, folder: string | null, jiraBoard = false) => change((groups) => moved(groups, id, folder, jiraBoard));
export const saveFavoriteFolder = (from: string | null, to: string | null) => change((groups) => changedFolder(groups, from, to?.trim() ?? null));
export const resetFavoriteOrder = () => change(alphabeticalGroups);

export function reorderFavorites(folder: string | null, order: string[]) {
	// The gesture applied to a particular list. A second tab may have moved or removed a pin meanwhile.
	const snapshot = favoriteGroups.get();
	return change((groups) => {
		if (!snapshot || encodeGroups(snapshot) !== encodeGroups(groups)) {
			favoriteGroups.set(groups);
			throw new Error('Favorites changed elsewhere. Review the updated list and try again.');
		}
		return reordered(groups, folder, order);
	});
}
