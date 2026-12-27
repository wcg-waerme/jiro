import { fromStore } from 'svelte/store';
import { SvelteSet } from 'svelte/reactivity';
import { INBOX, releases, sprints, boards, BUILTIN, chosenFacets, cut, extent, chosenPeople, choose, displays, listed, lists, matches, knownSpaces, reviewerField, drafts, drafted, criteria, searched, searchView, setDisplay, discardDisplay, setFacets, shownProps, doneOf, DONE_DAYS, kidsOf, sync, syncing, viewFor, views, UNAVAILABLE_FILTER, withFilter, type Mode } from '#lib/modules/views/model/index.ts';
import { page } from '$app/state';
import { columns, contextOf, group, groupOf } from '#lib/modules/issue/model/grouping.ts';
import { people, UNASSIGNED } from '#lib/shared/helpers/people.ts';
import { and, type Issue } from '#lib/shared/jira/api.ts';
import { issues, sprintField } from '#lib/modules/issue/model/index.ts';
import { me } from '#lib/modules/session/model/index.ts';

// Bridge the Jira stores once. Local queries, folded branches and snapshots belong to one page.
const boardsStore = fromStore(boards);
const chosenFacetsStore = fromStore(chosenFacets);
const chosenPeopleStore = fromStore(chosenPeople);
const criteriaStore = fromStore(criteria);
const displaysStore = fromStore(displays);
const draftsStore = fromStore(drafts);
const extentStore = fromStore(extent);
const issuesStore = fromStore(issues);
const knownSpacesStore = fromStore(knownSpaces);
const listsStore = fromStore(lists);
const meStore = fromStore(me);
const releasesStore = fromStore(releases);
const reviewerFieldStore = fromStore(reviewerField);
const searchedStore = fromStore(searched);
const sprintFieldStore = fromStore(sprintField);
const sprintsStore = fromStore(sprints);
const syncingStore = fromStore(syncing);
const viewsStore = fromStore(views);

// Results and the toolbar can unmount while Jira is processing a write. Keep each
// operation locked for the lifetime of the request, even after going back.
function writeGuard() {
	let pending = $state(false);
	return {
		get pending() { return pending; },
		async run(action: () => Promise<void>) {
			if (pending) return;
			pending = true;
			try {
				await action();
			} finally {
				pending = false;
			}
		},
	};
}

