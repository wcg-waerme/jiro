<script lang="ts" module>
	export type Prop = 'status' | 'assignee' | 'priority' | 'labels';
</script>

<script lang="ts">
	import { untrack } from 'svelte';
	import { assign, each, editable, issues, moveAllToStatus, people, prioritize, searchPeople, setLabels, transitionsOf } from '#lib/modules/issue/model/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { Status, User } from '#lib/shared/jira/api.ts';
	import type { Opt } from '#lib/shared/jira/fields.ts';

	// one property of one issue or several (a row's, the marked rows'): a picker, and the change made to each
	let { what, keys, anchor, owner, onclose, onerror }: { what: Prop; keys: string[]; anchor: Box; owner?: Element; onclose: () => void; onerror: (e: unknown) => void } = $props();

	const all = $derived(keys.map((k) => $issues[k]).filter(Boolean));
	/** What they all have, checked in the picker; nothing where they differ. */
	const same = <T,>(f: (i: (typeof all)[number]) => T) => (all.length && all.every((i) => f(i) === f(all[0])) ? f(all[0]) : undefined);

	let statuses = $state<Status[] | null>(null);
	let priorities = $state<Opt[]>([]);
	// once per what and which issues: not again on each change to them (`untrack`)
	$effect(() => {
		const first = untrack(() => all[0]);
		if (what === 'status') {
			// the statuses any of them can go to: their transitions, fetched for those never opened
			const found = new Map<string, Status>();
			each([...keys], async (k) => (await transitionsOf(k)).forEach((t) => found.set(t.to.name, t.to))).then(() => (statuses = [...found.values()]));
		}
		if (what === 'priority' && first) editable(first).then((e) => (priorities = e.priority?.options ?? []), onerror);
	});

	/** Does it to each; one notice of what Jira refused. */
	const report = (failed: string) => {
		if (failed) onerror(new Error(failed));
	};
	const run = (fn: (key: string) => Promise<unknown>) => each([...keys], fn).then(report, onerror);

	// a label is on when every one of them has it
	const labels = $derived([...new Set(Object.values($issues).flatMap((i) => i.labels))].sort());
	const common = $derived(labels.filter((l) => all.every((i) => i.labels.includes(l))));
	function toggleLabel(l: string) {
		const on = common.includes(l);
		run((k) => {
			const now = $issues[k].labels;
			return on ? setLabels(k, now.filter((x) => x !== l)) : now.includes(l) ? Promise.resolve() : setLabels(k, [...now, l]);
		});
	}
	const many = $derived(keys.length > 1 ? ` ${keys.length} issues` : '');
</script>

{#if what === 'status'}
	<Picker
		{anchor}
		{owner}
		current={same((i) => i.status.id)}
		options={(statuses ?? []).map((s) => ({ id: s.id, label: s.name, value: s }))}
		placeholder={statuses ? `Move${many} to…` : 'Loading statuses…'}
		onpick={(s: Status) => moveAllToStatus([...keys], s.name).then(report, onerror)}
		{onclose}
	>
		{#snippet icon(s: Status)}<StatusIcon cat={s.cat} name={s.name} />{/snippet}
	</Picker>
{:else if what === 'assignee'}
	<Picker
		{anchor}
		{owner}
		current={same((i) => i.assignee?.id ?? '-')}
		options={[{ id: '-', label: 'No assignee', value: null as User | null }, ...$people.map((u) => ({ id: u.id, label: u.name, value: u as User | null }))]}
		placeholder="Assign{many} to…"
		onquery={searchPeople}
		onpick={(u: User | null) => run((k) => ($issues[k]?.assignee?.id === u?.id ? Promise.resolve() : assign(k, u)))}
		{onclose}
	>
		{#snippet icon(u: User | null)}<Avatar user={u} />{/snippet}
	</Picker>
{:else if what === 'priority'}
	<Picker
		{anchor}
		{owner}
		current={priorities.find((p) => p.name === same((i) => i.priority))?.id}
		options={priorities.map((p) => ({ id: p.id, label: p.name, value: p }))}
		placeholder="Priority{many ? ` of${many}` : ''}…"
		onpick={(p: Opt) => run((k) => ($issues[k]?.priority === p.name ? Promise.resolve() : prioritize(k, p)))}
		{onclose}
	>
		{#snippet icon(p: Opt)}<JiraIcon url={p.icon} title="" />{/snippet}
	</Picker>
{:else}
	<Picker
		{anchor}
		{owner}
		multi
		current={common}
		options={labels.map((l) => ({ id: l, label: l, value: l }))}
		placeholder="Add or remove labels…"
		create={(q) => ({ id: q, label: `Add “${q.replace(/\s+/g, '-')}”`, value: q.replace(/\s+/g, '-') })}
		onpick={toggleLabel}
		{onclose}
	/>
{/if}
