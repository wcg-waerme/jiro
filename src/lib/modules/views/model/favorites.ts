/** The unnamed group holds loose pins. Old preferences have no ordering flags and sort by name. */
export type FavoriteGroup = { name: string; ids: string[]; manual?: boolean; manualFolders?: boolean };
export const emptyGroups = (): FavoriteGroup[] => [{ name: '', ids: [] }];

/** The preference is user editable. Only accept IDs that can safely be placed in a Jiro URL. */
const PIN = /^(?:mine|reported|recent|inbox|releases|[fr]-\d+|[!~]?(?:b-\d+|p-[a-zA-Z]\w*)|i-[a-zA-Z]\w*-\d+)$/;
// ! hides a Jira star in Jiro. ~ places it without keeping it pinned if Jira removes it.
const pinId = (id: string) => id.replace(/^[!~]/, '');
const readOnlyStar = (id: string) => id.startsWith('b-') || id.startsWith('p-');
export const placedIds = (group: FavoriteGroup) => group.ids.filter((id) => !id.startsWith('!')).map(pinId);
const invalid = () => new Error('Could not read the favorites preference in Jira. It was left unchanged.');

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

export function encodeGroups(groups: FavoriteGroup[]): string {
	const value = JSON.stringify(groups.map(({ name, ids, manual, manualFolders }) =>
		[name, ...(manual ? ['*'] : []), ...(manualFolders ? ['/'] : []), ...ids]));
	if (value.length > FAVORITES_LIMIT) throw new Error(`Favorites are full (${value.length}/${FAVORITES_LIMIT} characters). Shorten a folder name or reset the order.`);
	decodeGroups(value);
	return value;
}

/** New Jira stars follow the manually arranged items. Unavailable entries keep their slots in the preference. */
export function orderedIds(group: FavoriteGroup | undefined, alphabetical: string[]) {
	if (!group?.manual) return alphabetical;
	const remaining = new Set(alphabetical);
	return [...placedIds(group).filter((id) => remaining.delete(id)), ...remaining];
}

/** A null group orders the folders themselves. Reorder only the visible subset, leaving hidden pins intact. */
export function reordered(groups: FavoriteGroup[], folder: string | null, order: string[]): FavoriteGroup[] {
	const ids = new Set(order);
	if (ids.size !== order.length) throw invalid();
	if (folder === null) {
		const folders = new Map(groups.slice(1).map((g) => [g.name, g]));
		if (ids.size !== folders.size || order.some((name) => !folders.has(name))) throw invalid();
		return [{ ...groups[0], manualFolders: true }, ...order.map((name) => folders.get(name)!)];
	}
	const target = groups.find((g) => g.name === folder);
	if (!target) throw new Error('This folder no longer exists.');
	const next = order.map((id) => {
		if (target.ids.includes(id)) return id;
		if (!folder && id.startsWith('f-')) return id;
		if (readOnlyStar(id) && (!folder || target.ids.includes('~' + id))) return '~' + id;
		throw invalid();
	});
	let i = 0;
	const arranged = target.ids.map((id) => !id.startsWith('!') && ids.has(pinId(id)) ? next[i++] : id);
	return groups.map((g) => g === target ? { ...g, manual: true, ids: [...arranged, ...next.slice(i)] } : g);
}

/** Drop only the ordering metadata. Jira still owns the loose stars. */
export function alphabeticalGroups(groups: FavoriteGroup[]): FavoriteGroup[] {
	return groups.map(({ name, ids }) => ({ name, ids: name ? ids : ids.filter((id) => !id.startsWith('~') && !id.startsWith('f-')) }));
}

/** null removes the pin, '' moves it out of its folder. Preserve explicit Jiro pins even if Jira also starred them. */
export function moved(groups: FavoriteGroup[], id: string, folder: string | null, jiraStar = false) {
	if (folder !== null && !groups.some((g) => g.name === folder)) throw new Error('This folder no longer exists.');
	const followsJira = jiraStar && !groups.some((g) => g.ids.includes(id));
	return groups.map((g) => {
		const next = g.ids.filter((x) => pinId(x) !== id);
		if (g.name === folder && (g.name || g.manual || (!followsJira && !id.startsWith('f-')))) next.push(followsJira ? '~' + id : id);
		if (!g.name && folder === null && jiraStar) next.push('!' + id);
		return { ...g, ids: next };
	});
}

/** A deleted folder releases its contents into Favorites. It never deletes views or changes Jira filter stars. */
export function changedFolder(groups: FavoriteGroup[], from: string | null, to: string | null) {
	if (to !== null) {
		if (!to.trim()) throw new Error('Enter a folder name.');
		if (groups.some((g) => g.name !== from && g.name.toLowerCase() === to.toLowerCase())) throw new Error('This folder already exists.');
		if (from === null) return [...groups, { name: to, ids: [] }];
	}
	const source = groups.find((g) => g.name === from && !!from);
	if (!source) throw new Error('This folder no longer exists.');
	if (to) return groups.map((g) => g === source ? { ...g, name: to } : g);
	const rest = groups.filter((g) => g !== source);
	return rest.map((g) => g.name ? g : { ...g, ids: [...g.ids, ...source.ids.filter((id) => g.manual || (!id.startsWith('~') && !id.startsWith('f-')))] });
}
