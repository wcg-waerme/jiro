<script lang="ts">
	import { untrack } from 'svelte';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { me, revalidate } from '#lib/modules/session/model/index.ts';
	import { approvePending, queue, sameSession, type Pending } from '../model/index.ts';
	import { draftsDue, keepDraft, replayNeedsReview } from '../model/work-review.ts';

	let { open, report }: { open: (key: string) => void; report: (error: unknown) => void } = $props();
	let trigger = $state<HTMLButtonElement>();
	let visible = $state(false);
	let busy = $state(false);
	let now = $state(Date.now());
	let slots = $state<string[]>([]);
	const pending = $derived($queue.map((item, index) => ({ item, index })).filter(({ item }) => replayNeedsReview(item, now)));
	const count = $derived(slots.length + pending.length);
	const ticket = (slot: string) => slot.split(':')[0];
	function preview(item: Pending) {
		if (item.submission && item.body && typeof item.body === 'object' && 'properties' in item.body) {
			const { properties, ...comment } = item.body;
			if (Array.isArray(properties)) {
				const other = properties.filter(p => p?.key !== 'jiro.submission');
				return JSON.stringify(other.length ? { ...comment, properties: other } : comment, null, 2);
			}
		}
		return JSON.stringify(item.body, null, 2);
	}

	function refresh() {
		now = Date.now();
		const owner = me.get();
		slots = owner?.oauth ? draftsDue(owner.site, owner.user.id, now) : [];
		if (!slots.length && !queue.get().some(item => replayNeedsReview(item))) visible = false;
	}
	$effect(() => {
		visible = false;
		if (!$me?.oauth) return;
		untrack(refresh);
		const timer = setInterval(refresh, 60_000);
		const hide = () => { visible = false; };
		let pendingRefresh: number | undefined;
		const edited = () => {
			window.clearTimeout(pendingRefresh);
			pendingRefresh = window.setTimeout(refresh, 300);
		};
		window.addEventListener('jiro-draft-change', edited);
		window.addEventListener('storage', refresh);
		window.addEventListener('offline', hide);
		document.addEventListener('visibilitychange', hide);
		return () => {
			clearInterval(timer);
			window.clearTimeout(pendingRefresh);
			window.removeEventListener('jiro-draft-change', edited);
			window.removeEventListener('storage', refresh);
			window.removeEventListener('offline', hide);
			document.removeEventListener('visibilitychange', hide);
		};
	});

	async function checked(action: () => void | Promise<void>) {
		const owner = me.get();
		if (!owner?.oauth || busy) return;
		busy = true;
		try {
			if (!await revalidate(true) || !sameSession(owner)) throw new Error('Reconnect to review local work.');
			await action();
			refresh();
		} catch (error) {
			visible = false;
			report(error);
		} finally {
			busy = false;
		}
	}
	function retry(index: number, entry: Pending) {
		return checked(async () => {
			if (!await approvePending(index, entry)) throw new Error('The queue or session changed. Review it again.');
		});
	}
</script>

{#if count}
	<button bind:this={trigger} class="shrink-0 rounded px-1 text-small text-warning hover:bg-hover"
		aria-label="Review unsent work" disabled={busy} onclick={() => checked(() => { visible = !visible; })}>Review ({count})</button>
	{#if visible && trigger && $me?.oauth}
		<Popover anchor={trigger.getBoundingClientRect()} owner={trigger} label="Unsent work" class="w-80" onclose={() => (visible = false)}>
			<div class="grid gap-3 p-3 text-small">
				<p>Review older or undated work, references to people and changes from a previous sign-in. Check names and audience before retrying. Nothing is deleted automatically.</p>
				{#each slots as slot}
					<div class="flex justify-between gap-2">
						<button class="text-accent" onclick={() => { visible = false; open(ticket(slot)); }}>{ticket(slot)} · {slot.split(':')[2] && slot.includes(':jsm:') ? slot.split(':')[2] : 'draft'}</button>
						<button class="shrink-0 hover:underline" disabled={busy} onclick={() => checked(() => {
							const owner = me.get()!;
							keepDraft(owner.site, owner.user.id, slot);
						})}>Remind in 30 days</button>
					</div>
				{/each}
				{#each pending as { item, index } (item)}
					<details>
						<summary class="cursor-pointer">{item.key} · {item.label}</summary>
						<pre class="my-2 max-h-44 overflow-auto text-wrap break-words select-text">{preview(item)}</pre>
						<button disabled={busy} class="text-accent hover:underline" onclick={() => retry(index, item)}>Approve retry for {item.key}</button>
					</details>
				{/each}
			</div>
		</Popover>
	{/if}
{/if}
