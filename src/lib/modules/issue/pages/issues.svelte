<script lang="ts" module>
	import { day, kept, rem } from '#lib/shared/helpers/ui.ts';

	// the panels' widths in rem, dragged by their edges
	const SIDEBAR = 14;
	const PEEK = 28.75;
	const sideWidth = kept('rem.sidebar', SIDEBAR);
	const peekWidth = kept('rem.peek', PEEK);
</script>

<script lang="ts">
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { SvelteSet } from 'svelte/reactivity';
	import Star from '@lucide/svelte/icons/star';
	import Share2 from '@lucide/svelte/icons/share-2';
	import { ViewSharing } from '#lib/modules/views/components/view-sharing/index.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { canPin, favoriteIds, jiraStars, favoriteAction, refreshFavorites, toggleFavorite, viewScopes } from '#lib/modules/views/model/index.ts';
	import Command from '@lucide/svelte/icons/command';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { InboxList } from '#lib/modules/views/components/inbox-list/index.ts';
	import { defaultInboxFilter, fillInbox, INBOX, loadTriage, lookInboxIssue, notifyInbox, unreadInbox } from '#lib/modules/views/model/index.ts';
	import { loadDisplay, loadPersonalSettings, manualUnread, settingsStatus, visitDestination } from '#lib/modules/views/model/index.ts';
	import Inbox from '@lucide/svelte/icons/inbox';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import Menu from '@lucide/svelte/icons/menu';
	import ListFilter from '@lucide/svelte/icons/list-filter';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import TextSearch from '@lucide/svelte/icons/text-search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { Spring } from 'svelte/motion';
	import { flushSync, setContext, tick, untrack } from 'svelte';
	import { beforeNavigate, goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { CommandPalette, type Action } from '#lib/modules/app/components/command-palette/index.ts';
	import { BulkBar } from '#lib/modules/issue/components/bulk-bar/index.ts';
	import { Shortcuts } from '#lib/modules/app/components/shortcuts/index.ts';
	import { CreateBoard } from '#lib/modules/views/components/create-board/index.ts';
	import { CreateIssue } from '#lib/modules/issue/components/create-issue/index.ts';
	import { TransitionForm } from '#lib/modules/issue/components/transition-form/index.ts';
	import { IssueBoard } from '#lib/modules/issue/components/issue-board/index.ts';
	import { IssueInsights } from '#lib/modules/issue/components/issue-insights/index.ts';
	import { IssueControls } from '#lib/modules/issue/components/issue-controls/index.ts';
	import { IssueList } from '#lib/modules/issue/components/issue-list/index.ts';
	import { IssueTimeline } from '#lib/modules/issue/components/issue-timeline/index.ts';
	import { IssueMenu } from '#lib/modules/issue/components/issue-menu/index.ts';
	import { PropPicker, type Prop } from '#lib/modules/issue/components/prop-picker/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { DisplayMenu } from '#lib/modules/views/components/display-menu/index.ts';
	import { FilterPicker } from '#lib/modules/views/components/filter-picker/index.ts';
	import { SearchFields } from '#lib/modules/views/components/search-fields/index.ts';
	import { Sidebar } from '#lib/modules/views/components/sidebar/index.ts';
	import { TabBar } from '#lib/modules/views/components/tab-bar/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { columns, contextOf, group, groupOf, type Group } from '#lib/modules/issue/model/grouping.ts';
	import { people, UNASSIGNED } from '#lib/shared/helpers/people.ts';
	import { and, splitQuery, type Issue, type Sprint, type Transition } from '#lib/shared/jira/api.ts';
	import { each, flush, issues, moveTo, moveToGroup, notice as told, open, queue, requestFiles, setRequestFiles, seen, sprintField, toSprint, transition, undo, unread, watch } from '#lib/modules/issue/model/index.ts';
	import type { Column } from '#lib/modules/issue/model/index.ts';
	import { completeSprint, createSprint, findReleases, overdue, releaseLine, RELEASES, releases, sprints, startSprint } from '#lib/modules/views/model/index.ts';
	import { ReleaseList } from '#lib/modules/views/components/release-list/index.ts';
	import { boards, rememberBoard, BUILTIN, chosenFacets, cut, extent, more, rank, ranked, chooseField, fieldsFor, chosenPeople, choose, displays, listed, lists, matches, oldModes, projects, knownSpaces, reviewerField, saveFilter, drafts, drafted, editFilter, oneLine, saveDraft, criteria, searched, asJql, searchText, advancedSearch, isJql, searchFor, searchView, setDisplay, setFacets, shownProps, doneOf, DONE_DAYS, insightJql, kidsOf, sync, syncing, viewFor, views, UNAVAILABLE_FILTER, warm, withFilter, type Mode, type Role } from '#lib/modules/views/model/index.ts';
	import { error, me, offline } from '#lib/modules/session/model/index.ts';
	import { diagnostics, ISSUES, load, ready, signOut } from '#lib/modules/app/model/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';

	/** The view as Jira has it; `view`, as the page shows it: a saved filter with the edits not saved yet. */
	const base = $derived(page.params.view === 'search' ? searchView($searched, $criteria) : viewFor(page.params.view ?? 'mine', $views, $knownSpaces, $boards, $releases));
	const view = $derived(drafted(base, $drafts));
	const filterView = $derived(base.id.startsWith('f-'));
	// A field picker should compose with what is being typed, even before Enter runs the search.
	const applied = $derived(filterView ? $drafts[base.id] ?? oneLine(base.jql) : $searched);
	let typed = $state<string | null>(null);
	let editQuery = $state(false);
	const raw = $derived(filterView || $advancedSearch);
	const visibleQuery = $derived(typed ?? (raw ? applied : searchText(applied)));
	const input = $derived(typed === null ? applied : raw || isJql(typed) ? typed : searchText(applied, typed));
	const pending = $derived((filterView || base.id === 'search') && input !== applied);
	function applyInput(q: string, advanced = $advancedSearch) {
		typed = null;
		if (filterView) editFilter(base, q);
		else if (base.id === 'search') searchFor(q, {}, advanced && !!q);
	}
	function editJql() {
		if (filterView) editQuery = true;
		else {
			typed = asJql(input);
			advancedSearch.set(true);
		}
		tick().then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus());
	}
	function toggleJql() {
		if (!$advancedSearch) return editJql();
		if (pending) applyInput(input, false);
		else { typed = null; advancedSearch.set(false); }
	}
	/** Search's name for the view it is saved as; null while not saving. */
	let naming = $state<string | null>(null);
	let star = $state<HTMLButtonElement>();
	let saving = $state(false);
	const search = $derived(view.id === 'search');
	const systemView = $derived(BUILTIN.some((v) => v.id === view.id) || view.id === 'inbox');
	const starred = $derived($favoriteIds.has(view.id));
	const starAction = $derived(favoriteAction(starred, $jiraStars.has(view.id)));
	function favorite() {
		if (search) naming = naming === null ? '' : null;
		else toggleFavorite(base).catch(report);
	}
	/** The issue open in the main panel. */
	const key = $derived(page.params.key ?? null);
	const current = $derived(key ? $issues[key] : undefined);
	// A rules overlay narrows the source query. It must not replace the board's configuration,
	// overwrite sidebar counts or inherit the last results of a different rule set.
	let overlays = $state<Record<string, { rules: string; people: string[]; facets: string[] }>>({});
	const overlay = $derived(overlays[view.id]);
	const rules = $derived(overlay?.rules ?? '');
	const results = $derived(rules && view.jql ? { id: view.id + '~rules', name: view.name, jql: and(view.jql, rules) } : view);
	const busy = $derived($syncing.includes(results.id));
	const all = $derived(rules && $lists[results.id]?.jql !== results.jql ? [] : listed($issues, $lists, results.id));

	// A saved filter already says whose tickets to show. Respect any additional filter the user explicitly chose.
	const chosen = $derived(overlay?.people ?? $chosenPeople[view.id] ?? (base === UNAVAILABLE_FILTER || BUILTIN.some((v) => v.id === view.id) || view.id === 'search' || filterView || view.release || !$me ? [] : [$me.user.id]));
	const persons = $derived(people(all, $me?.user.id));
	const facets = $derived(overlay?.facets ?? $chosenFacets[view.id] ?? []);
	const filterCount = $derived(chosen.length + facets.length + Number(!!rules));
	const personLabel = (id: string) => id === $me?.user.id ? 'Me' : id === UNASSIGNED ? 'Unassigned' : persons.find((p) => p.id === id)?.user?.name ?? id;
	function facetLabel(id: string) {
		const value = id.slice(2);
		if (id.startsWith('s:')) return all.find((i) => i.status.id === value)?.status.name ?? value;
		if (id.startsWith('r:')) return `Reporter · ${all.find((i) => i.reporter?.id === value)?.reporter?.name ?? value}`;
		if (id.startsWith('v:')) return `Reviewer · ${all.flatMap((i) => i.reviewers ?? []).find((u) => u.id === value)?.name ?? value}`;
		return value;
	}

	let query = $state('');
	let localOpen = $state(false);
	let localInput = $state<HTMLInputElement>();
	function findInView() {
		if (narrow || compact) flushSync(() => (localOpen = true));
		localInput?.focus();
	}
	function closeFind() {
		localOpen = false;
		query = '';
	}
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
		return [...open, ...($lists[done.id]?.jql === done.jql ? listed($issues, $lists, done.id) : []).filter((i) => !has.has(i.key) && passes(i, q))];
	});
	// and every issue of its open epics, so an epic's progress counts those no synced view has; quiet: Server has no `parent`
	const kids = $derived.by(() => (mode === 'insights' ? kidsOf(results, counted.filter((i) => i.status.cat !== 'done' && /epic/i.test(i.type)).map((i) => i.key)) : null));
	$effect(() => void (kids && sync(kids, false, undefined, true)));
	/** Search for the issues behind an Insights number, the Filter folded in. */
	function searchInsight(clause: string, days: number) {
		searchFor(withFilter(insightJql(results, clause, days), chosen, facets, $reviewerField), {}, false);
		go('search', null);
	}

	// Display: list or board, grouping, order, what a row or card shows
	const display = $derived($displays[view.id] ?? {});
	const mode = $derived(display.mode ?? oldModes[view.id] ?? (view.board ? 'board' : 'list'));
	const show = $derived(shownProps({ ...display, mode }, view.id));
	const grouping = $derived(display.group ?? groupOf(view));
	// a Scrum board's: its list is the backlog, grouped by sprint; its board the active sprint's, as in Jira
	const scrum = $derived(view.board?.type === 'scrum' ? view.board.id : null);
	const planning = $derived(!!(scrum && $sprintField && $sprints[scrum]));
	const boardSprints = $derived(scrum ? ($sprints[scrum] ?? []) : []);
	// which is active by the board's sprints: starting one changes no issue's `updated`, so the cached issues don't know
	const active = $derived(new Set(boardSprints.filter((s) => s.state === 'active').map((s) => s.id)));
	const onBoard = $derived(scrum ? shown.filter((i) => planning && i.sprint && active.has(i.sprint.id)) : shown);
	const sprintList = $derived(planning && mode === 'list' && grouping === 'sprint');
	const context = $derived(display.hierarchy && display.outside && mode !== 'insights' ? contextOf($issues, mode === 'board' ? onBoard : shown) : undefined);
	const collapsed = new SvelteSet<string>();
	const groups = $derived(mode !== 'board' ? group(shown, grouping, display.order ?? 'jira', boardSprints, display, collapsed, context) : []);
	// the rows in the order on screen: J/K step through them
	const ordered = $derived(mode !== 'board' ? groups.flatMap((g) => g.issues) : columns(onBoard, [], view.board?.columns, display, context).flatMap((c) => c.issues));
	const count = $derived(mode === 'board' ? ordered.length : shown.length);
	// Lists render in chunks. Keep their folded groups and let the order grow as more issues load.
	// Timeline and Inbox render their complete row order, including undated rows moved to the end.
	let list = $state<ReturnType<typeof IssueList>>();
	let foldedGroups = $state.raw<Set<string> | null>(null);
	let snapshotKeys = $state.raw<string[] | null>(null);
	const order = $derived.by(() => {
		// Reading a notification can remove it from an unread-only list. Step through
		// the visible order at open time, even while the Inbox is unmounted.
		if (view.id === INBOX.id) return (snapshotKeys ?? []).flatMap((k) => $issues[k] ?? []);
		if (!key) return ordered;
		const hidden = foldedGroups;
		if (hidden?.size) return groups.flatMap((g) => hidden.has(g.id) ? [] : g.issues);
		if (!snapshotKeys) return ordered;
		const byKey = new Map(ordered.map((i) => [i.key, i]));
		return snapshotKeys.flatMap((k) => byKey.get(k) ?? []);
	});
	const setMode = (m: Mode) => setDisplay(view.id, { mode: m });
	const unsupportedFilter = $derived(facets.some((f) => f.startsWith('m:') || (f.startsWith('v:') && !$reviewerField)));
	let inboxFilter = $state({ ...defaultInboxFilter });
	let inboxList = $state<ReturnType<typeof InboxList>>();
	let searchFields = $state<ReturnType<typeof SearchFields>>();
	const visualQuery = $derived.by(() => {
		if (search || filterView) return input;
		const quick = withFilter('', chosen, facets, $reviewerField);
		return rules && quick ? '(' + rules + ') AND ' + quick : rules || quick;
	});
	const onlyMe = $derived(!search && filterCount === 1 && chosen[0] === $me?.user.id);
	const badges = $derived(search || rules ? searchFields?.activeCount() || filterCount : filterCount);
	function applyRules(q: string) {
		if (filterView || search) return applyInput(q, $advancedSearch || (typed !== null && isJql(typed)));
		if (q === visualQuery) return;
		const { where } = splitQuery(q);
		// Rules are temporary. Folding existing choices into them must not change another
		// tab's filters or remove the Space's default assignee after a reload.
		if (where) overlays[view.id] = { rules: where, people: [], facets: [] };
		else clearFilter();
	}
	function selectPeople(ids: string[]) {
		if (overlay) overlay.people = ids;
		else choose(view.id, ids);
	}
	function selectFacets(ids: string[]) {
		if (overlay) overlay.facets = ids;
		else setFacets(view.id, ids);
	}
	function editRules() {
		const owner = filterPicker?.owner;
		filterPicker = null;
		if (unsupportedFilter) return report(new Error('Set the team or reviewer in JQL first.'));
		if (owner instanceof HTMLButtonElement) searchFields?.showRules(owner);
	}
	/** The same Jira query backs both the visual editor and Save as view. */
	function filterQuery() {
		if (pending) throw new Error('Press Enter to apply the query first.');
		if (unsupportedFilter) throw new Error('This filter needs a Jira field ID. Set the team or reviewer in JQL.');
		if (query.trim()) throw new Error('Clear Find in view first. Jira cannot save this local match.');
		if (!view.jql) throw new Error('Wait for the Jira query to load.');
		let jql = withFilter(results.jql, chosen, facets, $reviewerField);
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
	// Saving and starring both use the same Jira query. Keep the form open if Jira rejects the name.
	async function saveAs(name: string, pin = false) {
		if (saving || !name.trim()) return;
		saving = true;
		const scope = selectionScope;
		const layout = { ...display, mode };
		try {
			const v = await saveFilter(name.trim(), filterQuery(), pin);
			if (scope === selectionScope) {
				displayMenu = null;
				naming = null;
			}
			const visibility = viewScopes.get()[v.id];
			if (visibility && visibility !== 'Private') say('Jira saved this view with shared access. Check Share for details.');
			setDisplay(v.id, layout);
			if (scope === selectionScope && !key && !pending) go(v.id, null);
		} catch (e) {
			report(e);
		} finally {
			saving = false;
		}
	}
	// The open issue may no longer be in this list. Refresh it independently on return or reconnect.
	let lastRefresh = 0;
	function refresh() {
		if (!$me) return;
		lastRefresh = Date.now();
		if (inbox) return sync(INBOX, true).then(fillInbox);
		const ticket = key ?? peek;
		if (ticket) open(ticket);
		if (view.id === RELEASES.id) return findReleases($projects.map((p) => p.id.slice(2)), 0);
		if (rules && view.board) sync(view, true);
		return sync(results, true);
	}
	function refreshSettings() {
		void loadTriage();
		void loadPersonalSettings();
		void loadDisplay(view.id);
	}
	function syncNow() {
		void refreshFavorites();
		refreshSettings();
		return refresh();
	}
	function resume() {
		if (!document.hidden && Date.now() - lastRefresh > 1500) {
			refreshSettings();
			refresh();
		}
	}
	const firstLoad = $derived(!$lists[results.id]);
	// the sync stopped at its limit: the view has more in Jira than here
	// Jira has more than the view's list: the list loads them as its end is scrolled to; the board and Insights say so
	const capped = $derived(cut($lists, $extent, results.id));

	const media = matchMedia('(max-width: 767px)');
	let available = $state(0);
	let drawerWidth = $state(18);
	const drawerMax = $derived(Math.min(25, Math.max(13, (available - 14) / rem())));
	let narrow = $state(media.matches);
	media.addEventListener('change', (e) => (narrow = e.matches));
	// A phone's moves between pages, shown as iOS shows them: an issue slides in over the list from the right and back
	// out, anything else (another view, the next issue) fades. The browser's view transition, the motion in app.css by
	// <html data-nav>; none where Safari's own back swipe has shown the move already
	onNavigate((nav) => {
		const [from, to] = [nav.from?.params, nav.to?.params];
		if (nav.shallow || !narrow || !from || !to || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		if (nav.type === 'popstate' && nav.event.hasUAVisualTransition) return;
		const kind = menuPage || (!from.key && to.key) ? 'push' : to.view === 'menu' || (from.key && !to.key) ? 'pop' : from.key !== to.key || from.view !== to.view ? 'fade' : null;
		if (!kind) return;
		return new Promise<void>((resolve) => {
			document.documentElement.dataset.nav = kind;
			const moved = document.startViewTransition(async () => {
				resolve();
				await nav.complete.catch(() => {});
				// the issue's own code, loaded with the first one opened: the page to slide in is the issue, not a blank
				if (to.key) await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte').then(tick, () => {});
			});
			moved.finished.catch(() => {}).then(() => delete document.documentElement.dataset.nav);
		});
	});

	let drawer = $state(false);
	let railWidth = $state(0);
	const compact = $derived(railWidth > 0);
	const phoneRail = $derived(narrow && compact);
	const menuPage = $derived(phoneRail && !key && (page.params.view === 'menu' || page.state.menuDepth === 0));
	const inbox = $derived(view.id === INBOX.id && !key && !menuPage);
	let hideSidebar = $state(false);
	setContext('sheet-actions', sideActions);
	function closeMenus() {
		drawer = false;
		shareMenu = displayMenu = filterPicker = null;
		searchFields?.dismiss();
		inboxList?.dismiss();
	}
	function toggleMenu() {
		const show = !drawer;
		closeMenus();
		if (phoneRail) {
			if (menuPage) return;
			if (page.state.menuDepth) history.go(-page.state.menuDepth);
			else go('menu', null, true);
		} else if (narrow || key) drawer = show;
		else hideSidebar = !hideSidebar;
	}
	function openInbox() {
		closeMenus();
		peek = null;
		if (key && view.id === INBOX.id && page.state.fromList) back();
		else go(INBOX.id, null);
	}
	/** Where a touch on the open sidebar began. */
	let swipe: Touch | null = null;
	// the phone's sidebar on a spring: 0 shut, 1 open, a touch past 1 as it lands. It stays in the page while it slides shut
	const slid = new Spring(0, { stiffness: 0.12, damping: 0.6 });
	$effect(() => void slid.set(drawer && !compact ? 1 : 0, { instant: matchMedia('(prefers-reduced-motion: reduce)').matches }));

	// the list keeps at least 360 px beside a quick look
	let vw = $state(innerWidth);
	// the list keeps 22.5rem beside the panel
	const peekMax = $derived(Math.max(22.5, vw / rem() - $sideWidth - 0.5 - 22.5));

	let notice = $state<{ text: string; ok?: boolean } | null>(null);
	let noticeTimer: ReturnType<typeof setTimeout>;
	function say(text: string, ok = false) {
		notice = { text, ok };
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = null), ok ? 2000 : 6000);
	}
	const report = (e: unknown) => say((e as Error).message);
	// A keyboard shortcut or a manual unread mark can save without an open settings menu.
	const failedSetting = $derived($settingsStatus.failure);
	$effect(() => {
		if (failedSetting?.saving) say('Personal settings are only in this tab. ' + failedSetting.error + ' Retry in Personal settings.');
	});
	/** ⌘Z: the last change to an issue taken back, and said so. */
	const takeBack = () => undo().then((what) => say(what ? `Undone: ${what}` : 'Nothing to undo', !!what), report);
	// what the store has to say on its own: a queued change Jira refused once it was back
	$effect(() => {
		if (!$told) return;
		say($told);
		told.set('');
	});

	// The row under the moving pointer, the keyboard cursor and the set of bulk targets are independent.
	// In particular, scrolling with ↓ must not hand the cursor back to the row under a stationary mouse.
	let cursor = $state<string | null>(null);
	let hovered = $state<string | null>(null);
	let peek = $state<string | null>(null);
	const peeked = $derived(peek && !key ? $issues[peek] : undefined);
	const highlighted = $derived(hovered ?? peek ?? cursor);
	const target = $derived(current ?? peeked ?? (highlighted ? $issues[highlighted] : undefined));
	const rowFor = (k: string) => document.querySelector<HTMLElement>(`main [data-key="${CSS.escape(k)}"]`);
	const rendered = () => [...document.querySelectorAll<HTMLElement>('main [data-key]')].map((el) => el.dataset.key!);
	let lastPoint: { x: number; y: number } | undefined;
	function pointAt(e: PointerEvent) {
		if (e.pointerType !== 'mouse' || e.buttons) return;
		if (e.type === 'pointermove') {
			if (lastPoint && lastPoint.x === e.clientX && lastPoint.y === e.clientY) return;
			lastPoint = { x: e.clientX, y: e.clientY };
			delete document.documentElement.dataset.keys;
		} else if (!lastPoint || 'keys' in document.documentElement.dataset) return;
		if (key || palette || menu || rowProp || picker) return;
		hovered = e.target instanceof Element ? e.target.closest<HTMLElement>('main [data-key]')?.dataset.key ?? null : null;
	}
	function lead(k: string) {
		document.documentElement.dataset.keys = '';
		hovered = null;
		cursor = k;
	}
	function focusRow(k: string) {
		const el = rowFor(k);
		el?.focus({ preventScroll: true });
		el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	let marked = $state<string[]>([]);
	let markedFrom: string | null = null;
	function clearMarks() {
		marked = [];
		markedFrom = null;
	}
	function clearSelection() {
		clearMarks();
		cursor = hovered = null;
		// A restored button would still handle Enter natively after its highlight is gone.
		if (document.activeElement instanceof HTMLElement && document.activeElement.matches('main [data-key]')) {
			document.activeElement.blur();
		}
	}
	// Compare stable values. A background sync can replace the view object without changing its meaning.
	const viewId = $derived(view.id);
	const selectionScope = $derived(menuPage ? 'menu' : JSON.stringify([view.id, results.jql, mode, grouping]));
	$effect(() => {
		void viewId;
		void menuPage;
		inboxFilter = { ...defaultInboxFilter };
		collapsed.clear();
		editQuery = false;
		closeFind();
	});
	$effect(() => {
		void viewId;
		void applied;
		typed = naming = null;
	});
	$effect(() => {
		void selectionScope;
		clearMarks();
		cursor = hovered = peek = null;
		rowProp = moving = menu = completing = picker = null;
		foldedGroups = snapshotKeys = null;
	});
	function retain(keep: (k: string) => boolean) {
		// Multi-pickers can stay open across edits. Never let a second edit reach a row filtered out by the first.
		if (rowProp && !rowProp.keys.every(keep)) rowProp = null;
		if (moving && !moving.keys.every(keep)) moving = null;
		if (menu && !keep(menu.issue.key)) menu = null;
		if (!key && picker && !keep(picker.issue.key)) picker = null;
		const remaining = marked.filter(keep);
		if (remaining.length !== marked.length) marked = remaining;
		if (markedFrom && !keep(markedFrom)) markedFrom = null;
		if (cursor && !keep(cursor)) cursor = null;
		if (hovered && !keep(hovered)) hovered = null;
	}
	$effect(() => {
		const available = new Set(ordered.map((i) => i.key));
		untrack(() => retain((k) => available.has(k)));
	});
	function folded(items: Issue[]) {
		const hidden = new Set(items.map((i) => i.key));
		retain((k) => !hidden.has(k));
	}
	function mark(k: string, range = false) {
		if (!rowFor(k)) return;
		cursor = k;
		if (range && markedFrom) {
			// Shift follows the order on screen, excluding collapsed groups and following the timeline's date order.
			const keys = rendered();
			const [a, b] = [keys.indexOf(markedFrom), keys.indexOf(k)].sort((x, y) => x - y);
			if (a >= 0) {
				marked = [...new Set([...marked, ...keys.slice(a, b + 1)])];
				return;
			}
		}
		marked = marked.includes(k) ? marked.filter((x) => x !== k) : [...marked, k];
		markedFrom = marked.includes(k) ? k : marked.at(-1) ?? null;
	}
	let help = $state(false);

	let picker = $state<{ anchor: Box; owner: Element; issue: Issue } | null>(null);

	// a Scrum board's sprints: started, completed (its open issues to the backlog or a sprint to come), made
	const canMoveSprint = $derived(!!(scrum && $sprintField && boardSprints.length));
	let moving = $state<{ anchor: Box; owner: Element; keys: string[] } | null>(null);
	function pickSprint(el: Element, keys: string[], anchor: Box = el.getBoundingClientRect()) {
		if (canMoveSprint) moving = { anchor, owner: el, keys };
	}
	function moveSprint(keys: string[], to: Sprint | null) {
		each(keys, (k) => toSprint(k, to)).then((failed) => failed && report(new Error(failed)), report);
	}
	let sprinting = $state(false);
	let completing = $state<{ anchor: Box; owner: Element; sprint: Sprint; open: string[] } | null>(null);
	async function sprintDo(what: () => Promise<void>, done: string) {
		sprinting = true;
		try {
			await what();
			say(done, true);
			await refresh();
		} catch (e) {
			report(e);
			await refresh();
		} finally {
			sprinting = false;
		}
	}
	function complete(el: Element, g: Group) {
		// Folding a branch only affects navigation. The confirmation still counts every matching sprint issue.
		const open = shown.filter((i) => i.sprint?.id === g.sprint!.id && i.status.cat !== 'done').map((i) => i.key);
		if (open.length) completing = { anchor: el.getBoundingClientRect(), owner: el, sprint: g.sprint!, open };
		else finish(g.sprint!, [], null);
	}
	function finish(s: Sprint, open: string[], to: Sprint | null) {
		const move = open.length ? ` Move ${open.length} open ${open.length === 1 ? 'issue' : 'issues'} to ${to?.name ?? 'the backlog'}?` : '';
		if (confirm(`Complete ${s.name} for the whole team?${move}`)) sprintDo(() => completeSprint(scrum!, s, open, to), `${s.name} completed`);
	}
	function start(s: Sprint) {
		const duration = s.end && Date.parse(s.end) > Date.now() ? `until ${day(s.end)}` : 'for 14 days';
		if (confirm(`Start ${s.name} now ${duration} for the whole team?`)) sprintDo(() => startSprint(scrum!, s), `${s.name} started`);
	}
	/** Opens the transitions for `issue` under `el`; they arrive with the issue, so a row's first click fetches it. */
	function pickStatus(el: Element, issue: Issue) {
		if (picker?.owner === el) return void (picker = null);
		picker = { anchor: el.getBoundingClientRect(), owner: el, issue };
		if (!issue.transitions) open(issue.key);
	}
	/** S: the status picker of the target, under its status button or row. */
	function statusOf(issue: Issue) {
		const el = document.querySelector('[data-status-button]') ?? document.querySelector(`[data-key="${CSS.escape(issue.key)}"] [data-status]`) ?? rowFor(issue.key) ?? document.querySelector('main h1');
		if (el) pickStatus(el, issue);
	}
	const link = (k: string) => `${$me?.site}/browse/${k}`;
	function copyLink(k: string) {
		copy(link(k));
	}
	const copy = (text: string) => navigator.clipboard.writeText(text).then(() => say(`Copied ${text}`, true), report);

	// right click on a row or card: its actions at the pointer (Shift keeps the browser's own menu)
	let menu = $state<{ anchor: Box; owner: Element; issue: Issue } | null>(null);

	// a row's property clicked (or A/P/L on the highlighted row): its picker; a marked row's changes every marked one
	let rowProp = $state<{ what: Prop; keys: string[]; anchor: Box; owner: Element } | null>(null);
	const targetsOf = (k: string) => marked.includes(k) ? marked : [k];
	function showProp(el: Element, keys: string[], what: Prop, anchor: Box = el.getBoundingClientRect()) {
		if (rowProp?.owner === el) return void (rowProp = null);
		rowProp = { what, keys, anchor, owner: el };
	}
	function pickProp(el: Element, issue: Issue, what: Prop) {
		showProp(el, targetsOf(issue.key), what);
	}
	function pickRowStatus(el: Element, issue: Issue) {
		if (marked.includes(issue.key)) pickProp(el, issue, 'status');
		else pickStatus(el, issue);
	}
	function bulkProp(what: Prop) {
		const el = document.querySelector<HTMLElement>(`[data-bulk="${what}"]`);
		if (el && marked.length) showProp(el, marked, what);
	}
	/** The menu of the row or card at `target`, at a point; false where there is none. */
	function menuAt(target: EventTarget | null, x: number, y: number) {
		const el = (target as Element).closest<HTMLElement>('[data-key]');
		const issue = el && $issues[el.dataset.key!];
		if (!issue) return false;
		picker = filterPicker = shareMenu = displayMenu = null;
		hovered = null;
		cursor = issue.key;
		menu = { anchor: { left: x, top: y, right: x, bottom: y }, owner: el, issue };
		return true;
	}
	function contextmenu(e: MouseEvent) {
		if (!inbox && !e.shiftKey && menuAt(e.target, e.clientX, e.clientY)) e.preventDefault();
	}

	// A touch screen's right click: a finger held still on a row or card (iOS sends no contextmenu for it). The menu
	// marks rows too, and while some are marked a tap marks more instead of opening: there is no ⌘-click
	const touch = matchMedia('(pointer: coarse)').matches;
	let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout>; done?: boolean } | null = null;
	let backStart: Touch | null = null;
	let dismissTap = false;
	function touchstart(e: TouchEvent) {
		backStart = null;
		dismissTap = false;
		const el = e.target as Element;
		const field = inbox ? document.querySelector<HTMLInputElement>('#inbox input[type=search]') : localInput;
		if (field && document.activeElement === field && el.closest('[data-key]')) {
			dismissTap = true;
			field.blur();
			return;
		}
		// Leave Safari's edge gesture, text selection and horizontally scrollable content alone.
		const finger = e.touches[0];
		if (e.touches.length === 1 && (key || phoneRail || page.state.inApp) && (compact || matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone || finger.clientX > 24) && finger.clientX < innerWidth * .4 &&
			!el.closest('input,select,textarea:focus,[contenteditable=true]:focus-within,[role=separator],[draggable=true]')) {
			let scroll: Element | null = el;
			while (scroll && scroll !== e.currentTarget && !(scroll.scrollWidth > scroll.clientWidth && /auto|scroll/.test(getComputedStyle(scroll).overflowX))) scroll = scroll.parentElement;
			if (scroll === e.currentTarget) backStart = finger;
		}
		clearTimeout(hold?.timer);
		const { clientX: x, clientY: y, target } = e.touches[0];
		hold = inbox || e.touches.length > 1 ? null : { x, y, timer: setTimeout(() => hold && (hold.done = menuAt(target, x, y)) && navigator.vibrate?.(10), 450) };
	}
	function touchmove(e: TouchEvent) {
		// a scroll, not a hold
		if (hold && !hold.done && Math.hypot(e.touches[0].clientX - hold.x, e.touches[0].clientY - hold.y) > 10) clearTimeout(hold.timer);
	}
	function touchend(e: TouchEvent) {
		clearTimeout(hold?.timer);
		const start = backStart;
		backStart = null;
		if (e.type === 'touchend' && start && !hold?.done && e.changedTouches[0].clientX - start.clientX > 70 &&
			Math.abs(e.changedTouches[0].clientY - start.clientY) < 38) {
			if (e.cancelable) e.preventDefault();
			back();
		}
		if (dismissTap && e.cancelable) e.preventDefault();
		// the finger lifting after the menu came up is not a tap on the row
		if (hold?.done && e.cancelable) e.preventDefault();
		hold = null;
	}

	let filterPicker = $state<{ anchor: Box; owner: Element } | null>(null);
	let shareMenu = $state<{ anchor: Box; owner: Element } | null>(null);
	let displayMenu = $state<{ anchor: Box; owner: Element } | null>(null);
	const toggleFrom = (cur: { owner: Element } | null, e: MouseEvent) => (cur?.owner === e.currentTarget ? null : { anchor: (e.currentTarget as Element).getBoundingClientRect(), owner: e.currentTarget as Element });

	let palette = $state(false);
	function searchJira(q: string) {
		peek = typed = null;
		if (q) searchFor(q, {}, isJql(q));
		go('search', null).then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus({ preventScroll: true }));
	}
	/** The new-issue form: open, or open from a board column's + (the issue then goes to that column). */
	let creatingBoard = $state(false);
	let creating = $state<boolean | Column>(false);
	/** A property's editor on the issue in front (open or looked at): its value there is the button. */
	const editProp = (id: string) => document.querySelector<HTMLElement>(`[data-edit="${id}"]`)?.click();
	// the site's Start date or Reviewer field, named from the palette where Jira's name for it isn't the English one
	let fieldPick = $state<{ role: Role; fields: Array<{ id: string; name: string }>; current?: string } | null>(null);
	const pickField = (role: Role) => fieldsFor(role).then((r) => (fieldPick = { role, ...r }), report);
	const actions = $derived.by((): Action[] => {
		const t = inbox || menuPage ? undefined : target;
		const out: Action[] = [];
		if (!menuPage && !inbox && !key && !peek && marked.length) {
			for (const [what, hint] of [['status', 'S'], ['assignee', 'A'], ['priority', 'P'], ['labels', 'L']] as const)
				out.push({ id: what, label: `Change ${what} of ${marked.length} selected…`, hint, run: () => setTimeout(() => bulkProp(what)) });
		} else if (t) out.push({ id: 'status', label: `Change status of ${t.key}…`, hint: 'S', run: () => setTimeout(() => statusOf(t)) });
		if (t) {
			out.push(
				{ id: 'copy', label: `Copy link to ${t.key}`, hint: '⌘.', run: () => copyLink(t.key) },
				{ id: 'jira', label: `Open ${t.key} in Jira`, hint: 'O', run: () => window.open(link(t.key), '_blank') }
			);
			if (key || peek)
				out.push(
					{ id: 'assign', label: `Assign ${t.key}…`, hint: 'A', run: () => setTimeout(() => editProp('assignee')) },
					{ id: 'priority', label: `Change priority of ${t.key}…`, hint: 'P', run: () => setTimeout(() => editProp('priority')) },
					{ id: 'labels', label: `Change labels of ${t.key}…`, hint: 'L', run: () => setTimeout(() => editProp('labels')) }
				);
		}
		if (t && (key || peek)) {
			out.push(
				{ id: 'time', label: `Log time on ${t.key}…`, hint: 'T', run: () => setTimeout(() => editProp('time')) }
			);
			if (t.watching !== undefined)
				out.push({ id: 'watch', label: `${t.watching ? 'Stop watching' : 'Watch'} ${t.key}`, hint: 'W', run: () => watch(t.key, !t.watching).catch(report) });
		}
		out.push({ id: 'new', label: 'New issue…', hint: 'C', run: () => (creating = true) });
		out.push({ id: 'undo', label: 'Undo the last change', hint: '⌘Z', run: takeBack });
		out.push({ id: 'keys', label: 'Keyboard shortcuts', hint: '?', run: () => (help = true) });
		out.push(
			{ id: 'list', label: 'Show as list', hint: 'G L', run: () => setMode('list') },
			{ id: 'board', label: 'Show as board', hint: 'G B', run: () => setMode('board') },
			{ id: 'insights', label: 'Show insights', hint: 'G I', run: () => setMode('insights') },
			{ id: 'timeline', label: 'Show as timeline', hint: 'G T', run: () => setMode('timeline') },
			{ id: 'sync', label: 'Sync now', run: syncNow },
			{ id: 'start-field', label: 'Start date field…', run: () => pickField('start') },
			{ id: 'reviewer-field', label: 'Reviewer field…', run: () => pickField('reviewer') },
			{ id: 'diagnostics', label: 'Copy diagnostics', run: () => navigator.clipboard.writeText(diagnostics()).then(() => say('Diagnostics copied', true), report) },
			{ id: 'report', label: 'Report a problem…', run: () => window.open(`${ISSUES}/new?body=${encodeURIComponent(`What happened:\n\n\n${diagnostics()}`)}`, '_blank') }
		);
		return inbox || menuPage ? out.filter((a) => !['list', 'board', 'insights', 'timeline'].includes(a.id)) : out;
	});

	// cache first, Jira behind it: on load, on opening a view or an issue, on coming back to the tab, and every minute
	$effect(() => {
		if (!$ready) load();
		else if (!$me) goto('/login', { replace: true });
		// warm() also restores pinned views and folders on a direct Inbox load.
		else if (inbox) sync(INBOX, true).then(warm);
		else {
			if (rules && view.board) sync(view);
			sync(results).then(warm);
		}
	});
	// signed in or not, not who: a refreshed `me` (new avatar) mustn't refetch the open issue
	const signedIn = $derived(!!$me);
	// The sidebar isn't mounted while reading on a phone.
	$effect(() => {
		if (!signedIn) return;
		loadTriage();
		void loadPersonalSettings();
		return notifyInbox(openIssue);
	});
	const layoutId = $derived(signedIn && !menuPage ? view.id : null);
	$effect(() => {
		if (layoutId) void loadDisplay(layoutId);
	});
	// Prefetches and a tab hidden behind another window must not clear badges.
	let visible = $state(!document.hidden);
	$effect(() => {
		const i = current ?? peeked;
		if (visible && i?.description !== undefined && (!i.detailed || i.detailed === i.updated)) {
			// A direct link can render before the account's unread marks arrive.
			void $manualUnread[i.key];
			lookInboxIssue(i);
		}
	});
	$effect(() => {
		if (signedIn && key) open(key);
	});
	$effect(() => {
		if (signedIn && peek && !key) open(peek);
	});
	// the next and previous issues load while this one is read, so J/K open them at once; after a pause, not on every
	// step of a held J
	$effect(() => {
		const at = key ?? peek ?? cursor;
		if (!signedIn || !at) return;
		const t = setTimeout(() => {
			for (const k of [step(1), step(-1)]) if (k && k !== at && $issues[k]?.description === undefined) open(k);
		}, 400);
		return () => clearTimeout(t);
	});
	$effect(() => {
		const tick = setInterval(() => navigator.onLine && resume(), $offline ? 15_000 : 60_000);
		return () => clearInterval(tick);
	});

	// File objects survive in-app navigation but cannot be restored after leaving the tab.
	beforeNavigate(({ cancel, willUnload }) => {
		if (willUnload && Object.keys(requestFiles.get()).length) cancel();
	});

	function discardFiles(ticket: string) {
		if (!$me || !confirm('Discard all unsent files for ' + ticket + '?')) return;
		setRequestFiles($me, ticket, 'internal', []);
		setRequestFiles($me, ticket, 'public', []);
	}

	// Give an installed compact app a real bottom entry, even when it starts on
	// My issues. Never seed on Back or across an unrelated browser navigation.
	let seeded = false;
	$effect(() => {
		if (!phoneRail || !$me || !signedIn || seeded || key || page.state.inApp || menuPage) return;
		seeded = true;
		const url = page.url.href;
		void goto('/menu', { shallow: true, replace: true, persistState: true, state: { menuDepth: 0 } })
			.then(() => goto(url, { shallow: true, persistState: true, state: { menuDepth: 1, inApp: true } }));
	});

	// a view or an opened issue is a new history entry; stepping to the next or previous issue (J/K) replaces it, so Back
	// leaves the issue rather than walking every one passed
	function go(viewId: string, issue: string | null, replace = false) {
		if (!issue || $favoriteIds.has('i-' + issue)) visitDestination(issue ? 'i-' + issue : viewId);
		if (!menuPage && viewId === (page.params.view ?? 'mine') && issue === key) return Promise.resolve();
		const depth = page.state.menuDepth ?? (menuPage ? 0 : undefined);
		const state = viewId === 'menu' ? { menuDepth: 0 } : replace ? page.state : {
			fromList: !key && !!issue, inApp: true,
			menuDepth: depth === undefined ? undefined : depth + 1
		};
		return goto('/' + viewId + (issue ? '/' + issue : ''), {
			replace, reset: false, state, persistState: state.menuDepth !== undefined
		});
	}
	function openIssue(k: string) {
		hovered = peek = null;
		cursor = k;
		go(view.id, k);
	}
	function back() {
		if (menuPage) return;
		if (key) cursor = key;
		// opened from this list: Esc is Back, so the history doesn't grow list → issue → list
		if (page.state.fromList || page.state.inApp) history.back();
		else go(key ? view.id : phoneRail ? 'menu' : 'mine', null, true);
	}
	// Opening a ticket unmounts the list. Save both axes, including the board's independent column scrolls.
	const offsets = new Map<string, [number, number]>();
	const scrollers = () => document.querySelectorAll<HTMLElement>('main [data-issue-scroll]');
	onNavigate(({ from, to, complete, shallow }) => {
		if (shallow) return;
		drawer = false;
		rowProp = moving = menu = completing = picker = filterPicker = shareMenu = displayMenu = null;
		typed = naming = null;
		if (to?.params?.view === 'search' && !to.params.key && from?.params?.view !== 'search') {
			complete.then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus({ preventScroll: true }), () => {});
		}
		if (!from?.params || !to?.params || (from.params.view ?? 'mine') !== (to.params.view ?? 'mine')) return;
		if (!from.params.key && to.params.key) {
			foldedGroups = mode === 'list' && rowFor(to.params.key) ? list?.foldedGroups() ?? null : null;
			const rows = mode === 'timeline' || inbox ? rendered() : [];
			snapshotKeys = rows.includes(to.params.key) ? rows : null;
			offsets.clear();
			scrollers().forEach((el) => offsets.set(el.dataset.issueScroll!, [el.scrollLeft, el.scrollTop]));
		} else if (from.params.key && !to.params.key) {
			const k = from.params.key;
			lead(k);
			complete.then(() => {
				scrollers().forEach((el) => {
					const xy = offsets.get(el.dataset.issueScroll!);
					if (xy) el.scrollTo(...xy);
				});
				focusRow(k);
			}, () => {});
		}
	});
	const at = $derived(key ? order.findIndex((i) => i.key === key) : -1);
	const issueNav = $derived(at === -1 ? undefined : { index: at, total: order.length, prev: at > 0 ? () => go(view.id, order[at - 1].key, true) : undefined, next: at < order.length - 1 ? () => go(view.id, order[at + 1].key, true) : undefined });
	// The body already excludes iOS safe areas. Change the neighbour of the issue, never the editor itself.
	const touchIssue = $derived(touch && !!key && available < 75 * rem());
	let splitWidth = $state(18);
	const splitMax = $derived(Math.min(25, Math.max(12, available / rem() - 28)));
	const split = $derived(touchIssue && available >= 50 * rem() && at >= 0);
	let rail = $state<HTMLElement>();
	$effect(() => {
		const selected = key;
		const el = rail;
		if (!el || !selected) return;
		const frame = requestAnimationFrame(() => el.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }));
		return () => cancelAnimationFrame(frame);
	});
	const step = (by: number, from = key ?? peek ?? cursor) => {
		// the rows on screen when the list is (a folded group's are not), else the list's order
		const keys = key ? order.map((i) => i.key) : rendered();
		const i = from ? keys.indexOf(from) : -1;
		return i === -1 ? keys[by > 0 ? 0 : keys.length - 1] : keys[Math.min(keys.length - 1, Math.max(0, i + by))];
	};

	let gAt = 0;
	/**
	 * Linear's keys. ⌘K the palette, ⌘. copies the issue's link. In the list J/K (↓/↑) move the highlight, Enter opens,
	 * Space looks; on an open issue J/K go to the next and previous, Esc back. S status, A assignee, P priority, L labels
	 * (on the issue in front), T log time, W watch, O Jira, C a new issue, G L / G B / G I / G T list, board, insights or timeline, 1–4 too, / the search,
	 * X marks the row for a change to several, ? the keys.
	 */
	function keydown(e: KeyboardEvent) {
		if (e.defaultPrevented || e.isComposing || !(e.target instanceof HTMLElement)) return;
		const t = e.target;
		const typing = t.matches('input, textarea, select') || t.isContentEditable;
		if ((e.metaKey || e.ctrlKey) && e.key === 'k' && !palette) {
			e.preventDefault();
			closeMenus();
			picker = menu = null;
			palette = true;
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === '.' && target && !inbox && !menuPage && !typing) {
			e.preventDefault();
			copyLink(target.key);
			return;
		}
		// ⌘Z in a field is the field's own; elsewhere it takes the last change to an issue back
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && !document.querySelector('[role=dialog]:not(dialog), dialog[open]')) {
			e.preventDefault();
			takeBack();
			return;
		}
		if (e.key === 'Escape' && displayMenu) return void (displayMenu = null);
		if (e.metaKey || e.ctrlKey || e.altKey || typing || document.querySelector('[role=dialog]:not(dialog), dialog[open]')) return;
		const k = e.key.toLowerCase();
		if (inbox || menuPage) {
			if (k === 'escape' && inbox) back();
			else if (k === 'c') creating = true;
			else if (k === '/' && menuPage) { e.preventDefault(); palette = true; }
			return;
		}
		if (Date.now() - gAt < 1000 && (k === 'l' || k === 'b' || k === 'i' || k === 't')) {
			gAt = 0;
			setMode(k === 'l' ? 'list' : k === 'b' ? 'board' : k === 'i' ? 'insights' : 'timeline');
		} else if (k === 'g') gAt = Date.now();
		else if (e.key >= '1' && e.key <= '4') setMode((['list', 'board', 'insights', 'timeline'] as const)[+e.key - 1]);
		else if (e.key === '/') {
			e.preventDefault();
			if (!key && !search && view.id !== RELEASES.id) findInView();
			else document.querySelector<HTMLInputElement>('input[type=search]')?.focus();
		} else if (e.key === '?') help = true;
		else if (k === 'x' && !key && highlighted) {
			e.preventDefault();
			if (!e.repeat) mark(highlighted, e.shiftKey);
		} else if (!key && !peek && marked.length && (k === 's' || k === 'a' || k === 'p' || k === 'l')) {
			e.preventDefault();
			bulkProp(k === 's' ? 'status' : k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels');
		} else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && !key && highlighted) {
			const el = rowFor(highlighted);
			if (el) {
				e.preventDefault();
				const { left, bottom } = el.getBoundingClientRect();
				menuAt(el, left, bottom);
			}
		} else if (k === 't' && (key || peek)) {
			e.preventDefault();
			editProp('time');
		} else if (k === 'w' && (key || peek) && target?.watching !== undefined) watch(target.key, !target.watching).catch(report);
		else if (e.key === 'Escape') {
			if (marked.length && !key) clearSelection();
			else if (key) back();
			else if (peek) peek = null;
			else if (!phoneRail && highlighted) clearSelection();
			else if (phoneRail) back();
		} else if (k === 's' && target) {
			e.preventDefault();
			statusOf(target);
		} else if (k === 'o' && target) window.open(link(target.key), '_blank');
		else if (k === 'c') {
			e.preventDefault();
			creating = true;
		} else if ((k === 'a' || k === 'p' || k === 'l') && (key || peek)) {
			e.preventDefault();
			editProp(k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels');
		} else if ((k === 'a' || k === 'p' || k === 'l') && highlighted && $issues[highlighted]) {
			// the highlighted row: under its value, or the row where it doesn't show one
			e.preventDefault();
			const what: Prop = k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels';
			const row = rowFor(highlighted);
			const el = row?.querySelector(`[data-prop="${what}"]`) ?? row;
			if (el) pickProp(el, $issues[highlighted], what);
		} else if ((e.key === 'Enter' || e.key === ' ') && !key && highlighted) {
			// On other buttons Enter and Space still activate that control.
			if (t.closest('button, a') && !t.closest('[data-key]')) return;
			e.preventDefault();
			const k = highlighted;
			lead(k);
			if (e.key === 'Enter') openIssue(k);
			else peek = peek ? null : k;
		} else if (k === 'j' || k === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const next = step(k === 'j' || e.key === 'ArrowDown' ? 1 : -1, key ?? highlighted);
			if (!next) return;
			lead(next);
			if (key) go(view.id, next, true);
			else {
				if (peek) peek = next;
				focusRow(next);
			}
		}
	}

