<script lang="ts">
	import { rem } from '#lib/shared/helpers/ui.ts';
	import { issueShortcuts } from './issue-shortcuts.ts';
	import { CommandPalette, type Action } from '#lib/modules/app/components/command-palette/index.ts';
	import { Shortcuts } from '#lib/modules/app/components/shortcuts/index.ts';
	import { features } from '#lib/modules/session/model/index.ts';
	import { Assets } from '#lib/modules/views/components/assets/index.ts';
	import { assetDialog, openAssets } from '#lib/modules/views/model/assets.model.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { type Issue } from '#lib/shared/jira/api.ts';
	import { seen, watch } from '#lib/modules/issue/model/index.ts';
	import { RELEASES, chooseField, fieldsFor, isJql, searchFor, type Role } from '#lib/modules/views/model/index.ts';
	import { diagnostics, ISSUES } from '#lib/modules/app/model/index.ts';
	import type { IssueView } from './issue-view.svelte.ts';
	import type { RowSelection } from './row-selection.svelte.ts';
	import type { IssueNavigation } from './issue-navigation.svelte.ts';
	import type { RowActions } from './row-actions.svelte.ts';
	import type ViewToolbar from './view-toolbar.svelte';

	let { data, navigation, edits, rows, target, inbox, menuPage, phoneRail, palette = $bindable(),
		toolbar, oncreate, closeMenus, syncNow, takeBack, say, report }: {
		data: IssueView;
		navigation: IssueNavigation;
		edits: RowActions;
		rows: RowSelection;
		target?: Issue;
		inbox: boolean;
		menuPage: boolean;
		phoneRail: boolean;
		palette: boolean;
		toolbar?: ViewToolbar;
		oncreate: () => void;
		closeMenus: () => void;
		syncNow: () => void;
		takeBack: () => void;
		say: (text: string, ok: boolean) => void;
		report: (e: unknown) => void;
	} = $props();

	const { key, view, search, setMode } = $derived(data);
	const { peek, marked } = $derived(rows);
	const { go, back, step, openIssue } = $derived(navigation);
	const { copyLink, link, menuAt, statusOf, bulkProp, pickProp } = $derived(edits);
	let help = $state(false);
	function searchJira(q: string) {
		rows.peek = null;
		toolbar?.resetInput();
		if (q) searchFor(q, {}, isJql(q));
		go('search', null).then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus({ preventScroll: true }));
	}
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
		out.push({ id: 'new', label: 'New issue…', hint: 'C', run: oncreate });
		if ($features.assets) out.push({ id: 'assets', label: 'Search Assets…', run: () => openAssets() });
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

	const keydown = $derived(issueShortcuts(rows, {
		get key() { return key; },
		get target() { return target; },
		get inbox() { return inbox; },
		get menuPage() { return menuPage; },
		get phoneRail() { return phoneRail; },
		get palette() { return palette; },
		get displayMenu() { return !!toolbar?.controls().display; },
		openPalette() {
			closeMenus();
			edits.closeMenu();
			edits.closeStatus();
			palette = true;
		},
		closeDisplay() { toolbar?.closeDisplay(); },
		help() { help = true; },
		create: oncreate,
		find() {
			if (!key && !search && view.id !== RELEASES.id) toolbar?.findInView();
			else document.querySelector<HTMLInputElement>('input[type=search]')?.focus();
		},
		watch: (issue) => watch(issue.key, !issue.watching).catch(report),
		openJira: (id) => window.open(link(id), '_blank'),
		openIssue: (id, replace) => replace ? go(view.id, id, true) : openIssue(id),
		step, back, takeBack, setMode, copyLink, menuAt, editProp, bulkProp, pickProp, statusOf
	}));
</script>

<svelte:window onkeydown={(event) => {
	// A native dialog closes before its asynchronous close event clears the store.
	if (!(event.target instanceof Element && event.target.closest('dialog[open]'))) keydown(event);
}} />

{#if $features.assets && $assetDialog}
	<Assets initial={$assetDialog.link} />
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

{#if help}
	<Shortcuts onclose={() => (help = false)} />
{/if}

{#if palette}
	<CommandPalette {actions} onsearch={searchJira} recent={Object.keys($seen).reverse()} onissue={openIssue} onview={(id) => ((rows.peek = null), go(id, null))} onclose={() => (palette = false)} />
{/if}
