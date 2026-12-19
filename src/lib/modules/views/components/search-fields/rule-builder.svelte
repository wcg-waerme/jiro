<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import Plus from '@lucide/svelte/icons/plus';
	import X from '@lucide/svelte/icons/x';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import { Popover } from '#lib/shared/components/popover/index.ts';
	import { Picker } from '#lib/shared/components/picker/index.ts';
	import type { Box } from '#lib/shared/helpers/ui.ts';
	import { asJql } from '#lib/modules/views/model/index.ts';
	import { functions, loadRuleFields, multiple, newRule, operators, parseRules, ruleFields, rulesJql, ruleValue, valueText, type Rule, type RuleField, type RuleGroup } from '#lib/modules/views/model/rules.ts';
	import ChoiceIcon from './choice-icon.svelte';
	import { option, type Look, type SearchField, type Suggestions } from './options.ts';

	let { q, owner, anchor, quick, suggestions, onchange, onclose, oneditjql }: {
		q: string;
		owner: HTMLButtonElement;
		anchor: Box;
		quick: SearchField[];
		suggestions: (field: string, type?: string) => Suggestions | undefined;
		onchange: (query: string) => void;
		onclose: () => void;
		oneditjql?: () => void;
	} = $props();

	const original = untrack(() => q);
	const draft = $state(parseRules(asJql(original)));
	const initial = untrack(() => draft && rulesJql(draft));
	const preview = $derived(draft && rulesJql(draft));
	let catalog = $state.raw(ruleFields());
	// Team and reviewer use the site's custom field IDs even when Jira's autocomplete is offline.
	const primary = $derived(quick.map(({ key, id, label }): RuleField => {
		const info = catalog.find((f) => f.id.toLowerCase() === id.toLowerCase());
		return { id, label, ops: info?.ops ?? operators(key), type: key === 'reviewer' ? 'user' : info?.type };
	}));
	const more = $derived(catalog.filter((f) => !primary.some((p) => p.id.toLowerCase() === f.id.toLowerCase())));
	const fields = $derived([...primary, ...more]);
	let body: HTMLDivElement;
	const field = (name: string) => fields.find((f) => f.id.toLowerCase() === name.toLowerCase());
	const symbol = (info: RuleField) => quick.find((f) => f.id === info.id)?.key ?? info.type ?? info.id;
	let picker = $state<{ owner: HTMLButtonElement; anchor: Box; rule: Rule; index?: number } | null>(null);
	let query = $state('');
	let advanced = $state(false);
	const fieldItems = $derived.by(() => {
		const all = !!query.trim();
		const items = (all ? fields : advanced ? more : primary).map((f) => option(f.id, f.label, { field: symbol(f) }));
		if (!all && !advanced && more.length) items.push(option('+', 'More fields', { field: 'more' }));
		return items;
	});

	function show(owner: HTMLButtonElement, rule: Rule, index?: number) {
		query = '';
		advanced = false;
		picker = picker?.owner === owner ? null : { owner, anchor: owner.getBoundingClientRect(), rule, index };
	}

	function closePicker() {
		const button = picker?.owner;
		picker = null;
		void tick().then(() => button?.focus({ preventScroll: true }));
	}

	function pickField(item: Look) {
		if (!picker) return;
		if (item.id === '+') {
			advanced = true;
			return;
		}
		if (item.id.toLowerCase() !== picker.rule.field.toLowerCase()) changeField(picker.rule, item.id);
		closePicker();
	}

	function valueOptions(data: Suggestions | undefined, calls: string[], selected: string) {
		if (!data) return calls.map((fn) => option(fn, fn, { field: 'date' }));
		const list = data.options.map(({ id, label, value }) => {
			const token = data.people && id === 'me' ? 'currentUser()' : data.people && id === 'none' ? 'EMPTY' : ruleValue(id, []);
			return { id: token, label, value: { ...value, id: token } };
		});
		// A user's literal ID may refer to the current account. Display its name and avatar separately from
		// the dynamic Me shortcut. Preserve the exact token (including its quotes) on an unchanged selection.
		if (data.people && selected && !list.some((item) => sameToken(selected, item.id))) {
			const user = data.options.find((item) => item.value.user?.id === valueText(selected))?.value.user;
			if (user) list.push(option(selected, user.name, { user }));
		}
		return data.people ? list : [...calls.map((fn) => option(fn, fn)), ...list];
	}

	// Compare literals by their text, keeping a quoted "currentUser()" distinct from the function.
	function sameToken(token: string, candidate: string) {
		if (candidate.startsWith('"')) return !/^(?:\w+\(\)|EMPTY)$/i.test(token) && valueText(token) === valueText(candidate);
		return token.toLowerCase() === candidate.toLowerCase();
	}
	function pickValue(item: Look) {
		if (!picker || picker.index === undefined) return;
		picker.rule.values[picker.index] = item.id;
		closePicker();
	}
	const labels: Record<string, string> = {
		'=': 'is', '!=': 'is not', IN: 'is any of', 'NOT IN': 'is none of', '~': 'contains', '!~': 'excludes',
		'IS EMPTY': 'is empty', 'IS NOT EMPTY': 'is set', '>=': '≥', '<=': '≤'
	};
	const control = 'h-control min-w-0 w-full rounded-md border bg-card px-2 text-control text-text';
	const action = 'inline-flex h-control items-center gap-1 rounded-md px-2 text-control text-text-muted hover:bg-hover hover:text-text';
	const icon = 'grid size-control shrink-0 place-items-center rounded-md text-text-faint hover:bg-hover hover:text-text';

	onMount(() => {
		if (!matchMedia('(max-width: 767px), (pointer: coarse)').matches) body.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
		if (draft) void loadRuleFields().then((items) => (catalog = items));
	});

	// Closing drops the spread owner prop immediately. The sheet keeps the page inert until it unmounts.
	async function dismiss(target: HTMLElement | null) {
		onclose();
		await tick();
		if (target?.isConnected) target.focus({ preventScroll: true });
	}
	const close = () => dismiss(owner);
	async function editJql() {
		if (!oneditjql) return dismiss(document.querySelector<HTMLInputElement>('main input[name=q]'));
		const edit = oneditjql;
		await dismiss(null);
		edit();
	}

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
		if (picker || event.isComposing || event.defaultPrevented) return;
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

