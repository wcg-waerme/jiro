<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import RuleBuilder from './rule-builder.svelte';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import UsersRound from '@lucide/svelte/icons/users-round';
	import type { Cat, User } from '#lib/shared/jira/api.ts';
	import { color, type Box } from '#lib/shared/helpers/ui.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { choices, findTeams, issues, people as known, searchPeople } from '#lib/modules/issue/model/index.ts';
	import type { Opt } from '#lib/shared/jira/fields.ts';
	import { asJql, catalog, criteria, loadCatalog, reviewerField, searched, searchFor, teamField, valuesOf, withValues, type Criteria } from '#lib/modules/views/model/index.ts';
	import { parseRules } from '#lib/modules/views/model/rules.ts';

	/** `q`: the text the fields read their values from and write theirs into (Search's, or a filter's draft). */
	let { q, onchange }: { q: string; onchange: (q: string) => void } = $props();

	type Field = keyof Criteria;
	const FIELDS: Array<[Field, string]> = [
		['project', 'Project'],
		['issuetype', 'Type'],
		['status', 'Status'],
		['priority', 'Priority'],
		['assignee', 'Assignee'],
		['reporter', 'Reporter'],
		['reviewer', 'Reviewer'],
		['labels', 'Labels'],
		['team', 'Team']
	];
	// Team and Reviewer only where the site has the field
	const fields = $derived(FIELDS.filter(([f]) => (f !== 'team' || $teamField) && (f !== 'reviewer' || $reviewerField)));
	const PERSON: Field[] = ['assignee', 'reporter', 'reviewer'];

	$effect(() => void loadCatalog());
	// the teams: the cached ones at once (`choices`), Jira's after; typed, Jira's that match
	let found = $state<Opt[]>([]);
	const findTeam = (q = '') => $teamField && findTeams($teamField, q, (t) => (found = t)).then((t) => (found = t), () => {});
	$effect(() => void ($teamField && findTeam()));

	// `first`: what was chosen when it opened, listed on top; kept as it was, so rows don't jump while ticking
	let open = $state<{ field: Field; anchor: Box; owner: Element; first: string[] } | null>(null);
	let trigger = $state<HTMLButtonElement>();
	export function showRules() {
		if (trigger) rules = { owner: trigger, anchor: trigger.getBoundingClientRect() };
	}
	let rules = $state<{ owner: HTMLButtonElement; anchor: Box } | null>(null);
	// A partial expression or an advanced query must stay intact even when a quick filter is clicked.
	const editable = $derived(!!parseRules(asJql(q)));
	const cached = $derived(Object.values($issues));

	// an option, and what draws beside it as elsewhere in Jiro: a project's avatar, a type's icon, a status, a person, a
	// label's dot
	type Look = { id: string; icon?: string; team?: boolean; project?: { name: string; avatar?: string }; cat?: Cat; user?: User | null; label?: string };
	type Option = { id: string; label: string; value: Look };
	const option = (id: string, label: string, look: Omit<Look, 'id'> = {}): Option => ({ id, label, value: { id, ...look } });
	// the site's values, and the cached issues' (offline, or labels, which Jira lists on Cloud only): the first of each,
	// with an icon a later one has if it has none
	function uniq(o: Option[]) {
		const by = new Map<string, Option>();
		for (const x of o) {
			const had = by.get(x.id);
			if (!had) by.set(x.id, x);
			else if (!had.value.icon && x.value.icon) by.set(x.id, { ...had, value: { ...had.value, icon: x.value.icon } });
		}
		return [...by.values()];
	}
	const CATS = ['new', 'indeterminate', 'done'];
	const people = $derived(uniq($known.filter((u) => u.id !== $me?.user.id).map((u) => option(u.id, u.name, { user: u }))));
	const persons = $derived([option('me', 'Me', { user: $me?.user ?? null }), option('none', 'Nobody', { user: null }), ...people]);
	const options = $derived<Record<Field, Option[]>>({
		project: uniq([...($catalog?.projects ?? []), ...cached.map((i) => i.project)].map((p) => option(p.key, `${p.name} (${p.key})`, { project: p }))),
		issuetype: uniq([...($catalog?.types ?? []), ...cached.map((i) => ({ name: i.type, icon: i.typeIcon }))].map((t) => option(t.name, t.name, { icon: t.icon }))),
		// by category, as a workflow runs: to do, in progress, done
		status: uniq([...($catalog?.statuses ?? []), ...cached.map((i) => i.status)].map((s) => option(s.name, s.name, { cat: s.cat }))).sort((a, b) => CATS.indexOf(a.value.cat!) - CATS.indexOf(b.value.cat!)),
		priority: uniq([...($catalog?.priorities ?? []), ...cached.flatMap((i) => (i.priority ? [{ name: i.priority, icon: i.priorityIcon }] : []))].map((p) => option(p.name, p.name, { icon: p.icon }))),
		assignee: [option('me', 'Me', { user: $me?.user ?? null }), option('none', 'Unassigned', { user: null }), ...people],
		reporter: persons,
		reviewer: persons,
		labels: uniq(cached.flatMap((i) => i.labels).map((l) => option(l, l, { label: l }))),
		team: uniq([...found, ...(($teamField && $choices[$teamField]) || [])].map((t) => option(t.id, t.name, { icon: t.icon, team: true })))
	});

	const named = (f: Field, v: string) => options[f].find((o) => o.id === v)?.label ?? v;
	function suggestions(field: string) {
		const key = field.toLowerCase();
		if (key === 'statuscategory') return ['To Do', 'In Progress', 'Done'].map((id) => ({ id, label: id }));
		if (!Object.hasOwn(options, key)) return [];
		return options[key as Field].filter((o) => !PERSON.includes(key as Field) || (o.id !== 'none' && o.id !== 'me'));
	}
	// the fields write their JQL into Search's text and read what is chosen back from it: the text is the one truth,
	// edited by hand or by a field
	const chosen = (f: Field) => editable ? valuesOf(q, f) : [];
	const mine = $derived(chosen('assignee').includes('me'));
	const any = $derived(fields.some(([f]) => chosen(f).length));

	function toggle(f: Field, v: string) {
		if (!editable) return;
		const now = chosen(f);
		onchange(withValues(q, f, now.includes(v) ? now.filter((x) => x !== v) : [...now, v]));
	}
	const clear = () => onchange(fields.reduce((t, [f]) => withValues(t, f, []), q));

	// Search's fields chosen before they wrote into its text: into it, once
	const old = Object.entries(criteria.get()).filter(([, v]) => v?.length) as Array<[Field, string[]]>;
	if (old.length) searchFor(old.reduce((t, [f, v]) => withValues(t, f, v), searched.get()), {});

	function show(f: Field, e: MouseEvent) {
		const owner = e.currentTarget as Element;
		open = open?.owner === owner ? null : { field: f, anchor: owner.getBoundingClientRect(), owner, first: chosen(f) };
	}
