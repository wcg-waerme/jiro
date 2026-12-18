/** The unnamed group holds loose pins. Jira already stores filter stars, so only their folder needs a slot. */
export type FavoriteGroup = { name: string; ids: string[] };
export const emptyGroups = (): FavoriteGroup[] => [{ name: '', ids: [] }];

/** The preference is user editable. Only accept IDs that can safely be placed in a Jiro URL. */
const PIN = /^(?:mine|reported|recent|releases|[frb]-\d+|p-[a-zA-Z][\w]*|i-[a-zA-Z][\w]*-\d+|!b-\d+)$/;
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
		for (const id of ids) {
			if (typeof id !== 'string' || !PIN.test(id) || entries.has(id.replace(/^!/, ''))) throw invalid();
			entries.add(id.replace(/^!/, ''));
		}
		return { name, ids };
	});
}

export function encodeGroups(groups: FavoriteGroup[]): string {
	const value = JSON.stringify(groups.map(({ name, ids }) => [name, ...ids]));
	if (value.length > 255) throw new Error('Jira allows 255 characters for favorites. Shorten a folder name or remove a pin.');
	decodeGroups(value);
	return value;
}

/** null removes the pin, '' moves it out of its folder. A starred board in Jira stays starred there. */
export function moved(groups: FavoriteGroup[], id: string, folder: string | null, jiraBoard = false) {
	if (folder !== null && !groups.some((g) => g.name === folder)) throw new Error('This folder no longer exists.');
	return groups.map(({ name, ids }) => {
		const next = ids.filter((x) => x !== id && x !== '!' + id);
		if (name === folder && (name || !id.startsWith('f-'))) next.push(id);
		if (!name && folder === null && jiraBoard) next.push('!' + id);
		return { name, ids: next };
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
	return rest.map((g) => g.name ? g : { name: '', ids: [...g.ids, ...source.ids.filter((id) => !id.startsWith('f-'))] });
}
