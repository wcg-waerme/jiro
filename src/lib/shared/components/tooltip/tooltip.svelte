<script lang="ts">
	// One tooltip for the whole app, quicker than the browser's: an element's `title` (or `data-tip`), or the full text of a
	// `.truncate` that is cut short. Mouse only: a tap shows nothing.
	import { Popup } from '#lib/shared/components/popup/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';

	// placed by CSS anchor positioning: under the element, above when the window ends first
	let tip = $state<{ text: string; box: Box } | null>(null);
	let at: Element | null = null;
	let timer: ReturnType<typeof setTimeout> | undefined;

	/** The nearest element under the pointer with something to say, and what; none under one with a card of its own
	 *  (`data-card`), which would show both. */
	function find(t: Element | null): [Element, string] | null {
		for (let n = t; n && n !== document.body; n = n.parentElement) {
			if (n.hasAttribute('data-card')) return null;
			const title = n.getAttribute('title');
			if (title) {
				// moved aside, so the browser's own tooltip doesn't show as well; an icon button keeps it as its name
				if (!n.hasAttribute('aria-label') && !n.textContent?.trim()) n.setAttribute('aria-label', title);
				n.setAttribute('data-tip', title);
				n.removeAttribute('title');
			}
			const said = n.getAttribute('data-tip');
			if (said) return [n, said];
			if (n.classList.contains('truncate') && n.scrollWidth > n.clientWidth) return [n, (n instanceof HTMLElement ? n.innerText : n.textContent ?? '').trim()];
		}
		return null;
	}

	function hide() {
		clearTimeout(timer);
		tip = null;
		at = null;
	}

	function over(e: PointerEvent) {
		if (e.pointerType !== 'mouse') return;
		const found = find(e.target as Element);
		if (found?.[0] === at) return;
		const shown = !!tip;
		hide();
		if (!found) return;
		const [el, text] = found;
		at = el;
		// one tooltip already up: the next one at once, as in a menu bar
		const wait = shown ? 0 : 400;
		timer = setTimeout(() => {
			tip = { text, box: el.getBoundingClientRect() };
		}, wait);
	}
</script>

<svelte:document onpointerover={over} onpointerdown={hide} onkeydown={hide} onscrollcapture={hide} />

{#if tip}
	<Popup anchor={tip.box} tip class="pointer-events-none z-[100] max-w-60 rounded-md border bg-card px-2 py-1 text-small break-words text-text shadow-lg" role="tooltip">
		{tip.text}
	</Popup>
{/if}
