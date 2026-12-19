import { atom, computed } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud } from './cloud-preference.ts';
import { alphabeticalGroups, changedFolder, decodeGroups, emptyGroups, encodeGroups, moved, reordered, type FavoriteGroup } from './favorites.ts';
export { orderedIds } from './favorites.ts';

const preference = cloudPreference('favorites', emptyGroups, decodeGroups, encodeGroups);
export const favoriteGroups = atom<FavoriteGroup[] | null>(null);
export const canPin = computed([me, favoriteGroups], (m, groups) => m?.kind === 'cloud' && !!groups);
export const favoritesError = atom('');
let writing = false;

export async function loadFavorites() {
	const account = me.get();
	if (account?.kind !== 'cloud' || writing) return;
	const before = favoriteGroups.get();
	try {
		const groups = await preference.read(account);
		if (currentCloud(account) && before === favoriteGroups.get() && !writing) {
			favoriteGroups.set(groups);
			favoritesError.set('');
		}
	} catch (e) {
		if (currentCloud(account)) favoritesError.set((e as Error).message);
	}
}

async function change(update: (current: FavoriteGroup[]) => FavoriteGroup[]) {
	const account = me.get();
	if (!account || !canPin.get()) throw new Error('Jira preferences are unavailable.');
	if (writing) throw new Error('Wait for the current favorite to save.');
	writing = true;
	try {
		const groups = await preference.change(account, update);
		if (currentCloud(account)) {
			favoriteGroups.set(groups);
			favoritesError.set('');
		}
	} finally {
		writing = false;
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
