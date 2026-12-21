<script lang="ts">
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import type { View } from '#lib/shared/jira/api.ts';
	import { symbols, type SymbolName, type TeamView } from '#lib/shared/jira/team-view.ts';
	import { updateTeamView } from '../../model/team-views.ts';
	import { teamIcons } from './team-icons.ts';

	let { view, initial, anchor, onclose }: { view: View; initial?: TeamView; anchor: Box; onclose: () => void } = $props();
	let choice = $state<SymbolName>();
	let busy = $state(false);
	let error = $state('');
	const symbol = $derived(choice ?? initial?.symbol ?? 'People');

	async function save(icon: SymbolName | null) {
		if (busy) return;
		busy = true;
		try {
			await updateTeamView(view.id, initial?.revision ?? null, icon);
			onclose();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<Popover {anchor} label="Team view" class="w-80" {onclose}>
	<div class="flex flex-col gap-3 p-3">
		<h2 class="truncate font-medium">{view.name}</h2>
		<p class="text-small text-text-muted">Show in Views for everyone with Jira access to this shared view. Jira permissions and personal favorites stay unchanged.</p>
		<div class="grid grid-cols-6 gap-1">
			{#each symbols as name}
				{@const Icon = teamIcons[name]}
				<button class="grid min-h-11 place-items-center rounded-lg hover:bg-hover aria-pressed:bg-selected" aria-label={name} aria-pressed={name === symbol} disabled={busy} onclick={() => choice = name}>
					<Icon class="size-icon" />
				</button>
			{/each}
		</div>
		{#if error}<p role="alert" class="text-small text-danger">{error}</p>{/if}
		<div class="flex items-center justify-between gap-2 text-small">
			{#if initial}
				<button class="min-h-10 text-danger" disabled={busy} onclick={() => save(null)}>Remove from team</button>
			{:else}
				<button class="min-h-10 text-text-muted" disabled={busy} onclick={onclose}>Cancel</button>
			{/if}
			<button class="min-h-10 rounded-lg bg-accent px-3 text-on-accent disabled:opacity-50" disabled={busy} onclick={() => save(symbol)}>{initial ? 'Save icon' : 'Add to team'}</button>
		</div>
	</div>
</Popover>
