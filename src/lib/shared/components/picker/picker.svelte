<script lang="ts" generics="T">
	import Check from '@lucide/svelte/icons/check';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import type { Snippet } from 'svelte';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';

	let {
		anchor,
		owner,
		options,
		current,
		multi = false,
		placeholder,
		empty = 'No results',
		level,
		icon,
		trail,
		create,
		onquery,
		onpick,
		onback,
		onclose
	}: {
		anchor: Box;
		/** The element that opened it: a press there is left to its own click, which toggles the picker. */
		owner?: Element;
		options: Array<{ id: string; label: string; value: T }>;
		/** The checked option, or with `multi` the checked ones. */
		current?: string | string[];
		/** Picking toggles and keeps it open. */
		multi?: boolean;
		placeholder: string;
		empty?: string;
		/** A menu's level, where one picker walks several: a new one starts the query and the highlight over. */
		level?: unknown;
		icon?: Snippet<[T]>;
		/** Shown at an option's end, before its number: a submenu's arrow. */
		trail?: Snippet<[T]>;
		/** An option for what was typed when no option is called that: a new label. */
		create?: (query: string) => { id: string; label: string; value: T };
		/** Told what is typed: the owner may answer with other options (a search of people). */
		onquery?: (query: string) => void;
		onpick: (value: T) => void;
		/** A submenu's way up: a back button, and Backspace in an empty field. */
		onback?: () => void;
		onclose: () => void;
	} = $props();

	let field = $state<HTMLInputElement>();
	let popover = $state<{ close: () => void }>();
	let query = $state('');
	let active = $state(0);
	$effect(() => {
		void level;
		query = '';
		active = 0;
	});
	// a touch screen picks with a tap: no highlight following the finger, no digits to press, and a field to type in
	// only where there is something to look for (many options, a search of Jira's, a new label)
	const touch = matchMedia('(pointer: coarse)').matches;
	const typed = $derived(!touch || options.length > 8 || !!create || !!onquery || !!query);
	const shown = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const found = options.filter((o) => o.label.toLowerCase().includes(q));
		if (!q || !create || options.some((o) => o.label.toLowerCase() === q)) return found;
		const added = create(query.trim());
		// A catalog label can include the name and key, while a typed key has the very same ID.
		const existing = options.find((o) => o.id === added.id);
		return existing && found.includes(existing) ? found : [...found, existing ?? added];
	});

	// typing at once with a keyboard; a touch screen's keyboard would cover the options
	$effect(() => {
		if (!touch) field?.focus();
	});

	const checked = (id: string) => (Array.isArray(current) ? current.includes(id) : current === id);

	function pick(o: { value: T } | undefined) {
		if (!o) return;
		onpick(o.value);
		if (!multi) popover?.close();
	}

	// Numbers belong to a typed query or a new value (for example a sprint ID).
	const shortcuts = $derived(!touch && !create && !query);
	function keydown(e: KeyboardEvent) {
		if (e.metaKey || e.ctrlKey) return;
		if (shortcuts && /^[1-9]$/.test(e.key) && shown[Number(e.key) - 1]) pick(shown[Number(e.key) - 1]);
		else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length);
		else if (e.key === 'Enter') pick(shown[active]);
		else if (e.key === 'Escape') popover?.close();
		else if (e.key === 'Backspace' && !query && onback) onback();
		else return;
		e.preventDefault();
		e.stopPropagation();
	}
</script>

<Popover bind:this={popover} {anchor} {owner} label={placeholder} class="w-60" {head} {onclose}>
	<div class="flex max-h-72 flex-col overflow-y-auto p-1 max-md:max-h-none max-md:overflow-visible max-md:p-0" role="listbox">
		<!-- a click keeps the focus in the field: typing and Esc go on working after a pick -->
		{#each shown as o, i (o.id)}
			<button
				class="flex h-row shrink-0 items-center gap-2.5 rounded-inner px-2 text-left max-md:px-3 {i === active && !touch ? 'bg-hover' : ''}"
				role="option"
				aria-selected={checked(o.id)}
				tabindex="-1"
				onpointermove={() => (active = i)}
				onmousedown={(e) => e.preventDefault()}
				onclick={() => pick(o)}
			>
				{@render icon?.(o.value)}
				<span class="flex-1 truncate">{o.label}</span>
				{#if checked(o.id)}<Check class="size-icon-sm text-text-muted" />{/if}
				{@render trail?.(o.value)}
				{#if i < 9 && shortcuts}<span class="w-3 text-right text-small text-text-faint tabular-nums">{i + 1}</span>{/if}
			</button>
		{:else}
			<p class="px-2 py-1.5 text-text-faint max-md:px-3" role="status">{empty}</p>
		{/each}
	</div>
</Popover>

{#snippet head()}
	<div class="flex items-center border-b max-md:-mx-2 max-md:border-0">
		{#if onback}<button class="ml-1.5 grid size-6 shrink-0 place-items-center rounded text-text-faint hover:bg-hover hover:text-text max-md:ml-0 max-md:size-control" aria-label="Back" title="Back (⌫)" onclick={onback}><ChevronLeft class="size-icon" /></button>{/if}
		{#if typed}
			<input bind:this={field} class="h-9 min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-faint max-md:h-control max-md:rounded-md max-md:bg-hover {onback ? 'px-1.5' : 'px-3'} max-md:px-3" {placeholder} bind:value={query} oninput={() => ((active = 0), onquery?.(query))} onkeydown={keydown} aria-label={placeholder} />
		{:else}
			<!-- nothing to type: the placeholder is the sheet's title -->
			<h2 class="flex h-control min-w-0 flex-1 items-center truncate px-3 font-semibold text-text {onback ? 'pl-0' : ''}">{placeholder.replace(/…$/, '')}</h2>
		{/if}
	</div>
{/snippet}
