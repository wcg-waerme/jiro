<script lang="ts">
	import { BulkBar } from '#lib/modules/issue/components/bulk-bar/index.ts';
	import { IssueMenu } from '#lib/modules/issue/components/issue-menu/index.ts';
	import { PropPicker } from '#lib/modules/issue/components/prop-picker/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { type Sprint, type Transition } from '#lib/shared/jira/api.ts';
	import { issues, transition } from '#lib/modules/issue/model/index.ts';
	import type { IssueView } from './issue-view.svelte.ts';
	import type { RowSelection } from './row-selection.svelte.ts';
	import type { IssueNavigation } from './issue-navigation.svelte.ts';
	import type { RowActions } from './row-actions.svelte.ts';

	let { data, edits, rows, navigation, narrow, inbox, menuPage, report }: {
		data: IssueView;
		edits: RowActions;
		rows: RowSelection;
		navigation: IssueNavigation;
		narrow: boolean;
		inbox: boolean;
		menuPage: boolean;
		report: (e: unknown) => void;
	} = $props();

	const { key, boardSprints } = $derived(data);
	const { moving, canMoveSprint, rowProp, menu, picker } = $derived(edits);
	const marked = $derived(rows.marked);
</script>

{#if moving && canMoveSprint}
	{@const m = moving}
	{@const currentSprint = $issues[m.keys[0]]?.sprint?.id}
	<Picker
		anchor={m.anchor}
		owner={m.owner}
		current={m.keys.every((k) => $issues[k]?.sprint?.id === currentSprint) ? String(currentSprint ?? 'backlog') : undefined}
		options={[{ id: 'backlog', label: 'Backlog', value: null as Sprint | null }, ...boardSprints.map((s) => ({ id: String(s.id), label: s.name, value: s as Sprint | null }))]}
		placeholder="Move {m.keys.length === 1 ? m.keys[0] : `${m.keys.length} issues`} to…"
		onpick={(to: Sprint | null) => edits.moveSprint(m.keys, to)}
		onclose={() => edits.closeSprint()}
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
		onclose={() => edits.closeStatus()}
	>
		{#snippet icon(t: Transition)}<StatusIcon cat={t.to.cat} name={t.to.name} />{/snippet}
	</Picker>
{/if}

{#if rowProp}
	<PropPicker what={rowProp.what} keys={rowProp.keys} anchor={rowProp.anchor} owner={rowProp.owner} onclose={() => edits.closeProp()} onerror={report} />
{/if}

{#if menu}
	{@const m = menu}
	{@const keys = edits.targetsOf(m.issue.key)}
	<IssueMenu
		anchor={m.anchor}
		owner={m.owner}
		issue={m.issue}
		onopen={navigation.openIssue}
		onlook={narrow ? undefined : (k) => (rows.peek = k)}
		onmark={key ? undefined : rows.mark}
		marked={marked.includes(m.issue.key)}
		keys={keys}
		onsprint={canMoveSprint ? () => edits.pickSprint(m.owner, keys, m.anchor) : undefined}
		onstatus={() => keys.length > 1 ? edits.showProp(m.owner, keys, 'status', m.anchor) : edits.pickStatus(m.owner, m.issue, m.anchor)}
		oncopy={edits.copy}
		onerror={report}
		onclose={() => edits.closeMenu()}
	/>
{/if}

{#if marked.length && !key && !menuPage && !inbox}
	<BulkBar keys={marked} onclear={rows.clearSelection} onprop={edits.bulkProp} onsprint={canMoveSprint ? (el) => edits.pickSprint(el, marked) : undefined} onerror={report} />
{/if}
