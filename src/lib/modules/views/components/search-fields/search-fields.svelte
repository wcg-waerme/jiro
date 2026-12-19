<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import Plus from '@lucide/svelte/icons/plus';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { CATS } from '#lib/shared/jira/api.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { choices, findTeams, issues, people as known, searchPeople } from '#lib/modules/issue/model/index.ts';
	import type { Opt } from '#lib/shared/jira/fields.ts';
	import { CATEGORY, asJql, catalog, criteria, jqlName, loadCatalog, reviewerField, searched, searchFor, searchText, sprints, statusChoices, teamField, valuesOf, withValues } from '#lib/modules/views/model/index.ts';
	import { parseRules, type RuleGroup } from '#lib/modules/views/model/rules.ts';
	import ChoiceIcon from './choice-icon.svelte';
	import RuleBuilder from './rule-builder.svelte';
	import { option, uniq, type Field, type Look, type Option, type SearchField, type Suggestions } from './options.ts';

	/** The typed search or a saved filter's draft is the only source of truth. */
	let { q, onchange, compact = false, oneditjql }: {
		q: string;
		onchange: (q: string) => void;
		compact?: boolean;
		oneditjql?: () => void;
	} = $props();

	const FIELDS: Array<[Field, string]> = [
		['assignee', 'Assignee'],
		['project', 'Space'],
		['status', 'Status'],
		['statusCategory', 'Status category'],
		['issuetype', 'Type'],
		['priority', 'Priority'],
		['labels', 'Labels'],
		['reporter', 'Reporter'],
		['reviewer', 'Reviewer'],
		['team', 'Team']
	];
	const fields = $derived<SearchField[]>(FIELDS.flatMap(([key, label]) => {
		if ((key === 'team' && !$teamField) || (key === 'reviewer' && !$reviewerField)) return [];
		return [{ key, label, id: jqlName(key)! }];
	}));
	const PERSON: Field[] = ['assignee', 'reporter', 'reviewer'];

	let found = $state<Opt[]>([]);
	const findTeam = (q = '') => $teamField && findTeams($teamField, q, (t) => (found = t)).then((t) => (found = t), () => {});

	const cached = $derived(Object.values($issues));
	const people = $derived(uniq($known.filter((u) => u.id !== $me?.user.id).map((u) => option(u.id, u.name, { user: u }))));
	const persons = (empty: string) => [option('me', 'Me', { user: $me?.user ?? null }), option('none', empty, { user: null }), ...people];
	const options = $derived<Record<Field, Option[]>>({
		project: uniq([...($catalog?.projects ?? []), ...cached.map((i) => i.project)].map((p) => option(p.key, `${p.name} (${p.key})`, { project: p }))),
		issuetype: uniq([...($catalog?.types ?? []), ...cached.map((i) => ({ name: i.type, icon: i.typeIcon }))].map((t) => option(t.name, t.name, { icon: t.icon, field: 'issuetype' }))),
		status: statusChoices([...($catalog?.statuses ?? []), ...cached.map((i) => i.status)])
			.sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat)).map((s) => option(s.id, s.label, { cat: s.cat })),
		statusCategory: CATS.map((cat) => option(CATEGORY[cat], CATEGORY[cat], { cat })),
		priority: uniq([...($catalog?.priorities ?? []), ...cached.flatMap((i) => (i.priority ? [{ name: i.priority, icon: i.priorityIcon }] : []))].map((p) => option(p.name, p.name, { icon: p.icon, field: 'priority' }))),
		assignee: persons('Unassigned'),
		reporter: persons('Nobody'),
		reviewer: persons('Nobody'),
		labels: uniq(cached.flatMap((i) => i.labels).map((l) => option(l, l, { label: l }))),
		team: uniq([...found, ...(($teamField && $choices[$teamField]) || [])].map((t) => option(t.id, t.name, { icon: t.icon, team: true })))
	});

	const onquery = (f: Field) => PERSON.includes(f) ? searchPeople : f === 'team' ? findTeam : undefined;
	function suggestions(name: string, type?: string): Suggestions | undefined {
		const id = name.toLowerCase();
		const f = fields.find((f) => f.id.toLowerCase() === id)?.key;
		if (f) return { options: options[f], onquery: onquery(f), people: PERSON.includes(f) };
		if (type === 'user' || ['creator', 'watcher'].includes(id)) return { options: options.reporter, onquery: searchPeople, people: true };
		if (id === 'sprint') return { options: uniq(Object.values($sprints).flat().map((s) => option(String(s.id), s.name))) };
	}

	// Unsupported and partial expressions stay in the text editor. Never overwrite one by applying a shortcut.
	const jql = $derived(asJql(q));
	const parsed = $derived(parseRules(jql));
	const editable = $derived(!!parsed);
	const chosen = (f: Field) => editable ? valuesOf(q, f) : [];
	// A fixed account ID remains fixed when this view is shared. Only the Me shortcut writes currentUser().
	const named = (f: Field, id: string) => options[f].find((o) => o.id === id) ??
		(PERSON.includes(f) && $me?.user.id === id ? option(id, $me.user.name, { user: $me.user }) : option(id, id, { field: f }));
	const active = $derived(fields.filter((f) => chosen(f.key).length));
	function count(group: RuleGroup): number {
		return group.rules.reduce((sum, node) => sum + ('join' in node ? count(node) : 1), 0);
	}
	export function activeCount() {
		// The words or issue key already shown in Search don't count as a second filter.
		return parsed && jql ? count(parsed.root) - Number(!!searchText(jql)) : 0;
	}
	export function clear() {
		if (active.length) onchange(active.reduce((text, f) => withValues(text, f.key, []), q));
	}

	function toggle(f: Field, v: string) {
		if (!editable) return;
		const now = chosen(f);
		onchange(withValues(q, f, now.includes(v) ? now.filter((x) => x !== v) : [...now, v]));
	}

	// Search's fields chosen before they wrote into its text: into it, once
	const old = Object.entries(criteria.get()).filter(([, v]) => v?.length) as Array<[Field, string[]]>;
	if (old.length) searchFor(old.reduce((t, [f, v]) => withValues(t, f, v), searched.get()), {});

	type Trigger = { owner: HTMLButtonElement; anchor: Box };
	let trigger = $state<HTMLButtonElement>();
	let rules = $state<Trigger | null>(null);
	let open = $state<Trigger & { menu: boolean; field?: SearchField; first: string[] } | null>(null);

	// Most views mount only a badge. Avoid walking every issue or asking Jira for suggestions until needed.
	let loadedTeam: string | undefined;
	$effect(() => {
		if (compact && !open && !rules) return;
		void loadCatalog();
		if ($teamField && loadedTeam !== $teamField) {
			loadedTeam = $teamField;
			void findTeam();
		}
	});

	export function showRules(owner?: HTMLButtonElement) {
		open = null;
		// Refine in Search comes here after navigation, without a previous owner.
		owner ??= trigger?.getClientRects().length ? trigger : document.querySelector<HTMLButtonElement>('button[aria-label="Filter"]') ?? undefined;
		if (owner) rules = { owner, anchor: owner.getBoundingClientRect() };
	}
	export const showing = () => !!(open || rules);
	export function dismiss() {
		open = rules = null;
	}
	export function showFilters(owner: HTMLButtonElement, field?: SearchField) {
		rules = null;
		open = open?.owner === owner ? null : { owner, anchor: owner.getBoundingClientRect(), menu: !field, field, first: field ? chosen(field.key) : [] };
	}
	function select(field?: SearchField) {
		if (open) open = { ...open, field, first: field ? chosen(field.key) : [] };
	}
	function pick(choice: Look) {
		if (!open) return;
		if (open.field) toggle(open.field.key, choice.id);
		else if (choice.id === 'rules') showRules(open.owner);
		else if (choice.id === 'clear') clear();
		else select(fields.find((f) => f.key === choice.id));
	}

	const menu = $derived.by(() => {
		const items = editable ? fields.map(({ key, label }) => {
			const values = chosen(key).map((id) => named(key, id));
			const icon = values.length === 1 && 'user' in values[0].value ? { user: values[0].value.user } : { field: key };
			return option(key, values.length ? `${label} · ${values.map((v) => v.label).join(', ')}` : label, icon);
		}) : [];
		if (active.length) items.unshift(option('clear', activeCount() > active.length ? 'Clear quick filters' : 'Clear filters', { field: 'clear' }));
		items.push(option('rules', 'Rules', { field: 'rules' }));
		return items;
	});
	// Keep the initial order while checking rows. Me always stays first, even if somebody else is selected.
	const items = $derived.by(() => {
		const field = open?.field;
		if (!field) return menu;
		const first = open!.first;
		const f = field.key;
		const rank = (id: string) => PERSON.includes(f) && id === 'me' ? 0 : first.includes(id) ? 1 : 2;
		return uniq([...options[f], ...first.map((id) => named(f, id))]).sort((a, b) => rank(a.id) - rank(b.id));
	});
	const button = 'flex h-control items-center gap-1.5 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text aria-expanded:bg-accent-tint aria-expanded:text-text';