{#snippet group(g: RuleGroup, depth: number, remove?: () => void)}
	<div class="flex min-w-0 flex-col gap-2 {depth ? 'border-l-2 border-accent-tint pl-2 md:pl-3' : ''}">
		<div class="flex items-center justify-between gap-1">
			<select class="h-control min-w-0 rounded-md bg-column px-2 text-control font-medium" aria-label="Match rules" value={g.join} onchange={(e) => (g.join = e.currentTarget.value as RuleGroup['join'])}>
				<option value="AND">All (AND)</option>
				<option value="OR">Any (OR)</option>
			</select>
			{#if remove}<button class={icon} aria-label="Remove group" onclick={remove}><X class="size-icon" /></button>{/if}
		</div>
		{#each g.rules as node, i (node)}
			{@const discard = () => g.rules.splice(i, 1)}
			{#if 'join' in node}
				{@render group(node, depth + 1, discard)}
			{:else}
				{@const info = field(node.field)}
				{@const name = info?.label ?? node.field}
				{@const ops = info?.ops ?? operators(node.field)}
				{@const calls = functions(node.field, node.op, info?.type)}
				{@const data = suggestions(node.field, info?.type)}
				<div class="grid min-w-0 grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_auto] items-start gap-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto]">
					<button class="{control} flex items-center gap-1.5 hover:bg-hover" aria-label="Rule field" title={name} aria-haspopup="dialog" onclick={(e) => show(e.currentTarget, node)}>
						<ChoiceIcon look={{ id: node.field, field: info ? symbol(info) : node.field }} />
						<span class="flex-1 truncate text-left">{name}</span>
						<ChevronDown class="size-icon-sm shrink-0 text-text-faint" />
					</button>
					<select class={control} aria-label="Operator" value={node.op} onchange={(e) => changeOperator(node, e.currentTarget.value)}>
						{#if !ops.includes(node.op)}<option value={node.op}>{node.op}</option>{/if}
						{#each ops as op}<option value={op}>{labels[op] ?? op}</option>{/each}
					</select>
					{#if !node.op.startsWith('IS ')}
						<div class="flex min-w-0 flex-col gap-1 max-md:col-span-full max-md:row-start-2">
							{#each node.values as value, n}
								{@const selected = valueOptions(data, calls, value).find((o) => sameToken(value, o.id))}
								<div class="flex min-w-0 items-center gap-1">
									{#if data}
										<button class="{control} flex items-center gap-1.5 hover:bg-hover" aria-label="Choose {name}" aria-haspopup="dialog" onclick={(e) => show(e.currentTarget, node, n)}>
											{#if selected}<ChoiceIcon look={selected.value} />{/if}
											<span class="flex-1 truncate text-left {value ? '' : 'text-text-faint'}">{selected?.label ?? (valueText(value) || `Choose ${name.toLowerCase()}…`)}</span>
											<ChevronDown class="size-icon-sm shrink-0 text-text-faint" />
										</button>
									{:else}
										<input class={control} aria-label={name} autocomplete="off" placeholder={calls.length ? 'Date or offset…' : `Enter ${name.toLowerCase()}…`} value={valueText(value)}
											oninput={(e) => (node.values[n] = ruleValue(e.currentTarget.value, calls))} />
										{#if calls.length}
											<button class={icon} aria-label="Date shortcuts" onclick={(e) => show(e.currentTarget, node, n)}><ChoiceIcon look={{ id: 'date', field: 'date' }} /></button>
										{/if}
									{/if}
									{#if node.values.length > 1}
										<button class={icon} aria-label="Remove value" onclick={() => node.values.splice(n, 1)}><X class="size-icon-sm" /></button>
									{/if}
								</div>
							{/each}
							{#if multiple(node.op)}
								<button class="{action} self-start" onclick={() => node.values.push('')}><Plus class="size-icon-sm" />Add another</button>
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
			{@render group(draft.root, 0)}
			<div class="mt-2 border-t pt-2 text-small text-text-muted">
				{#if preview}
					<details>
						<summary class="cursor-pointer py-1 hover:text-text">Show JQL</summary>
						<code class="block wrap-anywhere" aria-label="JQL preview">{preview}</code>
					</details>
				{:else}
					<p>Complete each rule and group, or remove unused values.</p>
				{/if}
			</div>
		{:else}
			<p>This query is incomplete or uses advanced JQL. Continue in the JQL field to keep every clause.</p>
			<button class="{action} mt-2" onclick={editJql}>Edit JQL</button>
		{/if}
	</div>
	{#if picker}
		{@const rule = picker.rule}
		{@const info = field(rule.field)}
		{#if picker.index === undefined}
			<Picker owner={picker.owner} anchor={picker.anchor} options={fieldItems} current={info?.id ?? rule.field}
				multi level={advanced} placeholder="Find a field…" onquery={(text) => query = text}
				onpick={pickField} onback={advanced ? () => { advanced = false; query = ''; } : undefined} onclose={closePicker}>
				{#snippet icon(v: Look)}<ChoiceIcon look={v} />{/snippet}
			</Picker>
		{:else}
			{@const data = suggestions(rule.field, info?.type)}
			{@const value = rule.values[picker.index]}
			{@const items = valueOptions(data, functions(rule.field, rule.op, info?.type), value)}
			<Picker owner={picker.owner} anchor={picker.anchor} options={items}
				current={items.find((o) => sameToken(value, o.id))?.id}
				placeholder={`${info?.label ?? rule.field}…`} onquery={data?.onquery}
				create={data && !data.people && !/^statuscategory$/i.test(rule.field) ? (text) => option(ruleValue(text, []), text, { field: rule.field }) : undefined}
				onpick={pickValue} onclose={closePicker}>
				{#snippet icon(v: Look)}<ChoiceIcon look={v} />{/snippet}
			</Picker>
		{/if}
	{/if}
</Popover>
