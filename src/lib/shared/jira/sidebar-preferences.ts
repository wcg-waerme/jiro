import { listOf, oneOf, validOptions, type Check } from './setting-checks.ts';

export const SECTIONS = ['Favorites', 'Views', 'Boards', 'Spaces'] as const;
export type Section = typeof SECTIONS[number];
export type OrderedSection = Exclude<Section, 'Favorites'>;
export const SORTS = { personal: 'Personal order', name: 'Alphabetical', used: 'Recently used', changed: 'Recently changed' };
export type Sort = keyof typeof SORTS;
export type Sidebar = Record<Section, Sort> & Record<`${OrderedSection}Order`, string[]> & { recent: string[] };

const sort = oneOf(Object.keys(SORTS));
const ids = (pattern: RegExp) => listOf((id) => typeof id === 'string' && pattern.test(id));
export const isDestination = (id: string) => /^(?:mine|reported|recent|inbox|releases|[frb]-\d+|p-[a-zA-Z]\w*|i-[a-zA-Z]\w*-\d+)$/.test(id);
export const sidebarChecks: Record<keyof Sidebar, Check> = {
	Favorites: sort, Views: sort, Boards: sort, Spaces: sort,
	ViewsOrder: ids(/^f-\d+$/),
	BoardsOrder: ids(/^b-\d+$/),
	SpacesOrder: ids(/^p-[a-zA-Z]\w*$/),
	recent: listOf((id) => typeof id === 'string' && isDestination(id))
};

export function validSidebar(value: unknown): value is Partial<Sidebar> {
	return validOptions<Sidebar>(value, sidebarChecks);
}
