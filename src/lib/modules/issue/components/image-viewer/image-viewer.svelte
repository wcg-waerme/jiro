<script lang="ts">
	import { tick } from 'svelte';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Download from '@lucide/svelte/icons/download';
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import X from '@lucide/svelte/icons/x';

	let {
		images,
		index = $bindable(),
		from,
		onclose
	}: {
		images: { src: string; name: string; thumbnail?: string }[];
		index: number;
		/** Where the clicked image was on the page: the viewer grows out of it, and shrinks back into it on closing. */
		from?: DOMRect;
		onclose: () => void;
	} = $props();

	let dialog: HTMLDialogElement;
	// fitted to the screen, or at its own size (a click toggles), scrolled
	let zoomed = $state(false);
	let scroller: HTMLDivElement;
	/** At its own size, the point clicked staying under the pointer (scrolled from the top left, it jumped away). */
	async function zoom(e: MouseEvent) {
		if (ready !== img.src) return;
		const el = e.currentTarget as HTMLImageElement;
		const r = el.getBoundingClientRect();
		zoomed = !zoomed;
		if (!zoomed) return;
		await tick();
		const s = scroller.getBoundingClientRect();
		scroller.scrollLeft = ((e.clientX - r.left) / r.width) * el.offsetWidth - (e.clientX - s.left);
		scroller.scrollTop = ((e.clientY - r.top) / r.height) * el.offsetHeight - (e.clientY - s.top);
	}
	const img = $derived(images[index]);
	let retry = $state('');
	const source = $derived(img.src + retry);
	const many = $derived(images.length > 1);

	// a modal <dialog>, its own dimmed and blurred background as tall as the screen (100vh: the top layer is fixed, which
	// the home-screen app cuts short, ::backdrop with it); focused itself, not its first button (a ring on Download). Esc closes it, focus stays inside, the page's own keys wait (they skip while a dialog is open)
	$effect(() => {
		dialog.showModal();
		if (motion) dialog.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN, easing: EASE });
	});

	// the image grows out of the one clicked and shrinks back into it; only a fade while another one is shown
	const OPEN = 280;
	const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
	const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
	const start = index;
	let shown: HTMLImageElement | undefined;
	// the transform that puts the image over the clicked one: centre on centre, as wide or tall as it
	function over(el: HTMLImageElement) {
		const to = el.getBoundingClientRect();
		const s = Math.max(from!.width / to.width, from!.height / to.height);
		return `translate(${from!.x + from!.width / 2 - (to.x + to.width / 2)}px, ${from!.y + from!.height / 2 - (to.y + to.height / 2)}px) scale(${s})`;
	}
	function loaded(el: HTMLImageElement) {
		if (!el.isConnected || el.src !== source) return;
		shown = el;
		if (motion && from && index === start && !grown) {
			grown = true;
			el.style.transition = 'none';
			el.animate([{ transform: over(el) }, { transform: 'none' }], { duration: OPEN, easing: EASE });
		}
		ready = img.src;
	}
	// the image shown once loaded: state, not a class taken off, which the next class change (zoom) put back
	let ready = $state('');
	let failed = $state(false);
	let strip = $state<HTMLElement>();
	$effect(() => {
		const selected = strip?.children[index] as HTMLElement | undefined;
		if (strip && selected) strip.scrollLeft = selected.offsetLeft - (strip.clientWidth - selected.clientWidth) / 2;
	});
	let grown = false;
	let closing = false;
	/** Closes with the way in run backwards, then the dialog. */
	function close() {
		if (closing) return;
		closing = true;
		if (!motion) return dialog.close();
		const back = from && index === start && shown && !zoomed;
		if (back) shown!.animate([{ transform: 'none' }, { transform: over(shown!) }], { duration: 220, easing: EASE, fill: 'forwards' });
		dialog.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: EASE, fill: 'forwards' }).finished.then(() => dialog.close());
	}

	function show(n: number) {
		if (n === index && !failed) return;
		retry = n === index ? `?jiro-retry=${Date.now()}` : '';
		index = n;
		shown = undefined;
		ready = '';
		failed = zoomed = false;
		scroller.scrollTo(0, 0);
	}
	const go = (d: number) => show((index + d + images.length) % images.length);

	// A fitted image can be swiped. Leave pinching and panning a larger image to Safari.
	let startTouch: Touch | undefined;
	function begin(e: TouchEvent) {
		startTouch = !zoomed && e.touches.length === 1 && (window.visualViewport?.scale ?? 1) <= 1 ? e.touches[0] : undefined;
	}
	function end(e: TouchEvent) {
		const from = startTouch;
		startTouch = undefined;
		if (!from || e.touches.length || zoomed || closing) return;
		const dx = e.changedTouches[0].clientX - from.clientX;
		const dy = e.changedTouches[0].clientY - from.clientY;
		if (many && Math.abs(dx) > Math.max(48, 1.5 * Math.abs(dy))) go(dx < 0 ? 1 : -1);
		else if (dy > Math.max(72, 1.5 * Math.abs(dx))) close();
		else return;
		if (e.cancelable) e.preventDefault();
	}

	function keydown(e: KeyboardEvent) {
		if (e.key === 'ArrowLeft' && many) go(-1);
		else if (e.key === 'ArrowRight' && many) go(1);
	}

	const btn = 'grid size-9 shrink-0 pointer-coarse:size-11 place-items-center rounded-full text-white/70 hover:bg-white/10 hover:text-white';
