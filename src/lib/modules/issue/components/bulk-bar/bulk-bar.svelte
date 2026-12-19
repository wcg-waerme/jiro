<script lang="ts">
	import X from '@lucide/svelte/icons/x';
	import { assign, each } from '#lib/modules/issue/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import type { Prop } from '#lib/modules/issue/components/prop-picker/index.ts';

	let { keys, onclear, onprop, onsprint, onerror }: {
		keys: string[];
		onclear: () => void;
		onprop: (what: Prop) => void;
		onsprint?: (el: Element) => void;
		onerror: (e: unknown) => void;
	} = $props();

	const assignMe = () => each([...keys], (k) => assign(k, $me!.user)).then((failed) => failed && onerror(new Error(failed)));

	const btn = 'h-control pointer-coarse:min-h-11 shrink-0 rounded-inner px-2 text-control text-text-muted hover:bg-hover hover:text-text';
</script>

<div class="fixed bottom-[calc(1rem+var(--page-bottom)+var(--tab-bar))] left-[calc((100%+var(--safe-area-left)-var(--action-inset-right))/2)] z-30 flex max-w-[calc(100vw-2rem-var(--safe-area-left)-var(--action-inset-right))] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-lg border bg-card p-1 shadow-xl [scrollbar-width:none]" role="toolbar" aria-label="Selected issues">
	<span class="shrink-0 px-2 text-control text-text tabular-nums" aria-live="polite">{keys.length} selected</span>
	<button class={btn} data-bulk="status" onclick={() => onprop('status')}>Status</button>
	<button class={btn} data-bulk="assignee" onclick={() => onprop('assignee')}>Assignee</button>
	<button class={btn} data-bulk="priority" onclick={() => onprop('priority')}>Priority</button>
	<button class={btn} data-bulk="labels" onclick={() => onprop('labels')}>Labels</button>
	{#if onsprint}<button class={btn} onclick={(e) => onsprint?.(e.currentTarget)}>Sprint</button>{/if}
	{#if $me}<button class={btn} onclick={assignMe}>Assign to me</button>{/if}
	<!-- first on a phone: the bar scrolls sideways there, and its way out must not be off screen -->
	<button class="grid size-control pointer-coarse:size-11 shrink-0 place-items-center rounded-inner text-text-faint hover:bg-hover hover:text-text max-md:order-first" aria-label="Deselect all" title="Deselect all (Esc)" onclick={onclear}><X class="size-icon" /></button>
</div>
