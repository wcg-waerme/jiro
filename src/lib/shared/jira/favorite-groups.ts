/** The unnamed group holds loose pins. Old preferences have no ordering flags and sort by name. */
export type FavoriteGroup = { name: string; ids: string[]; manual?: boolean; manualFolders?: boolean };
export const emptyGroups = (): FavoriteGroup[] => [{ name: '', ids: [] }];

/** The preference is user editable. Only accept IDs that can safely be placed in a Jiro URL. */
const PIN = /^(?:mine|reported|recent|inbox|releases|[fr]-\d+|[!~]?(?:b-\d+|p-[a-zA-Z]\w*)|i-[a-zA-Z]\w*-\d+)$/;
// ! hides a Jira star in Jiro. ~ places it without keeping it pinned if Jira removes it.
export const pinId = (id: string) => id.replace(/^[!~]/, '');
export const readOnlyStar = (id: string) => id.startsWith('b-') || id.startsWith('p-');
export const placedIds = (group: FavoriteGroup) => group.ids.filter((id) => !id.startsWith('!')).map(pinId);
export const invalid = () => new Error('Could not read the favorites preference. It was left unchanged.');

export function decodeGroups(value: string): FavoriteGroup[] {
	let data;
	try {
		data = JSON.parse(value);
	} catch {
		throw invalid();
	}
	if (!Array.isArray(data) || !data.length) throw invalid();
	const names = new Set<string>();
	const entries = new Set<string>();
	return data.map((group, i) => {
		if (!Array.isArray(group)) throw invalid();
		const [name, ...ids] = group;
		if (typeof name !== 'string' || name.trim() !== name || (!i !== !name) || names.has(name.toLowerCase())) throw invalid();
		names.add(name.toLowerCase());
		const manual = ids[0] === '*';
		if (manual) ids.shift();
		const manualFolders = !i && ids[0] === '/';
		if (manualFolders) ids.shift();
		for (const id of ids) {
			if (typeof id !== 'string' || !PIN.test(id) || entries.has(pinId(id))) throw invalid();
			if (id.startsWith('~') && !name && !manual) throw invalid();
			entries.add(pinId(id));
		}
		return { name, ids, ...(manual && { manual }), ...(manualFolders && { manualFolders }) };
	});
}

// Keep even a very large sidebar to at most 16 Jira preference parts.
export const FAVORITES_LIMIT = 4000;

export function encodeGroups(groups: FavoriteGroup[], limit = FAVORITES_LIMIT): string {
	const value = JSON.stringify(groups.map(({ name, ids, manual, manualFolders }) =>
		[name, ...(manual ? ['*'] : []), ...(manualFolders ? ['/'] : []), ...ids]));
	if (value.length > limit) throw new Error(`Favorites are full (${value.length}/${limit} characters). Shorten a folder name or reset the order.`);
	decodeGroups(value);
	return value;
}
