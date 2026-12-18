<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { asJql } from '#lib/modules/views/model/index.ts';
	import { functions, loadRuleFields, multiple, newRule, operators, parseRules, ruleFields, rulesJql, ruleValue, valueText, type Rule, type RuleGroup } from '#lib/modules/views/model/rules.ts';

	let { q, owner, anchor, suggestions, onchange, onclose }: {
		q: string;
		owner: HTMLButtonElement;
		anchor: Box;
		suggestions: (field: string) => { id: string; label: string }[];
		onchange: (query: string) => void;
		onclose: () => void;
	} = $props();

	const id = $props.id();
	const original = untrack(() => q);
	const draft = $state(parseRules(asJql(original)));
	const initial = untrack(() => draft && rulesJql(draft));
	const preview = $derived(draft && rulesJql(draft));
	let fields = $state.raw(ruleFields());
	let body: HTMLDivElement;
	const field = (name: string) => fields.find((f) => f.id.toLowerCase() === name.toLowerCase());
	const labels: Record<string, string> = {
		'=': 'is', '!=': 'is not', IN: 'is any of', 'NOT IN': 'is none of', '~': 'contains', '!~': 'excludes',
		'IS EMPTY': 'is empty', 'IS NOT EMPTY': 'is set', '>=': '≥', '<=': '≤'
	};
	const control = 'h-control min-w-0 w-full rounded-md border bg-card px-2 text-control text-text';
	const action = 'inline-flex h-control items-center gap-1 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text';
	const icon = 'grid size-control shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text';

	onMount(() => {
		if (!matchMedia('(max-width: 767px)').matches) body.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true });
		if (draft) void loadRuleFields().then((items) => (fields = items));
	});

	// Closing drops the spread owner prop immediately. The sheet keeps the page inert until it unmounts.
	async function dismiss(target: HTMLElement | null) {
		onclose();
		await tick();
		if (target?.isConnected) target.focus({ preventScroll: true });
	}
	const close = () => dismiss(owner);

	function apply() {
		if (!preview || q !== original) return;
		onchange(preview === initial ? original : preview);
		close();
	}

	function changeField(rule: Rule, name: string) {
		const info = field(name);
		const next = newRule(name, info?.type);
		if (info && !info.ops.includes(next.op)) next.op = info.ops[0];
		Object.assign(rule, next);
	}

	function changeOperator(rule: Rule, op: string) {
		rule.op = op;
		if (!rule.values.length) rule.values.push('');
	}

	function keydown(event: KeyboardEvent) {
		if (event.isComposing || event.defaultPrevented) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			close();
		} else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			apply();
		}
	}
</script>

<svelte:window onkeydown={keydown} />

