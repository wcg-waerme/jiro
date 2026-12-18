<script lang="ts">
	import ListTree from '@lucide/svelte/icons/list-tree';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import Folder from '@lucide/svelte/icons/folder';
	import Shapes from '@lucide/svelte/icons/shapes';
	import SignalHigh from '@lucide/svelte/icons/signal-high';
	import Tag from '@lucide/svelte/icons/tag';
	import UserCheck from '@lucide/svelte/icons/user-check';
	import UserIcon from '@lucide/svelte/icons/user';
	import UserPen from '@lucide/svelte/icons/user-pen';
	import Users from '@lucide/svelte/icons/users';
	import X from '@lucide/svelte/icons/x';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { me } from '#lib/modules/session/model/session.model.ts';
	import { choose, setFacets } from '#lib/modules/views/model/display.model.ts';
	import { teamField } from '#lib/modules/views/model/views.model.ts';
	import { choices } from '#lib/modules/issue/model/issue.model.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { color, type Box } from '#lib/shared/helpers/ui.ts';
	import type { Cat, Issue, User } from '#lib/shared/jira/api.ts';

	// Filter, Linear's way: the kinds first (Assignee, Status, Priority, Type, Labels, Team, Project, Reporter, Reviewer), each opening its values; typing at the top
	// searches every value at once ("Ann", "In Review")
	let {
		anchor,
		owner,
		view,
		all,
		persons,
		chosen,
		facets,
		onrules,
		onclose
	}: {
		anchor: Box;
		owner: Element;
		/** The view's id. */
		view: string;
		/** The view's issues, before the filter. */
		all: Issue[];
		persons: Array<{ id: string; user: User | null; count: number }>;
		chosen: string[];
		facets: string[];
		onrules?: () => void;
		onclose: () => void;
	} = $props();

	type Kind = 'person' | 's' | 't' | 'l' | 'm' | 'y' | 'j' | 'r' | 'v';
	/** An entry: clear all, a kind to open, a person, or a facet (a status, priority, type, label, team, project, reporter or reviewer). */
	type F = { kind: 'rules' } | { kind: 'clear' } | { kind: 'open'; to: Kind } | { kind: 'person'; id: string; user: User | null } | { kind: 'facet'; id: string; cat?: Cat; icon?: string; name?: string; user?: User };
	type Option = { id: string; label: string; value: F };

	const KINDS: Array<[Kind, string]> = [
		['person', 'Assignee'],
		['s', 'Status'],
		['y', 'Priority'],
		['t', 'Type'],
		['l', 'Labels'],
		['m', 'Team'],
		['j', 'Project'],
		['r', 'Reporter'],
		['v', 'Reviewer']
	];

	/** The kind open, or null for the kinds. */
	let open = $state<Kind | null>(null);
	let query = $state('');

	/** Each value of `of(issue)` with how many issues have it, in first-seen order. */
	function tally<K>(of: (i: Issue) => K[]) {
		const n = new Map<K, number>();
		for (const i of all) for (const k of of(i)) n.set(k, (n.get(k) ?? 0) + 1);
		return [...n];
	}
	const facet = (id: string, label: string, n: number, extra: { cat?: Cat; icon?: string; name?: string; user?: User } = {}): Option => ({ id, label: `${label} · ${n}`, value: { kind: 'facet', id, ...extra } });

	const CATS = ['new', 'indeterminate', 'done'];
	const cats = $derived(new Map(all.map((i) => [i.status.name, i.status.cat])));
	const typeIcons = $derived(new Map(all.map((i) => [i.type, i.typeIcon])));
	const priorityIcons = $derived(new Map(all.map((i) => [i.priority, i.priorityIcon])));
	const projectsOf = $derived(new Map(all.map((i) => [i.project.key, i.project])));
	// reporters and reviewers, by id
	const users = $derived(new Map(all.flatMap((i) => [i.reporter, ...(i.reviewers ?? [])].flatMap((u) => (u ? [[u.id, u] as const] : [])))));
	const who = (k: 'r' | 'v', id: string, n: number) => facet(`${k}:${id}`, `${users.get(id)!.name}${id === $me?.user.id ? ' (me)' : ''}`, n, { user: users.get(id) });
	// a team's avatar, as its picker last had it
	const teamIcons = $derived(new Map(($teamField ? ($choices[$teamField] ?? []) : []).map((t) => [t.name, t.icon])));
	const values = $derived<Record<Kind, Option[]>>({
		person: persons.map((p) => ({ id: `p:${p.id}`, label: `${p.user?.name ?? 'Unassigned'}${p.id === $me?.user.id ? ' (me)' : ''} · ${p.count}`, value: { kind: 'person', id: p.id, user: p.user } })),
		// by category, as a workflow runs: to do, in progress, done
		s: tally((i) => [i.status.name])
			.sort(([a], [b]) => CATS.indexOf(cats.get(a)!) - CATS.indexOf(cats.get(b)!))
			.map(([s, n]) => facet(`s:${s}`, s, n, { cat: cats.get(s) })),
		t: tally((i) => [i.type]).map(([t, n]) => facet(`t:${t}`, t, n, { icon: typeIcons.get(t) })),
		l: tally((i) => i.labels)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([l, n]) => facet(`l:${l}`, l, n)),
		m: tally((i) => (i.team ? [i.team] : [])).map(([t, n]) => facet(`m:${t}`, t, n, { icon: teamIcons.get(t) })),
		y: tally((i) => (i.priority ? [i.priority] : [])).map(([p, n]) => facet(`y:${p}`, p, n, { icon: priorityIcons.get(p) })),
		j: tally((i) => [i.project.key]).map(([k, n]) => facet(`j:${k}`, projectsOf.get(k)!.name, n, { name: projectsOf.get(k)!.name, icon: projectsOf.get(k)!.avatar })),
		r: tally((i) => (i.reporter ? [i.reporter.id] : [])).map(([id, n]) => who('r', id, n)),
		v: tally((i) => (i.reviewers ?? []).map((u) => u.id)).map(([id, n]) => who('v', id, n))
	});
	const picked = (k: Kind) => (k === 'person' ? chosen.length : facets.filter((f) => f.startsWith(`${k}:`)).length);

	const options = $derived.by((): Option[] => {
		if (open) return values[open];
		// a kind with something to choose between: the one project of a project's view is no filter
		const kinds = KINDS.filter(([k]) => values[k].length > (k === 'j' ? 1 : 0)).map(([k, name]): Option => ({ id: `k:${k}`, label: picked(k) ? `${name} · ${picked(k)} selected` : name, value: { kind: 'open', to: k } }));
		const clear: Option[] = chosen.length + facets.length ? [{ id: '*', label: 'Clear filters', value: { kind: 'clear' } }] : [];
		// typed at the top: the kinds and every value, the picker keeps the ones that match
		const self = values.person.find((v) => v.id === `p:${$me?.user.id}`);
		const shortcut = self && !chosen.includes($me!.user.id) ? [{ ...self, label: 'Assigned to me' }] : [];
		const rules: Option[] = onrules ? [{ id: 'rules', label: 'Refine with rules in Search', value: { kind: 'rules' } }] : [];
		return query.trim() ? [...rules, ...kinds, ...KINDS.flatMap(([k]) => values[k])] : [...clear, ...kinds, ...shortcut, ...rules];
	});

	function go(to: Kind | null) {
		open = to;
		query = '';
	}

	function pick(f: F) {
		if (f.kind === 'rules') onrules?.();
		else if (f.kind === 'open') go(f.to);
		else if (f.kind === 'clear') {
			choose(view, []);
			setFacets(view, []);
		} else if (f.kind === 'person') choose(view, chosen.includes(f.id) ? chosen.filter((id) => id !== f.id) : [...chosen, f.id]);
		else setFacets(view, facets.includes(f.id) ? facets.filter((x) => x !== f.id) : [...facets, f.id]);
	}