export function issueView(menuPage: () => boolean) {
	/** The view as Jira has it; `view`, as the page shows it: a saved filter with the edits not saved yet. */
	const routeView = $derived(meStore.current ? page.params.view : undefined);
	const base = $derived(routeView === 'search' ? searchView(searchedStore.current, criteriaStore.current) : viewFor(routeView ?? 'mine', viewsStore.current, knownSpacesStore.current, boardsStore.current, releasesStore.current));
	const view = $derived(drafted(base, draftsStore.current));
	const filterView = $derived(base.id.startsWith('f-'));
	const search = $derived(view.id === 'search');
	/** The issue open in the main panel. */
	const key = $derived(page.params.key ?? null);

	// A rules overlay narrows the source query. It must not replace the board's configuration,
	// overwrite sidebar counts or inherit the last results of a different rule set.
	let overlays = $state<Record<string, { rules: string; people: string[]; facets: string[] }>>({});
	const overlay = $derived(overlays[view.id]);
	const rules = $derived(overlay?.rules ?? '');
	const results = $derived(rules && view.jql ? { id: view.id + '~rules', name: view.name, jql: and(view.jql, rules) } : view);
	const busy = $derived(syncingStore.current.includes(results.id));
	const all = $derived(rules && listsStore.current[results.id]?.jql !== results.jql ? [] : listed(issuesStore.current, listsStore.current, results.id));

	// A saved filter already says whose tickets to show. Respect any additional filter the user explicitly chose.
	const chosen = $derived(overlay?.people ?? chosenPeopleStore.current[view.id] ?? (base === UNAVAILABLE_FILTER || BUILTIN.some((v) => v.id === view.id) || view.id === 'search' || filterView || view.release || !meStore.current ? [] : [meStore.current.user.id]));
	const persons = $derived(people(all, meStore.current?.user.id));
	const facets = $derived(overlay?.facets ?? chosenFacetsStore.current[view.id] ?? []);
	const filterCount = $derived(chosen.length + facets.length + Number(!!rules));
	let query = $state('');
	const passes = (i: Issue, q: string) =>
		(!chosen.length || chosen.includes(i.assignee?.id ?? UNASSIGNED)) &&
		matches(facets, i) &&
		(!q || i.key.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q) || i.assignee?.name.toLowerCase().includes(q));
	const shown = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return all.filter((i) => passes(i, q));
	});

	// Insights counts what a view of open issues leaves out too: its issues done in the last 90 days, synced while it shows
	const done = $derived(doneOf(results));
	$effect(() => void (mode === 'insights' && done && sync(done)));
	// all its done ones of the same days, then: those the JQL keeps (Done without a resolution) too
	const counted = $derived.by(() => {
		if (mode !== 'insights' || !done) return shown;
		const q = query.trim().toLowerCase();
		const since = new Date(Date.now() - DONE_DAYS * 86_400_000).toISOString();
		const open = shown.filter((i) => i.status.cat !== 'done' || i.updated >= since);
		const has = new Set(open.map((i) => i.key));
		return [...open, ...(listsStore.current[done.id]?.jql === done.jql ? listed(issuesStore.current, listsStore.current, done.id) : []).filter((i) => !has.has(i.key) && passes(i, q))];
	});
	// and every issue of its open epics, so an epic's progress counts those no synced view has; quiet: Server has no `parent`
	const kids = $derived.by(() => (mode === 'insights' ? kidsOf(results, counted.filter((i) => i.status.cat !== 'done' && /epic/i.test(i.type)).map((i) => i.key)) : null));
	$effect(() => void (kids && sync(kids, false, undefined, true)));

	// Display: list or board, grouping, order, what a row or card shows
	const display = $derived(displaysStore.current[view.id] ?? {});
	const mode = $derived(display.mode ?? (view.board ? 'board' : 'list'));
	const show = $derived(shownProps({ ...display, mode }, view.id));
	const grouping = $derived(display.group ?? groupOf(view));
	// a Scrum board's: its list is the backlog, grouped by sprint; its board the active sprint's, as in Jira
	const scrum = $derived(view.board?.type === 'scrum' ? view.board.id : null);
	const planning = $derived(!!(scrum && sprintFieldStore.current && sprintsStore.current[scrum]));
	const boardSprints = $derived(scrum ? (sprintsStore.current[scrum] ?? []) : []);
	// which is active by the board's sprints: starting one changes no issue's `updated`, so the cached issues don't know
	const active = $derived(new Set(boardSprints.filter((s) => s.state === 'active').map((s) => s.id)));
	const onBoard = $derived(scrum ? shown.filter((i) => planning && i.sprint && active.has(i.sprint.id)) : shown);
	const sprintList = $derived(planning && mode === 'list' && grouping === 'sprint');
	const context = $derived(display.hierarchy && display.outside && mode !== 'insights' ? contextOf(issuesStore.current, mode === 'board' ? onBoard : shown) : undefined);
	const collapsed = new SvelteSet<string>();
	const groups = $derived(mode !== 'board' ? group(shown, grouping, display.order ?? 'jira', boardSprints, display, collapsed, context) : []);
	// the rows in the order on screen: J/K step through them
	const ordered = $derived(mode !== 'board' ? groups.flatMap((g) => g.issues) : columns(onBoard, [], view.board?.columns, display, context).flatMap((c) => c.issues));
	const count = $derived(mode === 'board' ? ordered.length : shown.length);
	// Lists render in chunks. Keep their folded groups and let the order grow as more issues load.
	// Timeline and Inbox render their complete row order, including undated rows moved to the end.
	let foldedGroups = $state.raw<Set<string> | null>(null);
	let snapshotKeys = $state.raw<string[] | null>(null);
	const order = $derived.by(() => {
		// Reading a notification can remove it from an unread-only list. Step through
		// the visible order at open time, even while the Inbox is unmounted.
		if (view.id === INBOX.id) return (snapshotKeys ?? []).flatMap((k) => issuesStore.current[k] ?? []);
		if (!key) return ordered;
		const hidden = foldedGroups;
		if (hidden?.size) return groups.flatMap((g) => hidden.has(g.id) ? [] : g.issues);
		if (!snapshotKeys) return ordered;
		const byKey = new Map(ordered.map((i) => [i.key, i]));
		return snapshotKeys.flatMap((k) => byKey.get(k) ?? []);
	});
	const setMode = (m: Mode) => setDisplay(view.id, { mode: m });
	const unsupportedFilter = $derived(facets.some((f) => f.startsWith('m:') || (f.startsWith('v:') && !reviewerFieldStore.current)));
	function selectPeople(ids: string[]) {
		if (overlay) overlay.people = ids;
		else choose(view.id, ids);
	}
	function selectFacets(ids: string[]) {
		if (overlay) overlay.facets = ids;
		else setFacets(view.id, ids);
	}
	/** The same Jira query backs both the visual editor and Save as view. */
	function filterQuery() {
		if (unsupportedFilter) throw new Error('This filter needs a Jira field ID. Set the team or reviewer in JQL.');
		if (query.trim()) throw new Error('Clear Find in view first. Jira cannot save this local match.');
		if (!view.jql) throw new Error('Wait for the Jira query to load.');
		let jql = withFilter(results.jql, chosen, facets, reviewerFieldStore.current);
		if (mode === 'board' && view.board) {
			if (scrum) {
				if (!active.size) throw new Error('There is no active sprint on this board.');
				jql = and(jql, 'sprint in (' + [...active].join(', ') + ')');
			}
			const statuses = new Set(view.board.columns?.flatMap((column) => column.statuses));
			if (!statuses.size) throw new Error('Wait for the board columns to load.');
			jql = and(jql, 'status in (' + [...statuses].join(', ') + ')');
		}
		return jql;
	}
	function clearFilter() {
		delete overlays[view.id];
		choose(view.id, []);
		setFacets(view.id, []);
	}
	const firstLoad = $derived(!listsStore.current[results.id]);
	// the sync stopped at its limit: the view has more in Jira than here
	// Jira has more than the view's list: the list loads them as its end is scrolled to; the board and Insights say so
	const capped = $derived(cut(listsStore.current, extentStore.current, results.id));

	// Compare stable values. A background sync can replace the view object without changing its meaning.
	const viewId = $derived(view.id);
	$effect(() => {
		const id = viewId;
		return () => discardDisplay(id);
	});
	const selectionScope = $derived(menuPage() ? 'menu' : JSON.stringify([view.id, results.jql, mode, grouping]));
	$effect(() => {
		void viewId;
		void menuPage();
		collapsed.clear();
		query = '';
	});
	$effect(() => {
		void selectionScope;
		foldedGroups = snapshotKeys = null;
	});

	return {
		sprintWrite: writeGuard(), viewSave: writeGuard(),
		selectPeople, selectFacets, clearFilter, filterQuery, setMode, collapsed,
		setRules(where: string) {
			// Rules are temporary. Folding existing choices into them must not change another
			// tab's filters or remove the Space's default assignee after a reload.
			if (where) overlays[view.id] = { rules: where, people: [], facets: [] };
			else clearFilter();
		},
		snapshot(hidden: Set<string> | null, keys: string[] | null) {
			foldedGroups = hidden;
			snapshotKeys = keys;
		},
		get fixedOrder() { return !!snapshotKeys; },
		get hasSnapshot() { return !!(snapshotKeys || foldedGroups); },
		get query() { return query; },
		set query(value: string) { query = value; },
		get base() { return base; },
		get view() { return view; },
		get viewId() { return viewId; },
		get key() { return key; },
		get filterView() { return filterView; },
		get search() { return search; },
		get results() { return results; },
		get rules() { return rules; },
		get busy() { return busy; },
		get firstLoad() { return firstLoad; },
		get capped() { return capped; },
		get all() { return all; },
		get chosen() { return chosen; },
		get persons() { return persons; },
		get facets() { return facets; },
		get filterCount() { return filterCount; },
		get unsupportedFilter() { return unsupportedFilter; },
		get shown() { return shown; },
		get counted() { return counted; },
		get display() { return display; },
		get mode() { return mode; },
		get show() { return show; },
		get grouping() { return grouping; },
		get scrum() { return scrum; },
		get planning() { return planning; },
		get boardSprints() { return boardSprints; },
		get active() { return active; },
		get onBoard() { return onBoard; },
		get sprintList() { return sprintList; },
		get context() { return context; },
		get groups() { return groups; },
		get ordered() { return ordered; },
		get order() { return order; },
		get count() { return count; },
		get selectionScope() { return selectionScope; },
	};
}

export type IssueView = ReturnType<typeof issueView>;
