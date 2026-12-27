import { atom, computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { search, type Me } from '#lib/shared/jira/api.ts';
import { issues } from '#lib/modules/issue/model/issue.model.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud, preferenceLimit } from './cloud-preference.ts';
import { alphabeticalGroups, changedFolder, decodeGroups, emptyGroups, encodeGroups, moved, reordered, type FavoriteGroup } from './favorites.ts';
export { orderedIds, placedIds } from './favorites.ts';

const encode = (groups: FavoriteGroup[]) => encodeGroups(groups, preferenceLimit());
const preference = cloudPreference('favorites', emptyGroups, decodeGroups, encode);
export const favoriteGroups = atom<FavoriteGroup[] | null>(null);
export const canPin = computed([me, favoriteGroups], (m, groups) => m?.kind === 'cloud' && !!groups);
export const favoritesError = atom('');
let writing = false;

// Restore pins and hidden stars alongside the same account's cached spaces and boards.
// The cache is for display only. Every edit still starts from the latest confirmed preference.
export function restoreFavorites(text: unknown) {
	if (me.get()?.kind === 'cloud' && typeof text === 'string') {
		try {
			return favoriteGroups.set(decodeGroups(text));
		} catch { /* An unreadable cache can wait for discovery. */ }
	}
	favoriteGroups.set(null);
}

function remember(groups: FavoriteGroup[]) {
	void db.set('favorites', encode(groups));
	favoriteGroups.set(groups);
	favoritesError.set('');
}

// A pin may be outside all warm lists on this device. Fetch titles in batches without opening or reading issues.
export const pinTitles = atom<Record<string, string>>({});
async function loadTitles(account: Me, groups: FavoriteGroup[]) {
	const keys = groups.flatMap((g) => g.ids.filter((id) => id.startsWith('i-')).map((id) => id.slice(2))).filter((key) => !issues.get()[key]);
	const titles: Record<string, string> = {};
	pinTitles.set({});
	for (let i = 0; i < keys.length; i += 100) {
		const batch = keys.slice(i, i + 100);
		const rows = await search('cloud', 'key in (' + batch.join(',') + ')', ['summary'], batch.length);
		if (!currentCloud(account) || favoriteGroups.get() !== groups) return;
		for (const row of rows) if (batch.includes(row.key) && typeof row.fields?.summary === 'string') titles[row.key] = row.fields.summary;
		pinTitles.set({ ...titles });
	}
}

export async function loadFavorites() {
	const account = me.get();
	if (account?.kind !== 'cloud' || writing) return;
	const before = favoriteGroups.get();
	try {
		const groups = await preference.read(account);
		if (currentCloud(account) && before === favoriteGroups.get() && !writing) {
			remember(groups);
			void loadTitles(account, groups).catch(() => { /* Keep keys usable if the search is unavailable. */ });
		}
	} catch (e) {
		if (currentCloud(account) && before === favoriteGroups.get() && !writing) favoritesError.set((e as Error).message);
	}
}

async function change(update: (current: FavoriteGroup[]) => FavoriteGroup[]) {
	const account = me.get();
	if (!account || !canPin.get()) throw new Error('Jira preferences are unavailable.');
	if (writing) throw new Error('Wait for the current favorite to save.');
	writing = true;
	try {
		const groups = await preference.change(account, update);
		if (currentCloud(account)) remember(groups);
	} finally {
		writing = false;
	}
}

export const savePin = (id: string, folder: string | null, jiraStar: boolean) => change((groups) => moved(groups, id, folder, jiraStar));
export const restoreJiraStars = () => change((groups) => groups.map((g) => ({ ...g, ids: g.ids.filter((id) => !id.startsWith('!')) })));
export const saveFavoriteFolder = (from: string | null, to: string | null) => change((groups) => changedFolder(groups, from, to?.trim() ?? null));
export const resetFavoriteOrder = () => change(alphabeticalGroups);

export function reorderFavorites(folder: string | null, order: string[]) {
	// The gesture applied to a particular list. A second tab may have moved or removed a pin meanwhile.
	const snapshot = favoriteGroups.get();
	return change((groups) => {
		if (!snapshot || encode(snapshot) !== encode(groups)) {
			remember(groups);
			throw new Error('Favorites changed elsewhere. Review the updated list and try again.');
		}
		return reordered(groups, folder, order);
	});
}