</script>

<div class="flex items-center gap-1.5 overflow-x-auto px-3 pb-2 md:flex-wrap">
	<button class="flex h-control shrink-0 items-center gap-1.5 rounded-md border px-2 text-control text-text-muted hover:bg-hover hover:text-text aria-expanded:bg-accent-tint aria-expanded:text-text"
		bind:this={trigger} aria-haspopup="dialog" aria-expanded={!!rules} onclick={() => rules ? (rules = null) : showRules()}>
		<ListTree class="size-icon-sm" />Rules
	</button>
	<button class="flex h-control shrink-0 items-center gap-1.5 rounded-md border px-2 text-control {mine ? 'bg-accent-tint text-text' : 'text-text-muted hover:bg-hover hover:text-text'}"
		aria-label="Assigned to me" aria-pressed={mine} disabled={!editable} onclick={() => toggle('assignee', 'me')}>
		<Avatar user={$me?.user ?? null} class="size-4 text-[0.4375rem]" />Me
	</button>
	{#each fields as [f, name] (f)}
		{@const values = chosen(f)}
		<button
			class="flex h-control max-w-64 shrink-0 items-center gap-1 rounded-md border px-2 text-control max-md:px-3 {values.length ? 'bg-accent-tint text-text' : 'text-text-muted hover:bg-hover hover:text-text'}"
			aria-label={name}
			disabled={!editable}
			onclick={(e) => show(f, e)}
		>
			<span class="truncate">{name}{values.length ? `: ${values.map((v) => named(f, v)).join(', ')}` : ''}</span>
			<ChevronDown class="size-3 shrink-0 text-text-faint" />
		</button>
		{#if values.length}
			<button class="grid size-control shrink-0 place-items-center rounded-md text-text-muted hover:bg-hover hover:text-text" aria-label="Remove {name} filter" onclick={() => onchange(withValues(q, f, []))}>
				<X class="size-icon-sm" />
			</button>
		{/if}
	{/each}
	{#if any}<button class="h-control shrink-0 rounded-md px-2 text-control text-text-faint hover:bg-hover hover:text-text" onclick={clear}>Clear</button>{/if}
</div>

{#if rules}
	<RuleBuilder {...rules} {q} {suggestions} {onchange} onclose={() => (rules = null)} />
{/if}

{#if open}
	{@const f = open.field}
	{@const first = open.first}
	<Picker
		anchor={open.anchor}
		owner={open.owner}
		options={[...first.filter((v) => !options[f].some((o) => o.id === v)).map((v) => option(v, v)), ...options[f]].toSorted((a, b) => Number(first.includes(b.id)) - Number(first.includes(a.id)))}
		current={chosen(f)}
		multi
		placeholder="{FIELDS.find(([x]) => x === f)?.[1]}…"
		create={f === 'labels' ? (q) => option(q, q, { label: q }) : undefined}
		onquery={PERSON.includes(f) ? searchPeople : f === 'team' ? findTeam : undefined}
		onpick={(v: Look) => toggle(f, v.id)}
		onclose={() => (open = null)}
	>
		{#snippet icon(v: Look)}
			{#if v.project}<ProjectIcon name={v.project.name} avatar={v.project.avatar} />
			{:else if v.cat}<StatusIcon cat={v.cat} />
			{:else if 'user' in v}<Avatar user={v.user ?? null} class="size-4 text-[0.4375rem]" />
			{:else if v.label}<span class="grid size-4 shrink-0 place-items-center"><span class="size-2 rounded-full" style:background={color(v.label)}></span></span>
			{:else if v.icon}<JiraIcon url={v.icon} title="" />
			<!-- a team in no issue: Jira gives its avatar only with one -->
			{:else if v.team}<UsersRound class="size-icon shrink-0 text-text-faint" />{/if}
		{/snippet}
	</Picker>
{/if}