</script>

<dialog
	bind:this={dialog}
	class="m-0 h-screen w-full max-h-none max-w-none bg-black/85 p-0 text-white outline-none backdrop-blur-sm backdrop:bg-transparent"
	aria-label={img.name}
	autofocus
	onclose={onclose}
	oncancel={(e) => (e.preventDefault(), close())}
	onkeydown={keydown}
>
	<div class="flex size-full flex-col safe-inset pr-(--action-inset-right)">
		<header class="flex h-14 shrink-0 items-center gap-3 px-4 max-sm:gap-1 max-sm:px-2">
			<span class="min-w-0 truncate font-medium">{img.name}</span>
			{#if many}<span class="shrink-0 text-small whitespace-nowrap text-white/50 tabular-nums">{index + 1} / {images.length}</span>{/if}
			<span class="ml-auto"></span>
			<a class={btn} href={img.src} download={img.name} aria-label="Download" title="Download"><Download class="size-icon" /></a>
			<a class={btn} href={img.src} target="_blank" rel="noreferrer" aria-label="Open in a new tab" title="Open in a new tab"><ExternalLink class="size-icon" /></a>
			<button class={btn} aria-label="Close" title="Close (Esc)" onclick={() => close()}><X class="size-5" /></button>
		</header>

		<!-- a click beside the image closes, as on the backdrop -->
		<div class="relative flex min-h-0 flex-1 items-center justify-center" role="presentation" onclick={(e) => e.target === e.currentTarget && close()}>
			<!-- the image centred by its auto margins: unlike centring the flex box, they give way once it overflows -->
			<div
				class="flex size-full overflow-auto overscroll-contain {zoomed ? '' : 'p-4 sm:px-20'}"
				role="presentation"
				bind:this={scroller}
				ontouchstart={begin}
				ontouchend={end}
				ontouchcancel={() => (startTouch = undefined)}
				onclick={(e) => e.target === e.currentTarget && close()}
			>
				{#if failed}
					<div class="m-auto flex min-w-0 flex-col items-center gap-2 text-center">
						<p role="alert" class="max-w-full break-words">Couldn’t load this image. Retry or download “{img.name}”.</p>
						<button class="min-h-11 rounded-md border border-white/40 px-4 hover:bg-white/10" onclick={() => show(index)}>Retry</button>
					</div>
				{:else}
					{#if ready !== img.src}<span class="pointer-events-none absolute inset-0 grid place-items-center text-white/70" role="status">Loading image…</span>{/if}
					{#key source}
						<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
						<img
							class="transition-opacity duration-200 select-none m-auto {ready === img.src ? '' : 'opacity-0'} {zoomed ? 'max-w-none shrink-0 cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in rounded-md object-contain shadow-2xl'}"
							src={source}
							alt={img.name}
							onload={(e) => loaded(e.currentTarget as HTMLImageElement)}
							onerror={(e) => { if ((e.currentTarget as HTMLImageElement).src === source) failed = true; }}
							onclick={zoom}
						/>
					{/key}
				{/if}
			</div>
			{#if many}
				<button class="{btn} absolute left-4 bg-black/40 max-sm:hidden" aria-label="Previous image" title="Previous (←)" onclick={() => go(-1)}><ChevronLeft class="size-5" /></button>
				<button class="{btn} absolute right-4 bg-black/40 max-sm:hidden" aria-label="Next image" title="Next (→)" onclick={() => go(1)}><ChevronRight class="size-5" /></button>
			{/if}
		</div>

		{#if many}
			<nav bind:this={strip} class="relative flex h-20 shrink-0 items-center gap-2 overflow-x-auto px-4" aria-label="Images">
				{#each images as im, n (im.src)}
					<button
						class="size-12 shrink-0 overflow-hidden rounded-md border-2 transition first:ml-auto last:mr-auto {n === index ? 'border-white' : 'border-transparent opacity-50 hover:opacity-100'}"
						aria-label={im.name}
						aria-current={n === index}
						onclick={() => show(n)}
					>
						<img class="size-full object-cover" src={im.thumbnail ?? im.src} alt="" loading="lazy" onerror={(e) => { const el = e.currentTarget as HTMLImageElement; if (el.src !== im.src) el.src = im.src; }} />
					</button>
				{/each}
			</nav>
		{/if}
	</div>
</dialog>
