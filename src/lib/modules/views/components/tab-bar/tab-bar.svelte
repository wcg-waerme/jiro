<script lang="ts">
	import Inbox from '@lucide/svelte/icons/inbox';
	import CircleUser from '@lucide/svelte/icons/circle-user';
	import Clock from '@lucide/svelte/icons/clock';
	import Search from '@lucide/svelte/icons/search';
	import SquarePen from '@lucide/svelte/icons/square-pen';
	import { fillInbox, INBOX, sync, unreadInbox } from '#lib/modules/views/model/index.ts';
	import { InboxList } from '#lib/modules/views/components/inbox-list/index.ts';
	import { Sheet } from '#lib/shared/components/sheet/index.ts';

	// a phone's way around, as Linear's iOS tab bar: the views used every day, Inbox in a sheet, New issue apart.
	// The rest (filters, boards, projects) stays in the menu
	let { current, onpick, onissue, onnew }: { current: string; onpick: (id: string) => void; /** An issue picked in Inbox. */ onissue: (key: string) => void; onnew: () => void } = $props();

	let inbox = $state(false);
	function openInbox() {
		inbox = true;
		sync(INBOX, true).then(fillInbox);
	}
	const TABS = [
		{ id: 'inbox', label: 'Inbox', icon: Inbox },
		{ id: 'mine', label: 'My issues', icon: CircleUser },
		{ id: 'recent', label: 'Recently updated', icon: Clock },
		{ id: 'search', label: 'Search', icon: Search }
	];
	const pick = (i: number) => (i ? onpick(TABS[i].id) : openInbox());
	const tab = 'relative grid h-full flex-1 place-items-center rounded-full';

	// The thumb, as fmc's dock: a lit copy of the row (.lit) clipped to one cell, the clip sliding on the spring. A finger
	// drags it along the bar. Inbox is a sheet, not a page: dropped there, the thumb springs back
	let bar = $state<HTMLElement>();
	/** A drag in progress: the thumb as a fractional tab index. */
	let dragAt = $state<number | null>(null);
	const activeAt = $derived(TABS.findIndex((t, i) => i && t.id === current));
	const thumbAt = $derived(dragAt ?? activeAt);

	let start: { position: number; vertical: boolean; id: number } | null = null;
	let dragged = false;
	function down(e: PointerEvent) {
		const vertical = getComputedStyle(bar!).flexDirection === 'column';
		start = { position: vertical ? e.clientY : e.clientX, vertical, id: e.pointerId };
	}
	function move(e: PointerEvent) {
		if (!start || e.pointerId !== start.id) return;
		const { vertical } = start;
		const pos = vertical ? e.clientY : e.clientX;
		if (dragAt === null) {
			if (Math.abs(pos - start.position) < 8) return;
			bar?.setPointerCapture(start.id);
		}
		const r = bar!.getBoundingClientRect();
		const pad = parseFloat(getComputedStyle(bar!).paddingLeft);
		const cell = ((vertical ? r.height : r.width) - 2 * pad) / TABS.length;
		dragAt = Math.min(TABS.length - 1, Math.max(0, (pos - (vertical ? r.top : r.left) - pad) / cell - 0.5));
	}
	function up() {
		const to = dragAt === null ? null : Math.round(dragAt);
		start = null;
		dragAt = null;
		if (to === null) return;
		if (to !== activeAt) pick(to);
		// the click the browser makes of the drag itself must not land on a tab
		dragged = true;
		setTimeout(() => (dragged = false));
	}
</script>

<!-- floats over the list, clear of the home indicator; the list pads its end by --tab-bar -->
<nav class="absolute inset-x-4 bottom-[max(0.75rem,calc(var(--page-bottom)-0.5rem))] z-[5] flex items-center gap-3" aria-label="Tabs">
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		bind:this={bar}
		class="track glass relative flex h-[calc(var(--h-control)+1rem)] flex-1 touch-pan-y items-center rounded-full p-1 select-none"
		class:dragging={dragAt !== null}
		style:--n={TABS.length}
		style:--i={Math.max(thumbAt, 0)}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={() => ((start = null), (dragAt = null))}
		onclickcapture={(e) => dragged && (e.preventDefault(), e.stopPropagation())}
	>
		{#each TABS as t, i (t.id)}
			<button class="{tab} text-text-muted" aria-label={t.label} aria-current={i === activeAt ? 'page' : undefined} onclick={() => pick(i)}>
				<t.icon class="size-icon" />
				{#if !i && $unreadInbox.length}<span class="absolute top-2 left-[calc(50%+0.375rem)] size-2 rounded-full bg-accent ring-2 ring-raised"></span>{/if}
			</button>
		{/each}
		<div class="lit absolute inset-0 flex rounded-full bg-selected p-1 text-text" class:opacity-0={thumbAt < 0} aria-hidden="true">
			{#each TABS as t (t.id)}<span class="{tab} pointer-events-none"><t.icon class="size-icon" /></span>{/each}
		</div>
	</div>
	<button class="glass grid size-[calc(var(--h-control)+1rem)] shrink-0 place-items-center rounded-full text-text" aria-label="New issue" onclick={onnew}><SquarePen class="size-icon" /></button>
</nav>

<Sheet open={inbox} onclose={() => (inbox = false)}>
	<InboxList selected={null} onselect={(k) => ((inbox = false), onissue(k))} />
</Sheet>

<style>
	/* --i is the cell (fractional under a finger), --n how many: moving the clip is the whole animation, the lit icons
	   stay put and the mask slides over them */
	.lit {
		--pad: 0.25rem;
		--cell: calc((100% - 2 * var(--pad)) / var(--n));
		pointer-events: none;
		clip-path: inset(var(--pad) calc(var(--pad) + (var(--n) - 1 - var(--i)) * var(--cell)) var(--pad) calc(var(--pad) + var(--i) * var(--cell)) round 625rem);
		transition:
			clip-path var(--spring-transition),
			opacity 0.2s ease;
	}
	@container style(--tabs-direction: column) {
		nav {
			left: auto;
			right: 0;
			width: var(--action-inset-right);
			flex-direction: column;
			gap: 0.5rem;
		}
		.track, .lit {
			flex-direction: column;
			touch-action: pan-x;
		}
		.track {
			flex: none;
			width: min(3.25rem, calc(100% - 0.5rem));
			height: clamp(11.5rem, 36vh, 15rem);
		}
		.track > button, .lit > span {
			width: 100%;
			height: auto;
		}
		nav > button {
			width: min(3.25rem, calc(100% - 0.5rem));
			height: auto;
			aspect-ratio: 1;
		}
		.lit {
			clip-path: inset(calc(var(--pad) + var(--i) * var(--cell)) var(--pad) calc(var(--pad) + (var(--n) - 1 - var(--i)) * var(--cell)) var(--pad) round 625rem);
		}
	}
	/* under the finger the thumb follows at once */
	.dragging .lit {
		transition: none;
	}
</style>
