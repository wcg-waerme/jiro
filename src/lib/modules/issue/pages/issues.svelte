<script lang="ts" module>
	import { kept, rem } from '#lib/shared/helpers/ui.ts';

	// the panels' widths in rem, dragged by their edges
	const SIDEBAR = 14;
	const PEEK = 28.75;
	const sideWidth = kept('rem.sidebar', SIDEBAR);
	const peekWidth = kept('rem.peek', PEEK);
</script>

<script lang="ts">
	import Menu from '@lucide/svelte/icons/menu';
	import ListFilter from '@lucide/svelte/icons/list-filter';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Search from '@lucide/svelte/icons/search';
	import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
	import X from '@lucide/svelte/icons/x';
	import { Spring } from 'svelte/motion';
	import { tick } from 'svelte';
	import { goto, onNavigate } from '$app/navigation';
	import { page } from '$app/state';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { CommandPalette, type Action } from '#lib/modules/app/components/command-palette/index.ts';
	import { BulkBar } from '#lib/modules/issue/components/bulk-bar/index.ts';
	import { Shortcuts } from '#lib/modules/app/components/shortcuts/index.ts';
	import { CreateIssue } from '#lib/modules/issue/components/create-issue/index.ts';
	import { TransitionForm } from '#lib/modules/issue/components/transition-form/index.ts';
	import { IssueBoard } from '#lib/modules/issue/components/issue-board/index.ts';
	import { IssueInsights } from '#lib/modules/issue/components/issue-insights/index.ts';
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
	import { columns, group, GROUP } from '#lib/modules/issue/model/grouping.ts';
	import { people, UNASSIGNED } from '#lib/shared/helpers/people.ts';
	import type { Issue, Transition } from '#lib/shared/jira/api.ts';
	import { flush, issues, look, moveTo, moveToGroup, notice as told, open, queue, seen, transition, undo, unread, watch } from '#lib/modules/issue/model/index.ts';
	import type { Column } from '#lib/modules/issue/model/index.ts';
	import { findReleases, overdue, releaseLine, RELEASES, releases } from '#lib/modules/views/model/index.ts';
	import { ReleaseList } from '#lib/modules/views/components/release-list/index.ts';
	import { boards, BUILTIN, chosenFacets, cut, extent, more, rank, ranked, chooseField, fieldsFor, chosenPeople, choose, displays, listed, lists, matches, oldModes, projects, reviewerField, saveFilter, drafts, drafted, editFilter, saveDraft, criteria, searched, searchFor, searchView, setDisplay, setFacets, shownProps, doneOf, DONE_DAYS, insightJql, kidsOf, sync, syncing, viewFor, views, warm, withFilter, type Mode, type Role } from '#lib/modules/views/model/index.ts';
	import { error, me } from '#lib/modules/session/model/index.ts';
	import { diagnostics, ISSUES, load, ready, signOut } from '#lib/modules/app/model/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Resizer } from '#lib/shared/components/resizer/index.ts';

	/** The view as Jira has it; `view`, as the page shows it: a saved filter with the edits not saved yet. */
	const base = $derived(page.params.view === 'search' ? searchView($searched, $criteria) : viewFor(page.params.view ?? 'mine', $views, $projects, $boards, $releases));
	const view = $derived(drafted(base, $drafts));
	const filterView = $derived(base.id.startsWith('f-'));
	/** Search's name for the view it is saved as; null while not saving. */
	let naming = $state<string | null>(null);
	/** The issue open in the main panel. */
	const key = $derived(page.params.key ?? null);
	const current = $derived(key ? $issues[key] : undefined);
	const busy = $derived($syncing.includes(view.id));
	const all = $derived(listed($issues, $lists, view.id));

	// whose issues a view shows: by default only mine, except in the built-in views, which are about me already
	// (Reported by me would hide what I filed for others)
	const chosen = $derived($chosenPeople[view.id] ?? (BUILTIN.some((v) => v.id === view.id) || view.id === 'search' || view.release || !$me ? [] : [$me.user.id]));
	const persons = $derived(people(all, $me?.user.id));
	const facets = $derived($chosenFacets[view.id] ?? []);
	const filterCount = $derived(chosen.length + facets.length);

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
	const done = $derived(doneOf(view));
	$effect(() => void (mode === 'insights' && done && sync(done)));
	// all its done ones of the same days, then: those the JQL keeps (Done without a resolution) too
	const counted = $derived.by(() => {
		if (mode !== 'insights' || !done) return shown;
		const q = query.trim().toLowerCase();
		const since = new Date(Date.now() - DONE_DAYS * 86_400_000).toISOString();
		const open = shown.filter((i) => i.status.cat !== 'done' || i.updated >= since);
		const has = new Set(open.map((i) => i.key));
		return [...open, ...listed($issues, $lists, done.id).filter((i) => !has.has(i.key) && passes(i, q))];
	});
	// and every issue of its open epics, so an epic's progress counts those no synced view has; quiet: Server has no `parent`
	const kids = $derived.by(() => (mode === 'insights' ? kidsOf(view, counted.filter((i) => i.status.cat !== 'done' && /epic/i.test(i.type)).map((i) => i.key)) : null));
	$effect(() => void (kids && sync(kids, false, undefined, true)));
	/** Search for the issues behind an Insights number, the Filter folded in. */
	function searchInsight(clause: string, days: number) {
		searchFor(withFilter(insightJql(view, clause, days), chosen, facets, $reviewerField), {});
		go('search', null);
	}

	// Display: list or board, grouping, order, what a row or card shows
	const display = $derived($displays[view.id] ?? {});
	const mode = $derived(display.mode ?? oldModes[view.id] ?? (view.board ? 'board' : 'list'));
	const show = $derived(shownProps(display));
	const groups = $derived(mode !== 'board' ? group(shown, display.group ?? GROUP, display.order ?? 'jira') : []);
	// the rows in the order on screen: J/K step through them
	const order = $derived(mode !== 'board' ? groups.flatMap((g) => g.issues) : columns(shown, [], view.board?.columns).flatMap((c) => c.issues));
	const setMode = (m: Mode) => setDisplay(view.id, { mode: m });
	const clearFilter = () => (choose(view.id, []), setFacets(view.id, []));
	/** Saves the view as it is now as a favourite Jira filter (its Filter folded into the JQL, its Display kept here), and goes there. */
	async function saveAs(name: string) {
		displayMenu = null;
		try {
			const v = await saveFilter(name, withFilter(view.jql, chosen, facets, $reviewerField));
			setDisplay(v.id, { ...display, mode });
			go(v.id, null);
		} catch (e) {
			report(e);
		}
	}
	const firstLoad = $derived(!$lists[view.id]);
	// the sync stopped at its limit: the view has more in Jira than here
	// Jira has more than the view's list: the list loads them as its end is scrolled to; the board and Insights say so
	const capped = $derived(cut($lists, $extent, view.id));

	const media = matchMedia('(max-width: 767px)');
	let narrow = $state(media.matches);
	media.addEventListener('change', (e) => (narrow = e.matches));
	// A phone's moves between pages, shown as iOS shows them: an issue slides in over the list from the right and back
	// out, anything else (another view, the next issue) fades. The browser's view transition, the motion in app.css by
	// <html data-nav>; none where Safari's own back swipe has shown the move already
	onNavigate((nav) => {
		const [from, to] = [nav.from?.params, nav.to?.params];
		if (!narrow || !from || !to || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		if (nav.type === 'popstate' && nav.event.hasUAVisualTransition) return;
		const kind = !from.key && to.key ? 'push' : from.key && !to.key ? 'pop' : from.key !== to.key || from.view !== to.view ? 'fade' : null;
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
	/** Where a touch on the open sidebar began. */
	let swipe: Touch | null = null;
	// the phone's sidebar on a spring: 0 shut, 1 open, a touch past 1 as it lands. It stays in the page while it slides shut
	const slid = new Spring(0, { stiffness: 0.12, damping: 0.6 });
	$effect(() => void slid.set(drawer ? 1 : 0, { instant: matchMedia('(prefers-reduced-motion: reduce)').matches }));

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
	/** ⌘Z: the last change to an issue taken back, and said so. */
	const takeBack = () => undo().then((what) => say(what ? `Undone: ${what}` : 'Nothing to undo', !!what), report);
	// what the store has to say on its own: a queued change Jira refused once it was back
	$effect(() => {
		if (!$told) return;
		say($told);
		told.set('');
	});

	// the highlighted row (J/K in the list) and the quick look beside the list (Space)
	let cursor = $state<string | null>(null);
	let peek = $state<string | null>(null);
	const peeked = $derived(peek && !key ? $issues[peek] : undefined);
	/** The issue the keys and the palette act on. */
	const target = $derived(current ?? peeked ?? (cursor ? $issues[cursor] : undefined));

	// the rows marked for a change to all of them: ⌘/Ctrl-click, ⇧-click up to one, X; gone with the view
	let marked = $state<string[]>([]);
	let markedFrom: string | null = null;
	$effect(() => {
		void view.id;
		marked = [];
	});
	function mark(k: string, range = false) {
		const keys = order.map((i) => i.key);
		if (range && markedFrom && keys.includes(markedFrom)) {
			const [a, b] = [keys.indexOf(markedFrom), keys.indexOf(k)].sort((x, y) => x - y);
			marked = [...new Set([...marked, ...keys.slice(a, b + 1)])];
		} else marked = marked.includes(k) ? marked.filter((x) => x !== k) : [...marked, k];
		markedFrom = k;
	}
	let help = $state(false);

	let picker = $state<{ anchor: Box; owner: Element; issue: Issue } | null>(null);
	/** Opens the transitions for `issue` under `el`; they arrive with the issue, so a row's first click fetches it. */
	function pickStatus(el: Element, issue: Issue) {
		if (picker?.owner === el) return void (picker = null);
		picker = { anchor: el.getBoundingClientRect(), owner: el, issue };
		if (!issue.transitions) open(issue.key);
	}
	/** S: the status picker of the target, under its status button or row. */
	function statusOf(issue: Issue) {
		const el = document.querySelector('[data-status-button]') ?? document.querySelector(`[data-key="${CSS.escape(issue.key)}"] [data-status]`) ?? document.querySelector('main h1');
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
	function pickProp(el: Element, issue: Issue, what: Prop) {
		if (rowProp?.owner === el) return void (rowProp = null);
		const keys = marked.includes(issue.key) ? marked : [issue.key];
		rowProp = { what, keys, anchor: el.getBoundingClientRect(), owner: el };
	}
	/** The menu of the row or card at `target`, at a point; false where there is none. */
	function menuAt(target: EventTarget | null, x: number, y: number) {
		const el = (target as Element).closest<HTMLElement>('[data-key]');
		const issue = el && $issues[el.dataset.key!];
		if (!issue) return false;
		picker = filterPicker = displayMenu = null;
		cursor = issue.key;
		menu = { anchor: { left: x, top: y, right: x, bottom: y }, owner: el, issue };
		return true;
	}
	function contextmenu(e: MouseEvent) {
		if (!e.shiftKey && menuAt(e.target, e.clientX, e.clientY)) e.preventDefault();
	}

	// A touch screen's right click: a finger held still on a row or card (iOS sends no contextmenu for it). The menu
	// marks rows too, and while some are marked a tap marks more instead of opening: there is no ⌘-click
	const touch = matchMedia('(pointer: coarse)').matches;
	let hold: { x: number; y: number; timer: ReturnType<typeof setTimeout>; done?: boolean } | null = null;
	function touchstart(e: TouchEvent) {
		clearTimeout(hold?.timer);
		const { clientX: x, clientY: y, target } = e.touches[0];
		hold = e.touches.length > 1 ? null : { x, y, timer: setTimeout(() => hold && (hold.done = menuAt(target, x, y)) && navigator.vibrate?.(10), 450) };
	}
	function touchmove(e: TouchEvent) {
		// a scroll, not a hold
		if (hold && !hold.done && Math.hypot(e.touches[0].clientX - hold.x, e.touches[0].clientY - hold.y) > 10) clearTimeout(hold.timer);
	}
	function touchend(e: TouchEvent) {
		clearTimeout(hold?.timer);
		// the finger lifting after the menu came up is not a tap on the row
		if (hold?.done && e.cancelable) e.preventDefault();
		hold = null;
	}
	const tap = (k: string) => (touch && marked.length ? mark(k) : openIssue(k));

	let filterPicker = $state<{ anchor: Box; owner: Element } | null>(null);
	let displayMenu = $state<{ anchor: Box; owner: Element } | null>(null);
	const toggleFrom = (cur: { owner: Element } | null, e: MouseEvent) => (cur?.owner === e.currentTarget ? null : { anchor: (e.currentTarget as Element).getBoundingClientRect(), owner: e.currentTarget as Element });

	let palette = $state(false);
	/** The new-issue form: open, or open from a board column's + (the issue then goes to that column). */
	let creating = $state<boolean | Column>(false);
	/** A property's editor on the issue in front (open or looked at): its value there is the button. */
	const editProp = (id: string) => document.querySelector<HTMLElement>(`[data-edit="${id}"]`)?.click();
	// the site's Start date or Reviewer field, named from the palette where Jira's name for it isn't the English one
	let fieldPick = $state<{ role: Role; fields: Array<{ id: string; name: string }>; current?: string } | null>(null);
	const pickField = (role: Role) => fieldsFor(role).then((r) => (fieldPick = { role, ...r }), report);
	const actions = $derived.by((): Action[] => {
		const t = target;
		const out: Action[] = [];
		if (t) {
			out.push(
				{ id: 'status', label: `Change status of ${t.key}…`, hint: 'S', run: () => setTimeout(() => statusOf(t)) },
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
			{ id: 'sync', label: 'Sync now', run: () => sync(view, true) },
			{ id: 'start-field', label: 'Start date field…', run: () => pickField('start') },
			{ id: 'reviewer-field', label: 'Reviewer field…', run: () => pickField('reviewer') },
			{ id: 'diagnostics', label: 'Copy diagnostics', run: () => navigator.clipboard.writeText(diagnostics()).then(() => say('Diagnostics copied', true), report) },
			{ id: 'report', label: 'Report a problem…', run: () => window.open(`${ISSUES}/new?body=${encodeURIComponent(`What happened:\n\n\n${diagnostics()}`)}`, '_blank') }
		);
		return out;
	});

	// cache first, Jira behind it: on load, on opening a view or an issue, on coming back to the tab, and every minute
	$effect(() => {
		if (!$ready) load();
		else if (!$me) goto('/login', { replace: true });
		else sync(view).then(warm);
	});
	// signed in or not, not who: a refreshed `me` (new avatar) mustn't refetch the open issue
	const signedIn = $derived(!!$me);
	// what is on screen is read: the open issue or the quick look, as of its latest update
	$effect(() => {
		const i = current ?? peeked;
		if (i?.description !== undefined) look(i);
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
		const tick = setInterval(() => document.visibilityState === 'visible' && sync(view, true), 60_000);
		return () => clearInterval(tick);
	});

	// a view or an opened issue is a new history entry; stepping to the next or previous issue (J/K) replaces it, so Back
	// leaves the issue rather than walking every one passed
	const go = (viewId: string, issue: string | null, replace = false) =>
		goto(`/${viewId}${issue ? `/${issue}` : ''}`, { replace, reset: false, state: replace ? page.state : { fromList: !key && !!issue } });
	function openIssue(k: string) {
		peek = null;
		cursor = k;
		go(view.id, k);
	}
	function back() {
		if (key) cursor = key;
		// opened from this list: Esc is Back, so the history doesn't grow list → issue → list
		if (page.state.fromList) history.back();
		else go(view.id, null);
		// the row comes back with the list, then scrolls into view
		requestAnimationFrame(() => cursor && document.querySelector(`[data-key="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: 'nearest' }));
	}
	const at = $derived(key ? order.findIndex((i) => i.key === key) : -1);
	// The body already excludes iOS safe areas. Change the neighbour of the issue, never the editor itself.
	let available = $state(0);
	const touchIssue = $derived(touch && !!key && available < 75 * rem());
	const split = $derived(touchIssue && available >= 50 * rem() && at >= 0);
	let rail = $state<HTMLElement>();
	$effect(() => {
		const selected = key;
		const el = rail;
		if (!el || !selected) return;
		const frame = requestAnimationFrame(() => el.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' }));
		return () => cancelAnimationFrame(frame);
	});
	const step = (by: number) => {
		const from = key ?? peek ?? cursor;
		// the rows on screen when the list is (a folded group's are not), else the list's order
		const dom = [...document.querySelectorAll<HTMLElement>('main [data-key]')].map((el) => el.dataset.key!);
		const keys = dom.length ? dom : order.map((i) => i.key);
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
		const t = e.target as HTMLElement;
		const typing = t.matches('input, textarea, select') || t.isContentEditable;
		if ((e.metaKey || e.ctrlKey) && e.key === 'k' && !palette) {
			e.preventDefault();
			picker = filterPicker = displayMenu = menu = null;
			palette = true;
			return;
		}
		if ((e.metaKey || e.ctrlKey) && e.key === '.' && target && !typing) {
			e.preventDefault();
			copyLink(target.key);
			return;
		}
		// ⌘Z in a field is the field's own; elsewhere it takes the last change to an issue back
		if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !typing && !document.querySelector('[role=dialog], dialog[open]')) {
			e.preventDefault();
			takeBack();
			return;
		}
		if (e.key === 'Escape' && displayMenu) return void (displayMenu = null);
		if (e.metaKey || e.ctrlKey || e.altKey || typing || document.querySelector('[role=dialog], dialog[open]')) return;
		const k = e.key.toLowerCase();
		if (Date.now() - gAt < 1000 && (k === 'l' || k === 'b' || k === 'i' || k === 't')) {
			gAt = 0;
			setMode(k === 'l' ? 'list' : k === 'b' ? 'board' : k === 'i' ? 'insights' : 'timeline');
		} else if (k === 'g') gAt = Date.now();
		else if (e.key >= '1' && e.key <= '4') setMode((['list', 'board', 'insights', 'timeline'] as const)[+e.key - 1]);
		else if (e.key === '/') {
			e.preventDefault();
			document.querySelector<HTMLInputElement>('input[type=search]')?.focus();
		} else if (e.key === '?') help = true;
		else if (k === 'x' && !key && (peek ?? cursor)) mark((peek ?? cursor)!);
		else if (k === 't' && (key || peek)) {
			e.preventDefault();
			editProp('time');
		} else if (k === 'w' && (key || peek) && target?.watching !== undefined) watch(target.key, !target.watching).catch(report);
		else if (e.key === 'Escape') {
			if (marked.length && !key) marked = [];
			else if (key) back();
			else if (peek) peek = null;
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
		} else if ((k === 'a' || k === 'p' || k === 'l') && cursor && $issues[cursor]) {
			// the highlighted row: under its value, or the row where it doesn't show one
			e.preventDefault();
			const what: Prop = k === 'a' ? 'assignee' : k === 'p' ? 'priority' : 'labels';
			const row = document.querySelector(`main [data-key="${CSS.escape(cursor)}"]`);
			const el = row?.querySelector(`[data-prop="${what}"]`) ?? row;
			if (el) pickProp(el, $issues[cursor], what);
		}
		else if (e.key === 'Enter' && !key && (peek ?? cursor)) openIssue((peek ?? cursor)!);
		else if (e.key === ' ' && !key && (peek ?? cursor)) {
			e.preventDefault();
			peek = peek ? null : cursor;
		} else if (k === 'j' || k === 'k' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			// the keys lead: no hover until the pointer moves (`mouse-hover` in app.css)
			document.documentElement.dataset.keys = '';
			const next = step(k === 'j' || e.key === 'ArrowDown' ? 1 : -1);
			if (!next) return;
			cursor = next;
			if (key) go(view.id, next, true);
			else {
				if (peek) peek = next;
				document.querySelector(`[data-key="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
			}
		}
	}

</script>

<svelte:window bind:innerWidth={vw} onkeydown={keydown} onpointermove={() => delete document.documentElement.dataset.keys} onfocus={() => sync(view)} ononline={() => flush().then(() => sync(view, true))} />
<!-- iOS's app from the home screen comes back without a focus event -->
<svelte:document onvisibilitychange={() => document.visibilityState === 'visible' && sync(view)} />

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

{#if $ready && $me}
	<div bind:clientWidth={available} class="flex h-full safe-top {narrow ? 'bg-surface' : 'bg-sidebar'}">
		{#if split}
			<nav bind:this={rail} class="flex w-72 flex-col pt-2" aria-label="Issues in this view">
				<button class="flex min-h-11 items-center gap-2 px-4 font-medium hover:bg-hover" onclick={back}>
					<span class="truncate">{view.name}</span><span class="text-text-muted tabular-nums">{order.length}</span>
				</button>
				<IssueList groups={mode === 'board' ? [{ id: view.id, label: 'Board', issues: order }] : groups} show={['key']} unread={(i) => unread($seen, i)} selected={key} onselect={(k) => go(view.id, k, true)} onstatus={pickStatus} more={capped} onend={() => more(view)} />
			</nav>
		{:else if (!touchIssue && !narrow) || (narrow && (drawer || slid.current > 0.001))}
			<!-- narrow screens: the sidebar slides over the page; a strip of its colour to the left covers the overshoot.
			     A swipe to the left shuts it, as a tap beside it does -->
			{#if narrow}<button class="absolute inset-0 z-20 w-full bg-black/40" style:opacity={Math.min(1, slid.current)} aria-label="Close menu" onclick={() => (drawer = false)}></button>{/if}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div class="shrink-0 {narrow ? 'absolute inset-y-0 left-0 z-30 w-[min(18rem,85vw)] bg-sidebar shadow-[-3rem_0_0_var(--sidebar),0_1.5rem_3rem_-0.75rem_rgb(0_0_0/0.25)] safe-top' : 'relative'}" style:width={narrow ? undefined : `${$sideWidth}rem`} style:translate={narrow ? `${(slid.current - 1) * 100}% 0` : undefined} ontouchstart={(e) => (swipe = e.touches[0])} ontouchend={(e) => narrow && swipe && swipe.clientX - e.changedTouches[0].clientX > 60 && Math.abs(swipe.clientY - e.changedTouches[0].clientY) < 40 && (drawer = false)}>
				<Sidebar current={view.id} onpick={(id) => ((drawer = false), (peek = null), go(id, null))} onissue={(k) => ((drawer = false), openIssue(k))} onsearch={() => ((drawer = false), (palette = true))} onnew={() => ((drawer = false), (creating = true))} onsignout={signOut} />
				{#if !narrow}<Resizer bind:width={$sideWidth} min={11.25} max={25} initial={SIDEBAR} edge="right" label="Resize sidebar" />{/if}
			</div>
		{/if}

		<!-- the page sits inset on the sidebar's background, as in Linear -->
		<div class="flex min-w-0 flex-1 overflow-hidden bg-surface {narrow ? '' : 'my-2 mr-2 rounded-lg border'}">
			<main class="flex min-w-0 flex-1 flex-col" oncontextmenu={contextmenu} ontouchstart={touchstart} ontouchmove={touchmove} ontouchend={touchend} ontouchcancel={touchend}>
				{#if key}
					<!-- an issue takes the whole panel -->
					{#if current}
						{#key current.key}
							<!-- Tiptap is loaded with the first issue opened, not with the list -->
							{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
								<IssueDetail
									issue={current}
									full
									nav={at === -1 ? undefined : { index: at, total: order.length, prev: at > 0 ? () => go(view.id, order[at - 1].key, true) : undefined, next: at < order.length - 1 ? () => go(view.id, order[at + 1].key, true) : undefined }}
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
				{:else}
					<!-- a phone's is Linear's iOS one: round glass buttons on top, the name large under them -->
					<header class="flex h-11 shrink-0 items-center gap-1 px-3 max-md:h-auto max-md:flex-wrap max-md:gap-y-3 max-md:px-5 max-md:pt-1 max-md:pb-2">
						{#if narrow}<button class="grid size-8 place-items-center max-md:size-control rounded-md text-text-faint hover:bg-hover hover:text-text max-md:glass max-md:rounded-full max-md:text-text" aria-label="Menu" onclick={() => (drawer = true)}><Menu class="size-icon" /></button>{/if}
						<!-- the name gets the width; everything right of it stays small -->
						<div class="flex min-w-0 flex-1 items-center gap-1 max-md:order-last max-md:basis-full">
						{#if view.id === 'search'}
							<!-- Search: text or JQL, asked of Jira on Enter -->
							<form class="flex h-control min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-card px-2 ring-within" onsubmit={(e) => (e.preventDefault(), searchFor(new FormData(e.currentTarget).get('q') as string))}>
								<Search class="size-icon-sm shrink-0 text-text-faint" />
								<!-- svelte-ignore a11y_autofocus -->
								<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint" type="search" name="q" aria-label="Search Jira" placeholder="Search text, or JQL: project = ABC AND status = Open" value={$searched} autofocus={!$searched} />
							</form>
							{#if view.jql}
								{#if naming === null}
									<button class="h-control shrink-0 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text" onclick={() => (naming = $searched.trim())}>Save as filter</button>
								{:else}
									<form class="shrink-0" onsubmit={(e) => (e.preventDefault(), naming?.trim() && saveAs(naming.trim()), (naming = null))}>
										<!-- svelte-ignore a11y_autofocus -->
										<input class="h-control w-40 rounded-md border bg-card px-2" aria-label="Filter name" placeholder="Name" bind:value={naming} autofocus onkeydown={(e) => e.key === 'Escape' && (e.stopPropagation(), (naming = null))} onblur={() => (naming = null)} />
									</form>
								{/if}
							{/if}
						{:else}
							<!-- a release: the way back up to the page that lists them -->
							{#if view.release}<button class="shrink-0 rounded-md px-1 text-title text-text-faint hover:bg-hover hover:text-text" onclick={() => go(RELEASES.id, null)}>Releases</button><span class="shrink-0 text-text-faint" aria-hidden="true">›</span>{/if}
							<h1 class="min-w-0 truncate text-title font-medium text-text max-md:font-bold">{view.name}</h1>
							<!-- a release: whose it is, its dates, how much of it is done -->
							{#if view.release}<span class="min-w-0 shrink truncate text-small {overdue(view) ? 'text-danger' : 'text-text-faint'}" data-release>{releaseLine(view, all)}</span>{/if}
						{/if}
						<!-- Search: what it found, said so; nothing before it was asked -->
						{#if capped}
							<!-- Jira has more than is synced: "+", said on hover; a click brings 1000 more (the list does it on its own as it scrolls) -->
							<button
								class="shrink-0 rounded-md px-1 text-small text-text-faint tabular-nums hover:bg-hover hover:text-text disabled:opacity-60 max-md:text-title"
								data-tip="Only the first {$lists[view.id]?.keys.length} issues of this view are synced. Click to load 1000 more{mode === 'list' ? ', or scroll to the end' : ''}"
								disabled={busy}
								onclick={() => more(view).catch(report)}>{shown.length}+{view.id === 'search' ? ' found' : ''}</button
							>
						{:else if view.id === RELEASES.id}<span class="shrink-0 text-small text-text-faint tabular-nums max-md:text-title">{$releases.length}</span>
						{:else if view.id !== 'search' || view.jql}<span class="shrink-0 text-small text-text-faint tabular-nums max-md:text-title">{shown.length}{view.id === 'search' ? ' found' : ''}</span>{/if}
						<button
							class="grid size-6 shrink-0 max-md:size-control place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text"
							aria-label="Sync"
							title={$lists[view.id] ? `Synced ${new Date($lists[view.id].at).toLocaleTimeString()}` : 'Sync'}
							onclick={() => (view.id === RELEASES.id ? findReleases($projects.map((p) => p.id.slice(2)), 0) : sync(view, true))}
						>
							<!-- Jira's state is the dot by the workspace, top left -->
							<RefreshCw class="size-3 max-md:size-icon-sm {busy ? 'animate-spin' : ''}" />
						</button>
						{#if $queue.length}
							<!-- changes made with no Jira to tell: sent when it answers -->
							<button class="flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-small text-warning hover:bg-hover" title={`Not sent yet, will be when Jira answers:\n${$queue.map((w) => `${w.label} (${w.key})`).join('\n')}`} onclick={() => flush()}>
								{$queue.length} unsent
							</button>
						{/if}
						</div>
						<!-- the Releases page lists releases: no issues to filter or lay out -->
						{#if view.id !== RELEASES.id}
						<!-- one glass pill on a phone, as Linear's + and ⋯ -->
						<div class="flex shrink-0 items-center gap-1 max-md:ml-auto max-md:glass max-md:gap-0 max-md:rounded-full max-md:*:rounded-full max-md:*:text-text">
						<!-- Search filters in Jira, with its fields below: no filtering of its own here -->
						{#if view.id !== 'search'}
						<!-- the search folds to an icon until it is used -->
						<label class="group flex h-control w-7 shrink-0 max-md:min-w-control max-md:px-3 items-center gap-1.5 rounded-md px-2 text-text-faint transition-[width] focus-within:w-44 focus-within:border focus-within:bg-card ring-within has-[input:not(:placeholder-shown)]:w-44 has-[input:not(:placeholder-shown)]:border hover:bg-hover max-md:focus-within:w-[min(14rem,calc(100vw-13rem))] max-md:has-[input:not(:placeholder-shown)]:w-[min(14rem,calc(100vw-13rem))]" title="Search (/)">
							<Search class="size-icon-sm shrink-0" />
							<input class="h-full w-0 min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint" type="search" placeholder="Filter key, title…" bind:value={query} />
						</label>
						<button
							class="flex h-control shrink-0 items-center max-md:min-w-control max-md:justify-center gap-1.5 rounded-md px-2 text-control {filterCount ? 'bg-accent-tint text-text' : 'text-text-faint hover:bg-hover hover:text-text'}"
							aria-label="Filter"
							title="Filter: people, status, type, labels"
							onclick={(e) => (filterPicker = toggleFrom(filterPicker, e))}
						>
							{#if chosen.length}
								<span class="flex -space-x-1.5">
									{#each chosen.slice(0, 3) as id (id)}<Avatar user={persons.find((p) => p.id === id)?.user ?? (id === $me?.user.id ? $me.user : null)} class="size-4 text-[0.4375rem] ring-2 ring-surface" />{/each}
								</span>
							{:else}<ListFilter class="size-icon" />{/if}
							<!-- words only while a filter is on: at rest it is an icon, as Display is -->
							{#if filterCount}<span class="max-sm:hidden">{chosen.length === 1 && chosen[0] === $me?.user.id && !facets.length ? 'Me' : `${filterCount} filter${filterCount > 1 ? 's' : ''}`}</span>{/if}
						</button>
						{/if}
						<button class="grid size-control shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text" aria-label="Display" title="Display" onclick={(e) => (displayMenu = toggleFrom(displayMenu, e))}>
							<SlidersHorizontal class="size-icon" />
						</button>
						</div>
						{/if}
					</header>
					{#if view.id === 'search'}<SearchFields q={$searched} onchange={(q) => searchFor(q, {})} />{/if}
					{#if filterView}
						<!-- a saved filter: its JQL edited as Search's, shown at once; Save puts it in Jira, Revert takes it back -->
						{@const draft = $drafts[base.id]}
						<div class="flex items-center gap-1 px-3 pb-2">
							<form class="flex h-control min-w-0 flex-1 items-center gap-1.5 rounded-md border bg-card px-2 ring-within" onsubmit={(e) => (e.preventDefault(), editFilter(base, new FormData(e.currentTarget).get('q') as string))}>
								<Search class="size-icon-sm shrink-0 text-text-faint" />
								<input class="h-full min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-faint" type="search" name="q" aria-label="Filter’s JQL" placeholder="Search text, or JQL: project = ABC AND status = Open" value={draft ?? base.jql} />
							</form>
							{#if draft !== undefined}
								<button class="h-control shrink-0 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text" onclick={() => editFilter(base, base.jql)}>Revert</button>
								<button class="h-control shrink-0 rounded-md bg-accent px-2 text-control text-on-accent hover:opacity-90" onclick={() => saveDraft(base).catch(report)}>Save</button>
							{/if}
						</div>
						<SearchFields q={draft ?? base.jql} onchange={(q) => editFilter(base, q)} />
					{/if}
					{#if view.id === RELEASES.id}
						<ReleaseList onpick={(id) => go(id, null)} />
					{:else if !view.jql && !view.board}
						<p class="p-6 text-text-faint">Anything in Jira: words find issues by their text, JQL works as it is, the fields above make JQL. Save what you find as a view.</p>
					{:else if firstLoad && !shown.length}
						{#if busy || !$error}{@render skeletonRows()}{:else}<p class="p-6 text-text-faint">{$error}</p>{/if}
					{:else if !shown.length}
						<div class="flex flex-col items-start gap-2 p-6 text-text-faint">
							<p>{query ? 'No matches' : all.length ? `None of the ${all.length} issues match the filter` : 'No issues'}</p>
							{#if filterCount && all.length}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={clearFilter}>Clear filter</button>
							{:else if !query && !all.length && view.id !== 'search'}<button class="h-control rounded-md border px-2 text-text-muted hover:bg-hover hover:text-text" onclick={() => (creating = true)}>New issue</button>{/if}
						</div>
					{:else if mode === 'insights'}
						<IssueInsights issues={counted} name={view.name} {show} {capped} onopen={openIssue} onsearch={searchInsight} />
					{:else if mode === 'board'}
						<!-- a view of its own: the board renders its first cards anew, not the last view's count -->
						{#key view.id}<IssueBoard issues={shown} {show} unread={(i) => unread($seen, i)} config={view.board?.columns} selected={peek ?? cursor} onselect={tap} oncreate={(c) => (creating = c)} onerror={report} {marked} onmark={mark} onprop={pickProp} onrank={ranked(view.jql) ? (k, to) => rank(view, k, to).catch(report) : undefined} />{/key}
					{:else if mode === 'timeline'}
						{#key view.id}<IssueTimeline {groups} {show} unread={(i) => unread($seen, i)} selected={peek ?? cursor} onselect={openIssue} onstatus={pickStatus} onprop={pickProp} />{/key}
					{:else}
						{#key view.id}<IssueList {groups} {show} unread={(i) => unread($seen, i)} selected={peek ?? cursor} onselect={tap} onstatus={pickStatus} onmove={display.group === 'none' ? undefined : (k, g) => moveToGroup(k, display.group ?? GROUP, g).catch(report)} {marked} onmark={mark} onprop={pickProp} more={capped} onend={() => more(view)} />{/key}
					{/if}
				{/if}
			</main>
			{#if narrow && !key && !peeked && !drawer}<TabBar current={view.id} onpick={(id) => go(id, null)} onissue={openIssue} onnew={() => (creating = true)} />{/if}

			{#if peeked}
				<!-- Space: a quick look beside the list -->
				<div class="flex {narrow ? 'absolute inset-0 z-10 w-full bg-surface safe-top' : 'relative shrink-0 border-l'}" style:width={narrow ? undefined : `${Math.min($peekWidth, peekMax)}rem`}>
					{#if !narrow}<Resizer bind:width={$peekWidth} min={22.5} max={peekMax} initial={PEEK} edge="left" label="Resize issue panel" />{/if}
					{#key peeked.key}
						{#await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte') then { default: IssueDetail }}
							<IssueDetail issue={peeked} onclose={() => (peek = null)} onopen={openIssue} onstatus={pickStatus} onerror={report} />
						{/await}
					{/key}
				</div>
			{/if}
		</div>
	</div>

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
		<IssueMenu
			anchor={m.anchor}
			owner={m.owner}
			issue={m.issue}
			onopen={openIssue}
			onlook={narrow ? undefined : (k) => (peek = k)}
			onmark={key ? undefined : mark}
			marked={marked.includes(m.issue.key)}
			onstatus={() => ((picker = { anchor: m.anchor, owner: m.owner, issue: m.issue }), m.issue.transitions || open(m.issue.key))}
			oncopy={copy}
			onerror={report}
			onclose={() => (menu = null)}
		/>
	{/if}

	{#if filterPicker}
		<FilterPicker anchor={filterPicker.anchor} owner={filterPicker.owner} view={view.id} {all} {persons} {chosen} {facets} onclose={() => (filterPicker = null)} />
	{/if}

	{#if displayMenu}
		<DisplayMenu anchor={displayMenu.anchor} owner={displayMenu.owner} view={view.id} {mode} onsave={saveAs} onclose={() => (displayMenu = null)} />
	{/if}

	{#if creating}
		<CreateIssue
			project={view.id.startsWith('p-') ? view.id.slice(2) : target?.project.key}
			into={typeof creating === 'object' ? creating.name : undefined}
			onclose={() => (creating = false)}
			oncreated={async (k) => {
				// Jira creates in the workflow's first status: a column further on is a transition away
				if (typeof creating === 'object') await moveTo(k, creating.statuses).catch(report);
				sync(view, true);
				openIssue(k);
			}}
		/>
	{/if}

	<TransitionForm />

	{#if marked.length && !key}
		<BulkBar keys={marked} onclear={() => (marked = [])} onerror={report} />
	{/if}

	{#if help}
		<Shortcuts onclose={() => (help = false)} />
	{/if}

	{#if palette}
		<CommandPalette {actions} recent={Object.keys($seen).reverse()} onissue={openIssue} onview={(id) => ((peek = null), go(id, null))} onclose={() => (palette = false)} />
	{/if}

	{#if notice}
		<div class="fixed bottom-[calc(1rem+var(--page-bottom)+var(--tab-bar))] left-[calc(1rem+var(--safe-area-left))] z-50 flex max-w-[min(28rem,calc(100vw-2rem))] items-start gap-2 rounded-lg border bg-card px-3 py-2 text-small shadow-xl" role={notice.ok ? 'status' : 'alert'}>
			<span class="mt-1 size-1.5 shrink-0 rounded-full {notice.ok ? 'bg-success' : 'bg-danger'}"></span>
			<span class="min-w-0 flex-1 break-words text-text select-text">{notice.text}</span>
			<button class="grid size-5 place-items-center rounded text-text-faint hover:bg-hover hover:text-text" aria-label="Dismiss" onclick={() => (notice = null)}><X class="size-3.5" /></button>
		</div>
	{/if}
{/if}
