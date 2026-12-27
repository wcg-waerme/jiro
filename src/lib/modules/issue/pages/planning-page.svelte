<script module lang="ts">
	import { me } from '#lib/modules/session/model/session.model.ts';
	import { sameSession } from '#lib/modules/issue/model/service-request.ts';
	import type { Depth } from '#lib/modules/views/model/planning.model.ts';
	import type { PlanningKind, PlanningOptions } from '#lib/shared/jira/planning-directory.ts';

	// Per-tab navigation only. Never persist search terms or downloaded results.
	type Position = { options: PlanningOptions; depth: Depth; top: number };
	const positions = new Map<string, Position>();
	me.listen((_, previous) => { if (!sameSession(previous ?? null)) positions.clear(); });
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { tick, untrack } from 'svelte';
	import { connectPlanning } from '#lib/modules/app/model/upgrade.model.ts';
	import { emptyPlanning, planningReader, visiblePlanning } from '#lib/modules/views/model/planning.model.ts';
	import { Planning } from '#lib/modules/views/components/planning/index.ts';
	import { openPlanning, planningTarget } from '#lib/modules/views/components/planning/navigation.ts';

	let { kind, back, onissue, report, onmenu, copy }: {
		kind: PlanningKind;
		copy: (text: string) => void;
		back: () => void;
		onissue: (key: string) => void;
		report: (e: unknown) => void;
		onmenu?: () => void;
	} = $props();

	let reader: ReturnType<typeof planningReader> | undefined;
	let position: Position;
	let screen = $state.raw(untrack(() => emptyPlanning(kind, false)));
	let options = $state.raw<PlanningOptions>({});
	let connecting = $state(false);
	let revision = $state(0);
	let visible = $state(!document.hidden && navigator.onLine);
	const identity = $derived(JSON.stringify([$me?.site, $me?.user.id, $me?.sessionId]));
	const address = $derived(kind + page.url.hash);
	const scroll = () => document.querySelector<HTMLElement>('[data-issue-scroll="planning"]');
	let lastRefresh = Date.now();

	$effect(() => {
		visiblePlanning.set([...screen.items, ...screen.related, ...screen.children, ...(screen.parent ? [screen.parent] : [])]);
		return () => visiblePlanning.set([]);
	});

	$effect(() => {
		const id = address;
		const type = kind;
		identity;
		const account = untrack(() => me.get());
		const target = untrack(() => planningTarget(type, page.url.hash, page.state));
		const source = untrack(() => page.state.planningFrom);
		const saved: Position = positions.get(id) ?? { options: {}, depth: {}, top: 0 };
		position = saved;
		const scope = saved.options.scope;
		// With only an ARI, Jira cannot narrow the JQL to a key. Include the
		// directory pages the user already opened to reach this result.
		if (target && !target.key) saved.depth.jira ??= positions.get(type)?.depth.jira;
		options = saved.options;
		revision;
		if (!visible) {
			screen = { ...emptyPlanning(type, !!target), jira: { unavailable: true } };
			return;
		}
		let mounted = true;
		let restored = false;
		const active = untrack(() => planningReader(type, target, saved.depth, value => {
			screen = value;
			if (restored || value.jira.loading || value.graph.loading || value.childrenFeed.loading) return;
			void tick().then(() => {
				if (!mounted || restored) return;
				restored = true;
				scroll()?.scrollTo(0, saved.top);
			});
		}, scope, source));
		reader = active;
		return () => {
			mounted = false;
			active.dispose();
			reader = undefined;
			if (!sameSession(account)) return;
			positions.delete(id);
			if (scope === saved.options.scope) saved.top = scroll()?.scrollTop ?? saved.top;
			positions.set(id, saved);
			if (positions.size > 40) positions.delete(positions.keys().next().value!);
		};
	});

	export function refresh() {
		lastRefresh = Date.now();
		visible = !document.hidden && navigator.onLine;
		revision++;
	}
	function wake() {
		if (!document.hidden && (!visible || Date.now() - lastRefresh > 1500)) refresh();
	}
	function change(patch: Partial<PlanningOptions>) {
		const previous = options.scope;
		position.options = options = { ...options, ...patch };
		if (previous !== options.scope) {
			position.depth = {};
			position.top = 0;
			revision++;
		}
	}
	function open(item: Parameters<typeof openPlanning>[0]) {
		const direct = screen.kind === 'goal' && typeof item === 'object' &&
			(screen.children.includes(item) || screen.related.some(i => i.id === item.id && i.direct));
		return openPlanning(item, direct ? screen.selected?.id : undefined);
	}
	async function connectAccount() {
		connecting = true;
		try { await connectPlanning(kind === 'goal' ? 'goals' : 'projects'); }
		catch (error) { connecting = false; report(error); }
	}
</script>

<svelte:document onvisibilitychange={refresh} />
<svelte:window onpagehide={() => visible = false} onpageshow={wake} onfocus={wake} onoffline={() => visible = false} ononline={refresh} />

{#snippet connect()}
	<button class="min-h-control max-w-40 truncate rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11"
		disabled={connecting} onclick={connectAccount} title="Connect Atlassian Goals and Projects with read access">
		{connecting ? 'Connecting…' : 'Connect Atlassian'}
	</button>
{/snippet}

{#key address}
	<Planning state={screen} {back} {onmenu} {onissue} {options} {refresh} {open} {copy} list={openPlanning}
		connect={screen.connect ? connect : undefined} more={(source) => reader?.more(source)}
		{change} />
{/key}