</script>

<svelte:window bind:innerWidth={vw} onkeydown={keydown} onpointermove={pointAt} onpointerover={pointAt} onfocus={resume} onpageshow={(e) => { if (e.persisted) resume(); }} ononline={() => flush().then(() => { refreshSettings(); refresh(); }, report)} />
<!-- iOS's app from the home screen comes back without a focus event -->
<svelte:document onvisibilitychange={() => { visible = !document.hidden; if (visible) resume(); }} />

{#snippet skeletonRows()}
	<div class="flex flex-1 flex-col px-1.5 pt-1.5" aria-label="Loading">
		<div class="flex animate-pulse flex-col">
			<div class="h-9 rounded-md bg-hover"></div>
			{#each { length: 8 }, n (n)}
				<div class="flex h-11 items-center gap-3 px-4">
					<span class="size-3.5 rounded-full bg-hover"></span>
					<span class="h-3 w-16 rounded bg-hover"></span>
					<span class="h-3 rounded bg-hover" style:width="{[48, 36, 56, 30][n % 4]}%"></span>
					<span class="ml-auto size-5 rounded-full bg-hover"></span>
				</div>
			{/each}
		</div>
	</div>
{/snippet}

<!-- a sprint's dates, and what its heading can do: the one to come starts, the active one completes; the backlog makes the next -->
{#snippet sprintActions(g: Group)}
	{@const act = 'h-chip pointer-coarse:min-h-11 shrink-0 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text disabled:opacity-50'}
	{#if g.sprint?.start && g.sprint.end}<span class="mr-1.5 shrink-0 text-small text-text-faint max-md:hidden">{day(g.sprint.start)} – {day(g.sprint.end)}</span>{/if}
	{#if g.sprint?.state === 'future'}
		<button class={act} disabled={sprinting} onclick={() => start(g.sprint!)}>Start sprint</button>
	{:else if g.sprint?.state === 'active'}
		<button class={act} disabled={sprinting} onclick={(e) => complete(e.currentTarget, g)}>Complete sprint</button>
	{:else if g.id === 'backlog'}
		<button class={act} disabled={sprinting} onclick={() => sprintDo(() => createSprint(scrum!, view.name), 'Sprint created')}>Create sprint</button>
	{/if}
{/snippet}

{#snippet branch(ticket: string)}
	{@const shut = collapsed.has(ticket)}
	<button class="sticky left-0 z-[1] -mr-8 grid w-8 shrink-0 place-items-center rounded-md text-text-muted hover:text-text"
		aria-expanded={!shut} aria-label="Children of {ticket}" title={shut ? 'Show child issues' : 'Hide child issues'}
		onclick={() => shut ? collapsed.delete(ticket) : collapsed.add(ticket)}>
		<ChevronRight class="size-icon-sm transition-transform {shut ? '' : 'rotate-90'}" />
	</button>
{/snippet}

{#snippet navigation()}
	<Sidebar {compact} onnewboard={$me?.kind === 'cloud' ? () => { drawer = false; creatingBoard = true; } : undefined} current={menuPage ? '' : key ? 'i-' + key : view.id} onpick={(id) => ((drawer = false), (peek = null), go(id, null))} onissue={(k) => ((drawer = false), openIssue(k))} onsearch={() => ((drawer = false), (palette = true))} onnew={() => ((drawer = false), (creating = true))} onsignout={() => signOut().catch(report)} />
{/snippet}

{#snippet sideActions(dismiss?: () => void)}
	{#if compact && $me}
		<nav data-side-actions onclickcapture={() => dismiss?.()} class="fixed right-0 bottom-[max(0.75rem,var(--page-bottom))] z-10 flex w-[var(--side-actions)] select-none flex-col items-center gap-3 text-text" aria-label="Tabs">
			{#if current && (issueNav || current.watching !== undefined)}
				<div class="glass flex flex-col rounded-full [&>button]:size-11 [&>button]:justify-center [&>button]:rounded-full" role="group" aria-label="Issue controls">
					<IssueControls issue={current} nav={issueNav} side onerror={report} />
				</div>
			{:else if inbox}
				<div class="glass flex flex-col rounded-full" role="group" aria-label="Inbox controls">
					<button class="grid size-11 place-items-center rounded-full" aria-label="Find in Inbox" onclick={() => { closeMenus(); inboxList?.find(); }}>
						<TextSearch class="size-icon" />
					</button>
					<button data-side-trigger class="grid size-11 place-items-center rounded-full" aria-label="Inbox display" aria-expanded={!!inboxList?.showing()} aria-haspopup="dialog"
						onclick={(e) => {
							const show = !inboxList?.showing();
							closeMenus();
							if (show) inboxList?.showDisplay(e.currentTarget);
						}}><SlidersHorizontal class="size-icon" /></button>
				</div>
			{:else if !key && !menuPage && view.id !== RELEASES.id}
				<div class="glass flex flex-col rounded-full" role="group" aria-label="View controls">
					{#if !search}
						<button class="grid size-11 place-items-center rounded-full {localOpen ? 'text-accent' : ''}" aria-label="Find in view" aria-pressed={localOpen}
							onclick={() => { closeMenus(); findInView(); }}><TextSearch class="size-icon" /></button>
					{/if}
					<button data-side-trigger class="relative grid size-11 place-items-center rounded-full {badges ? 'text-accent' : ''}" aria-label="Filter"
						onclick={(e) => {
							const show = !filterPicker && !searchFields?.showing();
							closeMenus();
							if (!show) return;
							if (search) searchFields?.showFilters(e.currentTarget);
							else filterPicker = toggleFrom(null, e);
						}}>
						<ListFilter class="size-icon" />
						{#if onlyMe}<span class="absolute top-0 right-0"><Avatar user={$me.user} /></span>
						{:else if badges}<span class="absolute top-0 right-0 grid size-4 place-items-center rounded-full bg-accent text-[0.6875rem] text-on-accent">{badges}</span>{/if}
					</button>
					<button data-side-trigger class="grid size-11 place-items-center rounded-full" aria-label="Display"
						onclick={(e) => {
							const show = !displayMenu;
							closeMenus();
							if (show) displayMenu = toggleFrom(null, e);
						}}><SlidersHorizontal class="size-icon" /></button>
				</div>
			{/if}
			<div class="glass flex flex-col rounded-full">
				<button class="grid size-11 place-items-center rounded-full" aria-label="Menu" aria-expanded={menuPage || drawer || (!narrow && !key && !hideSidebar)} class:text-accent={menuPage} onclick={toggleMenu}><Menu class="size-icon" /></button>
				<button class="relative grid size-11 place-items-center rounded-full" aria-label="Inbox" aria-current={inbox ? 'page' : undefined} class:text-accent={inbox} onclick={openInbox}>
					<Inbox class="size-icon" />
					{#if $unreadInbox.length}<span class="absolute top-2 right-1.5 size-2 rounded-full bg-accent"></span>{/if}
				</button>
				<button class="grid size-11 place-items-center rounded-full {search && !key && !menuPage ? 'text-accent' : ''}" aria-label="Quick find" title="Quick find (⌘K)"
					onclick={() => { closeMenus(); palette = true; }}><Command class="size-icon" /></button>
			</div>
			<button class="grid size-11 place-items-center rounded-full bg-accent text-on-accent shadow" aria-label="New issue" onclick={() => { closeMenus(); creating = true; }}><SquarePen class="size-icon" /></button>
		</nav>
	{/if}
{/snippet}

{#if $ready && $me}
	<div class="pointer-events-none fixed h-0" style:width="var(--side-actions, 0px)" aria-hidden="true" bind:clientWidth={railWidth}></div>
	{@render sideActions()}
	<div bind:clientWidth={available} data-menu-root={menuPage || undefined} class="flex h-full safe-top {narrow && !menuPage ? 'bg-surface' : 'bg-sidebar'}">
		{#if menuPage}
			{@render navigation()}
		{:else if compact && key && drawer}
			<div class="relative min-h-0 shrink-0" style:width={Math.min($sideWidth, splitMax) + 'rem'}>
				{@render navigation()}
			</div>
		{:else if split}
			<nav bind:this={rail} class="relative flex shrink-0 flex-col pt-2" style:width={Math.min(splitWidth, splitMax) + 'rem'} aria-label="Issues in this view">
				<Resizer bind:width={splitWidth} min={12} max={splitMax} initial={18} edge="right" label="Resize issue list" />
				<button class="flex min-h-11 items-center gap-2 px-4 font-medium hover:bg-hover" onclick={back}>
					{#if view.id === INBOX.id}
						<ChevronRight class="size-icon-sm rotate-180" /> Back to Inbox
					{:else}
						<span class="truncate">{view.name}</span><span class="text-text-muted tabular-nums">{order.length}</span>
					{/if}
				</button>
				<IssueList groups={mode === 'board' || snapshotKeys || foldedGroups ? [{ id: view.id, label: view.name, issues: order }] : groups} show={show.includes('status') ? ['key', 'status'] : ['key']} unread={(i) => unread($seen, i)} selected={key} onselect={(k) => go(view.id, k, true)} onstatus={pickStatus} more={capped && !snapshotKeys} onend={() => more(results)} />
			</nav>
		{:else if (!touchIssue && !narrow && !(compact && hideSidebar)) || (!compact && narrow && (drawer || slid.current > 0.001))}
			<!-- narrow screens: the sidebar slides over the page; a strip of its colour to the left covers the overshoot.
			     A swipe to the left shuts it, as a tap beside it does -->
			{#if narrow}<button class="absolute inset-0 z-20 w-full bg-black/40" style:opacity={Math.min(1, slid.current)} aria-label="Close menu" onclick={() => (drawer = false)}></button>{/if}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="shrink-0 {narrow ? 'absolute inset-y-0 left-0 z-30 bg-sidebar shadow-[-3rem_0_0_var(--sidebar),0_1.5rem_3rem_-0.75rem_rgb(0_0_0/0.25)] safe-top' : 'relative'}" style:width={(narrow ? Math.min(drawerWidth, drawerMax) : $sideWidth) + "rem"} style:translate={narrow ? `${(slid.current - 1) * 100}% 0` : undefined} ontouchstart={(e) => (swipe = (e.target as Element).closest('[role="separator"]') ? null : e.touches[0])} ontouchend={(e) => narrow && swipe && swipe.clientX - e.changedTouches[0].clientX > 60 && Math.abs(swipe.clientY - e.changedTouches[0].clientY) < 40 && (drawer = false)}>
				{@render navigation()}
				{#if narrow}
					<Resizer bind:width={drawerWidth} min={13} max={drawerMax} initial={18} edge="right" label="Resize sidebar" />
				{:else}<Resizer bind:width={$sideWidth} min={11.25} max={25} initial={SIDEBAR} edge="right" label="Resize sidebar" />{/if}
			</div>
		{/if}

		{#if !menuPage}
		<!-- the page sits inset on the sidebar's background, as in Linear -->
		<div class="flex min-w-0 flex-1 overflow-hidden bg-surface {narrow ? '' : 'my-2 mr-2 rounded-lg border'}">
			<main class="flex min-w-0 flex-1 flex-col" class:can-back={key || phoneRail || page.state.inApp} style:--bulk={marked.length ? '4.5rem' : undefined} onfocusin={(e) => {
				if (inbox) return;
				const row = (e.target as Element).closest<HTMLElement>('[data-key]');
				if (row?.matches(':focus-visible')) lead(row.dataset.key!);
			}} onclickcapture={(e) => {
				const el = e.target as Element;
				if (!key && !peek && !inbox && !dismissTap && el.closest('[data-issue-scroll]') &&
					!el.closest('[data-key], [data-context-key], button, a, input, select, textarea, [role=button], [contenteditable=true]')) {
					clearSelection();
				}
				if (dismissTap && el.closest('[data-key]')) { e.preventDefault(); e.stopPropagation(); }
				dismissTap = false;
			}} oncontextmenu={contextmenu} ontouchstart={touchstart} ontouchmove={touchmove} ontouchend={touchend} ontouchcancel={touchend}>
				{#if key}
					<!-- an issue takes the whole panel -->
					{#if current}
						{#key current.key}
							<!-- Tiptap is loaded with the first issue opened, not with the list -->
							{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
								<IssueDetail
									issue={current}
									full
									nav={issueNav}
									side={compact}
									onclose={back}
									onopen={openIssue}
									onstatus={pickStatus}
									onerror={report}
								/>
							{/await}
						{/key}
					{:else}
						<div class="flex h-11 shrink-0 items-center px-4 text-text-muted tabular-nums">{key}</div>
						<div class="mx-auto flex w-full max-w-[46rem] animate-pulse flex-col gap-3 p-10" aria-label="Loading {key}">
							<div class="h-6 w-2/3 rounded bg-hover"></div>
							{#each [92, 80, 86, 54] as w (w)}<div class="h-3 rounded bg-hover" style:width="{w}%"></div>{/each}
						</div>
					{/if}
				{:else if inbox}
					<div id="inbox" class="flex min-h-0 flex-1 flex-col pb-[calc(var(--page-bottom)+var(--tab-bar))]">
						<InboxList bind:this={inboxList} {compact} bind:filter={inboxFilter} onselect={openIssue} onmenu={narrow && !compact ? () => (drawer = true) : undefined} />
					</div>
				{:else}
					{#if Object.keys($requestFiles).length}
						<div class="flex shrink-0 gap-1 overflow-x-auto px-3 py-1 text-small text-text-muted" aria-label="Unsent files" role="group">
							{#each Object.keys($requestFiles) as ticket (ticket)}
								<div class="flex shrink-0 items-center rounded-md border">
									<button class="min-h-control px-2 hover:bg-hover pointer-coarse:min-h-11" onclick={() => openIssue(ticket)}>Unsent files · {ticket}</button>
									<button class="grid size-7 place-items-center hover:bg-hover pointer-coarse:size-11" aria-label={'Discard unsent files for ' + ticket} onclick={() => discardFiles(ticket)}><X class="size-icon-sm" /></button>
								</div>
							{/each}
						</div>
					{/if}
					<!-- A single row on touch screens. Local find borrows the title's space while in use. -->
					<header class="flex h-11 shrink-0 items-center gap-1 px-3 max-md:mb-1.5 max-md:gap-0 max-md:px-2">
						{#if narrow && !compact}
							<button class="grid size-control shrink-0 place-items-center glass rounded-full" aria-label="Menu" onclick={() => (drawer = true)}><Menu class="size-icon" /></button>
						{/if}
						{#if search}
							<form class="mx-1.5 flex h-control min-w-0 flex-1 items-center pointer-coarse:h-11 gap-1.5 rounded-md border bg-card px-2 ring-within max-md:rounded-full" onsubmit={(e) => (e.preventDefault(), e.currentTarget.querySelector('input')?.blur(), applyInput(input, $advancedSearch || (typed !== null && isJql(typed))))}>
								<Search class="size-icon-sm shrink-0 text-text-faint max-md:hidden" />
								<!-- svelte-ignore a11y_autofocus -->
								<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint max-md:px-1 max-md:text-base" type="search" name="q" aria-label="Search Jira" placeholder={$advancedSearch ? 'Enter JQL' : 'Search Jira'} value={visibleQuery} oninput={(e) => (typed = e.currentTarget.value)} autofocus={!cursor} />
								<button type="button" class="min-h-control shrink-0 rounded px-1 text-small text-text-muted aria-pressed:bg-accent-tint aria-pressed:text-accent" aria-pressed={$advancedSearch} aria-label={$advancedSearch ? 'Hide JQL' : 'Show JQL'} onclick={toggleJql}>JQL</button>
							</form>
						{:else if (!narrow && !compact) || !localOpen}
							<div class="flex min-w-0 items-center gap-1 max-md:ml-2 max-md:flex-1">
								<!-- a release: the way back up to the page that lists them -->
								{#if view.release}<button class="shrink-0 rounded-md px-1 text-control text-text-faint hover:bg-hover hover:text-text" onclick={() => go(RELEASES.id, null)}>Releases</button><span class="shrink-0 text-text-faint" aria-hidden="true">›</span>{/if}
								<h1 title={view.id === 'recent' ? 'Issues assigned to you, reported by you or watched by you, updated in the last 14 days' : view.name} class="min-w-0 truncate text-title font-medium text-text max-md:text-[1.0625rem] max-md:font-semibold">{view.name}</h1>
								<!-- a release: whose it is, its dates, how much of it is done -->
								{#if view.release}<span class="min-w-0 shrink truncate text-small {overdue(view) ? 'text-danger' : 'text-text-faint'}" data-release>{releaseLine(view, all)}</span>{/if}
							</div>
						{/if}
						{#if (!search && base !== UNAVAILABLE_FILTER && (!systemView || starred) && (filterView || $canPin) && view.id !== RELEASES.id && !(narrow && localOpen)) || (search && view.jql && !pending)}
							<button bind:this={star} class="grid size-control shrink-0 place-items-center rounded-full hover:bg-hover {starred ? 'text-warning' : 'text-text-faint hover:text-text'}"
								aria-label={search ? 'Save search to Favorites' : starAction}
								title={search ? 'Save search to Favorites' : starAction}
								aria-pressed={search ? undefined : starred} disabled={saving} onclick={favorite}>
								<Star class="size-icon-sm {starred ? 'fill-current' : ''}" />
							</button>
							{#if naming !== null && star}
								<Popover anchor={star.getBoundingClientRect()} owner={star} label="Save search to Favorites" class="w-72" onclose={() => (naming = null)}>
									<form class="flex flex-col gap-2 p-2" onsubmit={(e) => (e.preventDefault(), saveAs(naming ?? '', true))}>
										<label class="flex flex-col gap-1 text-small text-text-muted">
											View name
											<!-- svelte-ignore a11y_autofocus -->
											<input class="h-control min-w-0 rounded-md border bg-card px-2 text-ui text-text max-md:text-base" placeholder="Name this search" bind:value={naming} autofocus />
										</label>
										<button class="h-control rounded-md bg-accent px-3 text-control font-medium text-on-accent disabled:opacity-50" disabled={saving || !naming.trim()}>Save to Favorites</button>
									</form>
								</Popover>
							{/if}
						{/if}
						{#if !narrow || view.id === RELEASES.id}
							<!-- Search: what it found, said so; nothing before it was asked -->
							{#if capped}
								<!-- Jira has more than is synced: "+", said on hover; a click brings 1000 more (the list does it on its own as it scrolls) -->
								<button
									class="shrink-0 rounded-md px-1 text-small text-text-faint tabular-nums hover:bg-hover hover:text-text disabled:opacity-60"
									data-tip="Only the first {$lists[results.id]?.keys.length} issues of this view are synced. Click to load 1000 more{mode === 'list' ? ', or scroll to the end' : ''}"
									disabled={busy}
									onclick={() => more(results).catch(report)}>{count}+{view.id === 'search' ? ' found' : ''}</button
								>
							{:else if view.id === RELEASES.id}<span class="shrink-0 text-small text-text-faint tabular-nums">{$releases.length}</span>
							{:else if view.id !== 'search' || view.jql}<span class="shrink-0 text-small text-text-faint tabular-nums">{count}{view.id === 'search' ? ' found' : ''}</span>{/if}
							<button
								class="grid size-6 shrink-0 max-md:size-control place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text"
								aria-label="Sync"
								title={$lists[results.id] ? `Synced ${new Date($lists[results.id].at).toLocaleTimeString()}` : 'Sync'}
								onclick={syncNow}
							>
								<!-- Jira's state is the dot by the workspace, top left -->
								<RefreshCw class="size-3 max-md:size-icon-sm {busy ? 'animate-spin' : ''}" />
							</button>
						{/if}
						{#if $queue.length}
							<!-- changes made with no Jira to tell: sent when it answers -->
							<button class="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-small text-warning hover:bg-hover" title={`Not sent yet, will be when Jira answers:\n${$queue.map((w) => `${w.label} (${w.key})`).join('\n')}`} onclick={() => flush()}>
								{$queue.length}<span class="max-md:sr-only"> unsent</span>
							</button>
						{/if}
						{#if view.id !== RELEASES.id}
							{#if !search && ((!narrow && !compact) || localOpen)}
								<label class="ml-auto flex h-control w-7 items-center pointer-coarse:h-11 gap-1.5 rounded-md px-2 text-text-faint transition-[width] ring-within hover:bg-hover focus-within:w-44 focus-within:border focus-within:bg-card has-[input:not(:placeholder-shown)]:w-44 has-[input:not(:placeholder-shown)]:border max-md:mx-1.5 max-md:min-w-0 max-md:flex-1 max-md:rounded-full max-md:border" title="Find in view (/)">
									<TextSearch class="size-icon-sm shrink-0 max-md:hidden" />
									<input bind:this={localInput} class="h-full w-0 min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint max-md:text-base" type="search" aria-label="Find in view" placeholder="Key, title or assignee…" bind:value={query}
										onblur={() => { if (!query) localOpen = false; }} onkeydown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeFind(); e.currentTarget.blur(); } }} />
								</label>
							{/if}
							<div class="flex shrink-0 items-center gap-1 [&:not(:has(button))]:hidden max-md:glass max-md:gap-0 max-md:rounded-full max-md:*:rounded-full">
								{#if narrow && !compact && !search && !localOpen}
									<button class="grid size-control place-items-center" aria-label="Find in view" onclick={findInView}><TextSearch class="size-icon" /></button>
								{/if}
								{#if filterView && !(narrow && localOpen)}
									{#if $me.kind === 'cloud'}
										{@const scope = $viewScopes[base.id]}
										<button class="flex min-h-control min-w-control shrink-0 items-center justify-center gap-1 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text" aria-label="Share view"
											title={scope ? 'Share view · ' + scope : 'Share view'} onclick={(e) => shareMenu = toggleFrom(shareMenu, e)}>
											<Share2 class="size-icon-sm" />
											{#if scope && !narrow && !compact}<span>{scope}</span>{/if}
										</button>
									{/if}
									<button class="min-h-control rounded-md px-2 text-small text-text-muted aria-pressed:text-accent" aria-label="Edit view query" aria-pressed={editQuery} onclick={() => {
										if (editQuery) { editQuery = false; typed = null; }
										else editJql();
									}}>JQL</button>
								{/if}
								{#if !compact && (!search || narrow || touch)}
									<button class="relative flex h-control min-w-control shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-control {badges ? 'bg-accent-tint text-accent' : 'text-text-faint hover:bg-hover hover:text-text max-md:text-text'}"
										aria-label="Filter" title={badges ? badges + ' active filters' : 'Filter'}
										onclick={(e) => search ? searchFields?.showFilters(e.currentTarget) : (filterPicker = toggleFrom(filterPicker, e))}>
										<ListFilter class="size-icon" />
										{#if onlyMe && $me}<Avatar user={$me.user} />{:else if badges}<span class="max-md:absolute max-md:top-0 max-md:right-0 max-md:grid max-md:size-4 max-md:place-items-center max-md:rounded-full max-md:bg-accent max-md:text-[0.6875rem] max-md:font-medium max-md:text-on-accent">{badges}</span>{/if}
									</button>
								{/if}
								{#if !compact}<button class="grid size-control shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text max-md:text-text" aria-label="Display" title="Display" onclick={(e) => (displayMenu = toggleFrom(displayMenu, e))}>
									<SlidersHorizontal class="size-icon" />
								</button>{/if}
							</div>
						{/if}
					</header>
					{#if filterView && (editQuery || $drafts[base.id] !== undefined)}
						<!-- A view stays a draft until Save explicitly updates the Jira filter. -->
						{@const draft = $drafts[base.id]}
						<div class="flex items-center gap-1 px-3 pb-2">
							{#if editQuery}<form class="flex h-control min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-card px-2 ring-within" onsubmit={(e) => (e.preventDefault(), e.currentTarget.querySelector('input')?.blur(), applyInput(input, $advancedSearch || (typed !== null && isJql(typed))))}>
								<Search class="size-icon-sm shrink-0 text-text-faint" />
								<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint" type="search" name="q" aria-label="View query" placeholder="Enter JQL" value={input} oninput={(e) => (typed = e.currentTarget.value)} />
							</form>{:else}<span class="min-w-0 flex-1 truncate text-small text-text-muted">Unsaved view changes</span>{/if}
							{#if draft !== undefined}
								<button class="h-control shrink-0 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text" onclick={() => applyInput(oneLine(base.jql))}>Revert</button>
								<button class="h-control shrink-0 rounded-md bg-accent px-2 text-control text-on-accent hover:opacity-90" disabled={pending} title={pending ? "Press Enter to apply the query before saving" : undefined} onclick={() => saveDraft(base).catch(report)}>Save</button>
							{/if}
						</div>
					{/if}
					{#key base.id}
						<SearchFields bind:this={searchFields} q={visualQuery} compact={touch || !(search || (filterView && editQuery))}
							onchange={applyRules} oneditjql={search || filterView ? editJql : undefined} />
					{/key}
					{#if filterCount && !search && !narrow && !touch}
						<div class="flex shrink-0 items-center gap-1.5 overflow-x-auto px-3 pb-2">
							{#each [...chosen.map((id) => `p:${id}`), ...facets] as id (id)}
								{@const person = id.startsWith('p:')}
								{@const name = person ? personLabel(id.slice(2)) : facetLabel(id)}
								<button class="flex h-chip max-w-56 shrink-0 items-center gap-1 rounded-md bg-accent-tint px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
									aria-label="Remove {name} filter"
									onclick={() => person ? selectPeople(chosen.filter((p) => p !== id.slice(2))) : selectFacets(facets.filter((f) => f !== id))}>
									<span class="truncate">{name}</span><X class="size-icon-sm shrink-0 text-text-muted" />
								</button>
							{/each}
						</div>
					{/if}
					{#if view.id === RELEASES.id}
						<ReleaseList onpick={(id) => go(id, null)} />
					{:else if base === UNAVAILABLE_FILTER}
						<p class="p-6 text-text-faint">This view is unavailable. Check your access in Jira or open another view.</p>
					{:else if !view.jql && !view.board}
						<p class="p-6 text-text-faint">Search by text or issue key, add filters or enter JQL. Save a search as a view.</p>
					{:else if firstLoad && !shown.length}
						{#if busy || !$error}{@render skeletonRows()}{:else}<p class="p-6 text-text-faint">{$error}</p>{/if}
					{:else if scrum && mode === 'board' && (!planning || !active.size)}
						<div class="flex flex-col items-start gap-2 p-6 text-text-faint">
							<p>{!planning ? busy ? 'Loading sprint data…' : 'Sprint data unavailable. Open the list to see all issues.' : 'No active sprint.'}</p>
							<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={() => setMode('list')}>Show list</button>
						</div>
					{:else if !shown.length && !(sprintList && !all.length && !query)}
						<div class="flex flex-col items-start gap-2 p-6 text-text-faint">
							<p>{query ? 'No matches' : all.length ? `None of the ${all.length} issues match the filter` : 'No issues'}</p>
							{#if filterCount && all.length}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={clearFilter}>Clear filter</button>
							{:else if !query && !all.length && view.id !== 'search'}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={() => (creating = true)}>New issue</button>{/if}
						</div>
					{:else if mode === 'insights'}
						<IssueInsights issues={counted} name={view.name} {show} {capped} onopen={openIssue} onsearch={searchInsight} />
					{:else if mode === 'board'}
						<!-- a view of its own: the board renders its first cards anew, not the last view's count -->
						{#key view.id}<IssueBoard {context} issues={onBoard} {display} {show} unread={(i) => unread($seen, i)} config={view.board?.columns} selected={highlighted} onselect={openIssue} oncreate={(c) => (creating = c)} onerror={report} {marked} onmark={mark} onprop={pickProp} onrank={ranked(view.jql) ? (k, to) => rank(results, k, to, view.id).catch(report) : undefined} />{/key}
					{:else if mode === 'timeline'}
						{#key view.id}<IssueTimeline {groups} {show} {marked} onmark={mark} unread={(i) => unread($seen, i)} selected={highlighted} onselect={openIssue} onstatus={pickRowStatus} onfold={folded} {branch} onprop={pickProp} />{/key}
					{:else}
						{#key view.id}<IssueList bind:this={list} {groups} {show} unread={(i) => unread($seen, i)} selected={highlighted} onselect={openIssue} onstatus={pickRowStatus} onfold={folded} {branch} onmove={grouping === 'none' || (grouping === 'sprint' && !planning) ? undefined : (k, g) => moveToGroup(k, grouping, g).catch(report)} actions={sprintList ? sprintActions : undefined} {marked} onmark={mark} onprop={pickProp} more={capped} onend={() => more(results)} />{/key}
					{/if}
				{/if}
			</main>
			{#if narrow && !compact && !key && !peeked && !drawer}<TabBar current={view.id} onpick={(id) => go(id, null)} onnew={() => (creating = true)} />{/if}

			{#if peeked}
				<!-- Space: a quick look beside the list -->
				<div class="flex {narrow ? 'absolute inset-0 z-10 w-full bg-surface safe-top pl-[var(--safe-area-left)] pr-[var(--action-inset-right)]' : 'relative shrink-0 border-l'}" style:width={narrow ? undefined : `${Math.min($peekWidth, peekMax)}rem`}>
					{#if !narrow}<Resizer bind:width={$peekWidth} min={22.5} max={peekMax} initial={PEEK} edge="left" label="Resize issue panel" />{/if}
					{#key peeked.key}
						{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
							<IssueDetail issue={peeked} onclose={() => (peek = null)} onopen={openIssue} onstatus={pickStatus} onerror={report} />
						{/await}
					{/key}
				</div>
			{/if}
		</div>
		{/if}
	</div>

	{#if moving && canMoveSprint}
		{@const m = moving}
		{@const currentSprint = $issues[m.keys[0]]?.sprint?.id}
		<Picker
			anchor={m.anchor}
			owner={m.owner}
			current={m.keys.every((k) => $issues[k]?.sprint?.id === currentSprint) ? String(currentSprint ?? 'backlog') : undefined}
			options={[{ id: 'backlog', label: 'Backlog', value: null as Sprint | null }, ...boardSprints.map((s) => ({ id: String(s.id), label: s.name, value: s as Sprint | null }))]}
			placeholder="Move {m.keys.length === 1 ? m.keys[0] : `${m.keys.length} issues`} to…"
			onpick={(to: Sprint | null) => moveSprint(m.keys, to)}
			onclose={() => (moving = null)}
		/>
	{/if}

	{#if completing}
		{@const c = completing}
		<Picker
			anchor={c.anchor}
			owner={c.owner}
			options={[{ id: 'backlog', label: 'Backlog', value: null as Sprint | null }, ...boardSprints.filter((s) => s.state === 'future').map((s) => ({ id: String(s.id), label: s.name, value: s as Sprint | null }))]}
			placeholder="Move {c.open.length} open {c.open.length === 1 ? 'issue' : 'issues'} to…"
			onpick={(to: Sprint | null) => finish(c.sprint, c.open, to)}
			onclose={() => (completing = null)}
		/>
	{/if}

	{#if picker}
		{@const issue = $issues[picker.issue.key] ?? picker.issue}
		<Picker
			anchor={picker.anchor}
			owner={picker.owner}
			options={(issue.transitions ?? []).map((t) => ({ id: t.id, label: t.name === t.to.name ? t.name : `${t.name} → ${t.to.name}`, value: t }))}
			placeholder={issue.transitions ? 'Move to…' : 'Loading transitions…'}
			onpick={(t: Transition) => transition(issue.key, t).catch(report)}
			onclose={() => (picker = null)}
		>
			{#snippet icon(t: Transition)}<StatusIcon cat={t.to.cat} name={t.to.name} />{/snippet}
		</Picker>
	{/if}

	{#if fieldPick}
		{@const role = fieldPick.role}
		{@const x = innerWidth / 2 - 8 * rem()}
		<!-- under where the palette was; the cached issues go with the choice, so the page starts over -->
		<Picker
			anchor={{ left: x, right: x, top: 6 * rem(), bottom: 6 * rem() }}
			options={[{ id: '', label: 'By Jira’s name for it', value: null }, ...fieldPick.fields.map((f) => ({ id: f.id, label: f.name, value: f.id as string | null }))]}
			current={fieldPick.current ?? ''}
			placeholder="{role === 'start' ? 'Start date' : 'Reviewer'} field…"
			onpick={(id: string | null) => chooseField(role, id).then(() => location.reload(), report)}
			onclose={() => (fieldPick = null)}
		/>
	{/if}

	{#if rowProp}
		<PropPicker what={rowProp.what} keys={rowProp.keys} anchor={rowProp.anchor} owner={rowProp.owner} onclose={() => (rowProp = null)} onerror={report} />
	{/if}

	{#if menu}
		{@const m = menu}
		{@const keys = targetsOf(m.issue.key)}
		<IssueMenu
			anchor={m.anchor}
			owner={m.owner}
			issue={m.issue}
			onopen={openIssue}
			onlook={narrow ? undefined : (k) => (peek = k)}
			onmark={key ? undefined : mark}
			marked={marked.includes(m.issue.key)}
			keys={keys}
			onsprint={canMoveSprint ? () => pickSprint(m.owner, keys, m.anchor) : undefined}
			onstatus={() => keys.length > 1 ? showProp(m.owner, keys, 'status', m.anchor) : ((picker = { anchor: m.anchor, owner: m.owner, issue: m.issue }), m.issue.transitions || open(m.issue.key))}
			oncopy={copy}
			onerror={report}
			onclose={() => (menu = null)}
		/>
	{/if}

	{#if filterPicker}
		<FilterPicker anchor={filterPicker.anchor} owner={filterPicker.owner} onpeople={selectPeople} onfacets={selectFacets} {all} {persons} {chosen} {facets} onrules={view.jql ? editRules : undefined} rulesLabel={filterView ? 'Edit view rules' : 'Rules'} onclear={clearFilter} hasRules={!!rules} onclose={() => (filterPicker = null)} />
	{/if}

	{#if shareMenu && filterView}
		{#key base.id}
			<ViewSharing {...shareMenu} view={base} onclose={() => shareMenu = null} />
		{/key}
	{/if}
	{#if displayMenu}
		<DisplayMenu anchor={displayMenu.anchor} owner={displayMenu.owner} view={view.id} {mode} group={groupOf(view)} onsave={saveAs} {saving} onrefresh={syncNow} onmore={capped ? () => more(results).catch(report) : undefined} {count} onclose={() => (displayMenu = null)} />
	{/if}

	{#if creatingBoard}
		<CreateBoard onclose={() => (creatingBoard = false)} oncreated={(board) => {
			rememberBoard(board);
			creatingBoard = false;
			go(board.id, null);
		}} />
	{/if}

	{#if creating}
		<CreateIssue
			project={view.id.startsWith('p-') ? view.id.slice(2) : key || peek || highlighted ? target?.project.key : undefined}
			into={typeof creating === 'object' ? creating.name : undefined}
			onclose={() => (creating = false)}
			oncreated={async (k, more) => {
				// Jira creates in the workflow's first status: a column further on is a transition away
				if (typeof creating === 'object') await moveTo(k, creating.statuses).catch(report);
				sync(results, true);
				if (!more) openIssue(k);
			}}
		/>
	{/if}

	<TransitionForm />

	{#if marked.length && !key && !menuPage && !inbox}
		<BulkBar keys={marked} onclear={clearSelection} onprop={bulkProp} onsprint={canMoveSprint ? (el) => pickSprint(el, marked) : undefined} onerror={report} />
	{/if}

	{#if help}
		<Shortcuts onclose={() => (help = false)} />
	{/if}

	{#if palette}
		<CommandPalette {actions} onsearch={searchJira} recent={Object.keys($seen).reverse()} onissue={openIssue} onview={(id) => ((peek = null), go(id, null))} onclose={() => (palette = false)} />
	{/if}

	{#if notice}
		<div class="fixed bottom-[calc(1rem+var(--page-bottom)+var(--tab-bar))] left-[calc(1rem+var(--safe-area-left))] z-50 flex max-w-[min(28rem,calc(100vw-2rem-var(--action-inset-right)-var(--safe-area-left)))] items-start gap-2 rounded-lg border bg-card px-3 py-2 text-small shadow-xl" role={notice.ok ? 'status' : 'alert'}>
			<span class="mt-1 size-1.5 shrink-0 rounded-full {notice.ok ? 'bg-success' : 'bg-danger'}"></span>
			<span class="min-w-0 flex-1 break-words text-text select-text">{notice.text}</span>
			<button class="grid size-5 place-items-center rounded text-text-faint hover:bg-hover hover:text-text" aria-label="Dismiss" onclick={() => (notice = null)}><X class="size-3.5" /></button>
		</div>
	{/if}
{/if}
