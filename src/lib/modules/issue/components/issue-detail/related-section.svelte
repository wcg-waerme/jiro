<script lang="ts">
	import type { Snippet } from 'svelte';
	import Plus from '@lucide/svelte/icons/plus';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';

	let { title, Icon, count, done, action, onadd, disabled = false, children }: {
		title: string;
		Icon: typeof Plus;
		count: number;
		done?: number;
		action: string;
		onadd: (event: MouseEvent) => void;
		disabled?: boolean;
		children: Snippet;
	} = $props();
	let collapsed = $state(false);
</script>

<section class="min-w-0 py-1" aria-label={title}>
	<div class="flex items-center justify-between gap-1">
		<h2 class="min-w-0 text-small font-medium">
			<button class="flex min-h-control max-w-full items-center gap-1.5 rounded-md enabled:hover:text-link disabled:cursor-default pointer-coarse:min-h-11"
				disabled={!count || disabled} aria-expanded={count ? !collapsed : undefined} onclick={() => (collapsed = !collapsed)}>
				<Icon class="size-icon-sm shrink-0 text-text-muted" />
				<span class="truncate">{title}</span>
				{#if count}
					<span class="font-normal text-text-muted tabular-nums">{done === undefined ? count : `${done}/${count}`}</span>
					{#if done !== undefined}
						<span class="h-1 w-12 overflow-hidden rounded-full bg-hover"><span class="block h-full bg-[var(--st-done)]" style:width="{(done / count) * 100}%"></span></span>
					{/if}
					<ChevronDown class="size-icon-sm shrink-0 text-text-muted {collapsed ? '-rotate-90' : ''}" />
				{/if}
			</button>
		</h2>
		<button class="flex min-h-control shrink-0 items-center gap-1 rounded-md px-2 text-small text-text-muted hover:bg-hover hover:text-text disabled:opacity-50 pointer-coarse:min-h-11"
			aria-label={action} title={action} {disabled} onclick={(e) => { collapsed = false; onadd(e); }}>
			<Plus class="size-icon-sm" />Add
		</button>
	</div>
	{#if !collapsed || !count}{@render children()}{/if}
</section>