</script>

<!-- one picker for every level: a phone's sheet stays up from one to the next -->
<Picker
	{anchor}
	{owner}
	multi
	level={open}
	{options}
	current={[...chosen.map((id) => `p:${id}`), ...facets]}
	placeholder={open ? `${KINDS.find(([k]) => k === open)![1]}…` : 'Filter…'}
	onquery={(q) => (query = q)}
	onpick={pick}
	onback={open ? () => go(null) : undefined}
	{onclose}
>
	{#snippet icon(f: F)}
		{#if f.kind === 'rules'}<ListTree class="size-icon text-text-muted" />
		{:else if f.kind === 'clear'}<X class="size-4 text-text-muted" />
		{:else if f.kind === 'open'}
			{@const Icon = { person: UserIcon, s: CircleDashed, t: Shapes, l: Tag, m: Users, y: SignalHigh, j: Folder, r: UserPen, v: UserCheck }[f.to]}
			<Icon class="size-icon text-text-muted" />
		{:else if f.kind === 'person'}<Avatar user={f.user} />
		{:else if f.cat}<StatusIcon cat={f.cat} />
		{:else if f.user}<Avatar user={f.user} />
		{:else if f.id.startsWith('j:')}<span class="grid size-4 place-items-center"><ProjectIcon name={f.name ?? ''} avatar={f.icon} /></span>
		{:else if f.id.startsWith('t:') || f.id.startsWith('y:')}<span class="grid size-4 place-items-center"><JiraIcon url={f.icon} title="" /></span>
		{:else if f.id.startsWith('m:')}<span class="grid size-4 place-items-center">{#if f.icon}<JiraIcon url={f.icon} title="" />{:else}<Users class="size-icon-sm text-text-muted" />{/if}</span>
		{:else}<span class="grid size-4 place-items-center"><span class="size-2 rounded-full" style:background={color(f.id.slice(2))}></span></span>{/if}
	{/snippet}
	{#snippet trail(f: F)}
		{#if f.kind === 'open'}<ChevronRight class="size-icon-sm text-text-faint" />{/if}
	{/snippet}
</Picker>