</script>

<!-- In compact layouts the header or rail opens this same picker directly. -->
{#if !compact}
<div class="hidden flex-wrap items-center gap-1 px-3 pb-2 md:flex">
	<button class="{button} border" bind:this={trigger} aria-haspopup="dialog" aria-expanded={!!rules} onclick={() => rules ? (rules = null) : showRules()}>
		<ListTree class="size-icon-sm" />Rules
	</button>
	{#if editable}
		{#each fields as field, i (field.key)}
			{@const f = field.key}
			{@const values = chosen(f).map((v) => named(f, v))}
			{#if i < 5 || values.length}
				<div class="flex max-w-64 items-center overflow-hidden rounded-md {values.length ? 'bg-accent-tint text-text' : ''}">
					<button class="{button} min-w-0 shrink" aria-label={field.label} aria-haspopup="dialog" aria-expanded={open?.field?.key === f} onclick={(e) => showFilters(e.currentTarget, field)}>
						<ChoiceIcon look={values[0]?.value ?? { id: f, field: f }} />
						<span class="truncate {values.length ? 'text-text' : ''}">{field.label}{values.length ? `: ${values.map((v) => v.label).join(', ')}` : ''}</span>
					</button>
					{#if values.length}
						<button class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text" aria-label="Remove {field.label} filter" onclick={() => onchange(withValues(q, f, []))}>
							<X class="size-icon-sm" />
						</button>
					{/if}
				</div>
			{/if}
		{/each}
		<button class={button} aria-label="More filters" aria-haspopup="dialog" aria-expanded={!!open?.menu} onclick={(e) => showFilters(e.currentTarget)}>
			<Plus class="size-icon-sm" />More
		</button>
		{#if active.length}<button class={button} onclick={clear}>Clear</button>{/if}
	{/if}
</div>
{/if}

{#if rules}
	<RuleBuilder {...rules} {q} {suggestions} quick={fields} {onchange} {oneditjql} onclose={() => (rules = null)} />
{/if}

{#if open}
	{@const f = open.field?.key}
	<Picker
		anchor={open.anchor}
		owner={open.owner}
		options={items}
		current={f ? chosen(f) : active.map(({ key }) => key)}
		multi
		level={f}
		placeholder={open.field ? `${open.field.label}…` : 'Filter…'}
		create={f === 'labels' ? (q) => option(q, q, { label: q }) : undefined}
		onquery={f ? onquery(f) : undefined}
		onback={f && open.menu ? () => select() : undefined}
		onpick={pick}
		onclose={() => (open = null)}
	>
		{#snippet icon(v: Look)}<ChoiceIcon look={v} />{/snippet}
		{#snippet trail(v: Look)}
			{#if !f && v.id !== 'clear' && v.id !== 'rules'}<ChevronRight class="size-icon-sm text-text-faint" />{/if}
		{/snippet}
	</Picker>
{/if}
