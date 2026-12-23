<script lang="ts">
	import { untrack } from 'svelte';
	import { localViewCount, reviewLocalViews, type LocalView } from '#lib/shared/db/db.ts';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { me, revalidate } from '#lib/modules/session/model/index.ts';
	import { approvePending, queue, sameSession, type Pending } from '../model/index.ts';
	import { draftsDue, keepDraft, replayNeedsReview, unmarkedComment } from '../model/work-review.ts';

	let { open, report }: { open: (key: string) => void; report: (error: unknown) => void } = $props();
	let trigger = $state<HTMLButtonElement>();
	let visible = $state(false);
	let busy = $state(false);
	let now = $state(Date.now());
	let slots = $state<string[]>([]);
	let viewCount = $state(0);
	let queries = $state.raw<LocalView[]>([]);
	function close() {
		visible = false;
		queries = [];
	}
	const pending = $derived($queue.map((item, index) => ({ item, index })).filter(({ item }) => replayNeedsReview(item, now)));
	const count = $derived(slots.length + pending.length + viewCount);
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
		if (owner?.oauth) void localViewCount(owner).then(n => {
			if (!sameSession(owner)) return;
			viewCount = n;
			if (!n && !slots.length && !queue.get().some(item => replayNeedsReview(item))) close();
		}).catch(() => close());
	}
	$effect(() => {
		close();
		viewCount = 0;
		if (!$me?.oauth) return;
		untrack(refresh);
		const timer = setInterval(refresh, 60_000);
		const hide = close;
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
			close();
			report(error);
		} finally {
			busy = false;
		}
	}
	async function showQueries(discard?: { index: number; expected: LocalView }) {
		const owner = me.get()!;
		const views = await reviewLocalViews(owner, discard);
		if (!sameSession(owner) || document.hidden) return;
		queries = views;
		viewCount = views.length;
		visible = true;
	}
	function discardView(index: number, expected: LocalView) {
		if (!confirm('Discard this local view from this browser? Jira filters and other devices stay unchanged.')) return;
		return checked(() => showQueries({ index, expected }));
	}
	function retry(index: number, entry: Pending) {
		return checked(async () => {
			if (!await approvePending(index, entry)) throw new Error('The queue or session changed. Review it again.');
		});
	}
</script>

{#if count}
	<button bind:this={trigger} class="shrink-0 rounded px-1 text-small text-warning hover:bg-hover"
		aria-label="Review unsent work" disabled={busy} onclick={() => visible ? close() : checked(() => showQueries())}>Review ({count})</button>
	{#if visible && trigger && $me?.oauth}
		<Popover anchor={trigger.getBoundingClientRect()} owner={trigger} label="Unsent work" class="w-80" onclose={close}>
			<div class="grid gap-3 p-3 text-small">
				<p>Review older or undated work, references to people and changes from a previous sign-in. Check names and audience before retrying. Local views are never published automatically.</p>
				{#each queries as query, index}
					<details>
						<summary class="cursor-pointer">Local view · {query.name}</summary>
						<pre class="my-2 max-h-44 overflow-auto text-wrap break-words select-text">{query.jql}</pre>
						<p>This query stays in this browser. Copy it before discarding if you need to correct it.</p>
						<button disabled={busy} class="text-accent hover:underline" onclick={() => discardView(index, query)}>Discard local view</button>
					</details>
				{/each}
				{#each slots as slot}
					<div class="flex justify-between gap-2">
						<button class="text-accent" onclick={() => { close(); open(ticket(slot)); }}>{ticket(slot)} · {slot.split(':')[2] && slot.includes(':jsm:') ? slot.split(':')[2] : 'draft'}</button>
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
						{#if unmarkedComment(item)}<p>Check Jira for an existing comment first. Delivery cannot be verified. Approval covers one attempt.</p>{/if}
						<button disabled={busy} class="text-accent hover:underline" onclick={() => retry(index, item)}>Approve retry for {item.key}</button>
					</details>
				{/each}
			</div>
		</Popover>
	{/if}
{/if}