{#snippet group(g: RuleGroup, path: string, depth: number, remove?: () => void)}
	<div class="flex min-w-0 flex-col gap-2 {depth ? 'border-l-2 border-accent-tint pl-2 md:pl-3' : ''}">
		<div class="flex items-center justify-between gap-1">
			<select class="h-control min-w-0 rounded-md bg-column px-2 text-control font-medium" aria-label="Match rules" value={g.join} onchange={(e) => (g.join = e.currentTarget.value as RuleGroup['join'])}>
				<option value="AND">All (AND)</option>
				<option value="OR">Any (OR)</option>
			</select>
			{#if remove}<button class={icon} aria-label="Remove group" onclick={remove}><X class="size-icon" /></button>{/if}
		</div>
		{#each g.rules as node, i (node)}
			{@const key = path + '-' + i}
			{@const discard = () => g.rules.splice(i, 1)}
			{#if 'join' in node}
				{@render group(node, key, depth + 1, discard)}
			{:else}
				{@const info = field(node.field)}
				{@const ops = info?.ops ?? operators(node.field)}
				{@const calls = functions(node.field, node.op, info?.type)}
				<div class="grid min-w-0 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto] items-start gap-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto]">
					<select class={control} aria-label="Rule field" value={info?.id ?? node.field} onchange={(e) => changeField(node, e.currentTarget.value)}>
						{#if !info}<option value={node.field}>{node.field}</option>{/if}
						{#each fields as f (f.id)}<option value={f.id}>{f.label}</option>{/each}
					</select>
					<select class={control} aria-label="Operator" value={node.op} onchange={(e) => changeOperator(node, e.currentTarget.value)}>
						{#if !ops.includes(node.op)}<option value={node.op}>{node.op}</option>{/if}
						{#each ops as op}<option value={op}>{labels[op] ?? op}</option>{/each}
					</select>
					{#if !node.op.startsWith('IS ')}
						<div class="flex min-w-0 flex-col gap-1 max-md:col-span-full max-md:row-start-2">
							{#each node.values as value, n}
								<div class="flex items-center gap-1">
									<input class={control} aria-label="Rule value" list={key} autocomplete="off" placeholder={calls[0] ?? 'Value'} value={valueText(value)}
										oninput={(e) => (node.values[n] = ruleValue(e.currentTarget.value, calls))} />
									{#if node.values.length > 1}
										<button class={icon} aria-label="Remove value" onclick={() => node.values.splice(n, 1)}><X class="size-icon-sm" /></button>
									{/if}
								</div>
							{/each}
							<datalist id={key}>
								{#each calls as fn}<option value={fn}></option>{/each}
								{#each suggestions(node.field) as choice}<option value={choice.id} label={choice.label}></option>{/each}
							</datalist>
							{#if multiple(node.op)}
								<button class="{action} self-start" onclick={() => node.values.push('')}><Plus class="size-icon-sm" />Value</button>
							{/if}
						</div>
					{/if}
					<button class="{icon} col-start-3 row-start-1 md:col-start-4" aria-label="Remove rule" onclick={discard}><X class="size-icon" /></button>
				</div>
			{/if}
		{/each}
		<div class="flex flex-wrap gap-1">
			<button class={action} onclick={() => g.rules.push(newRule())}><Plus class="size-icon-sm" />Add rule</button>
			{#if depth < 8}
				<button class={action} onclick={() => g.rules.push({ join: g.join === 'AND' ? 'OR' : 'AND', rules: [newRule()] })}><Plus class="size-icon-sm" />Add group</button>
			{/if}
		</div>
	</div>
{/snippet}

<Popover {owner} {anchor} label="Filter rules" class="max-h-[calc(100dvh-10rem)] w-[min(34rem,calc(100vw-19rem))]" {onclose}>
	{#snippet head()}
		<div class="flex shrink-0 items-center gap-2 border-b px-3 py-2">
			<span class="flex-1 font-medium">Filter rules</span>
			<button class={action} onclick={close}>Cancel</button>
			{#if draft}
				<button class="h-control rounded-md bg-accent px-3 text-control text-on-accent disabled:opacity-50" disabled={!preview || q !== original} onclick={apply}>Apply</button>
			{/if}
		</div>
	{/snippet}
	<div bind:this={body} class="min-w-0 p-3 max-md:px-1 md:overflow-y-auto">
		{#if q !== original}
			<p>The query changed. Reopen Rules to edit the latest version.</p>
		{:else if draft}
			{@render group(draft.root, id, 0)}
			<div class="mt-2 border-t pt-2 text-small text-text-muted">
				{#if preview}
					<code class="block wrap-anywhere" aria-label="JQL preview">{preview}</code>
				{:else}
					<p>Complete each rule and group, or remove unused values.</p>
				{/if}
			</div>
		{:else}
			<p>This query is incomplete or uses advanced JQL. Continue in the JQL field to keep every clause.</p>
			<button class="{action} mt-2" onclick={() => dismiss(document.querySelector<HTMLInputElement>('main input[name=q]'))}>Edit JQL</button>
		{/if}
	</div>
</Popover>
