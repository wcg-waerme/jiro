<script lang="ts">
	import { refreshFavorites, loadFavorites, fillInbox, INBOX, loadTriage, lookInboxIssue, notifyInbox, loadDisplay, loadPersonalSettings, DIRECTORIES, manualUnread, findReleases, RELEASES, projects, sync, syncInitial, warm } from '#lib/modules/views/model/index.ts';
	import { canCache } from '#lib/shared/db/db.ts';
	import { refreshTeamViews, sharedFilters } from '#lib/modules/views/model/team-views.ts';
	import { goto } from '$app/navigation';
	import { flush, issues, open, suspendCommentAccess } from '#lib/modules/issue/model/index.ts';
	import { me, offline, revalidate } from '#lib/modules/session/model/index.ts';
	import { load, ready } from '#lib/modules/app/model/index.ts';
	import type { Issue } from '#lib/shared/jira/api.ts';
	import type { IssueView } from './issue-view.svelte.ts';
	import type { IssueNavigation } from './issue-navigation.svelte.ts';
	import type { RowSelection } from './row-selection.svelte.ts';

	let { data, navigation, rows, menuPage, inbox, reading, report }: {
		data: IssueView;
		navigation: IssueNavigation;
		rows: RowSelection;
		menuPage: boolean;
		inbox: boolean;
		reading?: Issue;
		report: (e: unknown) => void;
	} = $props();

	const { view, key, rules, results } = $derived(data);
	const peek = $derived(rows.peek);

	// The open issue may no longer be in this list. Refresh it independently on return or reconnect.
	let lastRefresh = 0;
	export function refresh() {
		if (!$me) return;
		lastRefresh = Date.now();
		const ticket = key ?? peek;
		if (ticket) open(ticket);
		if (inbox) return sync(INBOX, true).then(fillInbox);
		if (view.id === RELEASES.id) return findReleases($projects.map((p) => p.id.slice(2)), 0);
		if (rules && view.board) sync(view, true);
		return sync(results, true);
	}
	function refreshSettings() {
		void loadTriage();
		void loadPersonalSettings();
		if (layoutId) void loadDisplay(layoutId);
	}
	export function syncNow() {
		suspendCommentAccess();
		void refreshFavorites();
		refreshSettings();
		return refresh();
	}
	let wake = 0;
	let needsRefresh = false;
	async function resume(reconnect = false, returning = true) {
		if (document.hidden || !$me) return;
		// focus and visibilitychange often arrive together. Only the last waiter refreshes.
		const withdrawn = returning && suspendCommentAccess();
		needsRefresh ||= reconnect || withdrawn;
		const request = ++wake;
		if (!await revalidate(reconnect || 'wake') || request !== wake || !$me || document.hidden) return;
		if (needsRefresh || Date.now() - lastRefresh > 1500) {
			needsRefresh = false;
			await flush();
			if (request !== wake || !$me || document.hidden) return;
			if (returning && $me.oauth) {
				void loadFavorites();
				if (sharedFilters.get().has(view.id)) void refreshTeamViews();
			}
			refreshSettings();
			refresh();
		}
	}

	// cache first, Jira behind it: on load, on opening a view or an issue, on coming back to the tab, and every minute
	$effect(() => {
		if (!$ready) load();
		else if (!$me) goto('/login', { replace: true });
		// warm() also restores pinned views and folders on a direct Inbox load.
		else if (inbox) syncInitial(INBOX, true).then(warm);
		else {
			if (rules && view.board) sync(view);
			syncInitial(results).then(warm);
		}
	});
	// signed in or not, not who: a refreshed `me` (new avatar) mustn't refetch the open issue
	const signedIn = $derived(!!$me);
	// The sidebar isn't mounted while reading on a phone.
	$effect(() => {
		if (!signedIn) return;
		loadTriage();
		void loadPersonalSettings();
		return notifyInbox(navigation.openIssue);
	});
	const layoutId = $derived(signedIn && !menuPage && !DIRECTORIES.some(v => v.id === view.id) ? view.id : null);
	$effect(() => {
		if (layoutId) void loadDisplay(layoutId);
	});
	// Prefetches and a tab hidden behind another window must not clear badges.
	let visible = $state(!document.hidden);
	$effect(() => {
		const i = reading;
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
		const at = key ?? peek ?? rows.cursor;
		// A minimized OAuth session fetches full details only when opened.
		if (!signedIn || !at || ($me?.oauth && !canCache())) return;
		const t = setTimeout(() => {
			for (const k of [navigation.step(1), navigation.step(-1)]) if (k && k !== at && $issues[k]?.description === undefined) open(k);
		}, 400);
		return () => clearTimeout(t);
	});
	$effect(() => {
		const tick = setInterval(() => navigator.onLine && resume(false, false).catch(report), $offline ? 15_000 : 60_000);
		return () => clearInterval(tick);
	});
</script>

<svelte:window onfocus={() => void resume().catch(report)} onpageshow={(e) => { if (e.persisted) void resume(true).catch(report); }} ononline={() => void resume(true).catch(report)} />
<!-- iOS's app from the home screen comes back without a focus event -->
<svelte:document onvisibilitychange={() => { visible = !document.hidden; if (visible) void resume().catch(report); }} />
