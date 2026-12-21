<script lang="ts">
	import { canTriage, inboxDisplay, INBOX_PROPS, INBOX_TYPES, setInboxDisplay as set, type InboxType, type InboxDisplay } from '#lib/modules/views/model/index.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { SettingsStatus } from '#lib/modules/views/components/settings-status/index.ts';

	const types = Object.keys(INBOX_TYPES) as InboxType[];
	const props = Object.keys(INBOX_PROPS) as (keyof typeof INBOX_PROPS)[];
	const toggle = <T,>(values: T[], key: T) => values.includes(key) ? values.filter((x) => x !== key) : [...values, key];
	const row = 'flex min-h-control items-center justify-between gap-2 pointer-coarse:min-h-11';
	const select = 'h-control min-w-0 max-w-[55%] truncate rounded-md border pl-2 hover:bg-hover pointer-coarse:min-h-11';
	const chip = (on: boolean) => `min-h-chip rounded-md border px-2 text-small hover:bg-hover pointer-coarse:min-h-11 ${on ? 'border-transparent bg-accent-tint' : 'text-text-muted'}`;
	const check = 'size-icon accent-accent';

	// Browsers only allow the permission request directly from a click.
	let asking = $state(typeof Notification !== 'undefined' && Notification.permission === 'default');
	const allow = () => Notification.requestPermission().finally(() => (asking = Notification.permission === 'default'));
</script>

<div class="flex flex-col gap-2 px-3 py-2 md:max-h-[calc(100dvh-12rem)] md:overflow-y-auto">
	<label class={row}>Enable priority inbox
		<input class={check} type="checkbox" checked={$inboxDisplay.priority} onchange={(e) => set({ priority: e.currentTarget.checked })} />
	</label>
	{#if $inboxDisplay.priority}
		<fieldset class="flex flex-wrap gap-1">
			<legend class="mb-1.5 text-small text-text-muted">Include in priority inbox</legend>
			{#each types as type (type)}
				{@const on = $inboxDisplay.include.includes(type)}
				<button class={chip(on)} aria-pressed={on} onclick={() => set({ include: toggle($inboxDisplay.include, type) })}>{INBOX_TYPES[type]}</button>
			{/each}
		</fieldset>
		<label class={row}>Badge count
			<select class={select} value={$inboxDisplay.priorityBadge ? 'priority' : 'all'} onchange={(e) => set({ priorityBadge: e.currentTarget.value === 'priority' })}>
				<option value="all">Priority &amp; Other</option>
				<option value="priority">Priority</option>
			</select>
		</label>
	{/if}
	<label class="{row} border-t pt-2">Group unreads by
		<select class={select} value={$inboxDisplay.group} onchange={(e) => set({ group: e.currentTarget.value as InboxDisplay['group'] })}>
			<option value="date">Date</option>
			<option value="space">Space</option>
			<option value="type">Type</option>
			<option value="none">No grouping</option>
		</select>
	</label>
	<label class={row}>Ordering
		<select class={select} value={$inboxDisplay.oldest ? 'oldest' : 'newest'} onchange={(e) => set({ oldest: e.currentTarget.value === 'oldest' })}>
			<option value="newest">Newest first</option>
			<option value="oldest">Oldest first</option>
		</select>
	</label>
	{#if $canTriage}
		<label class={row}>Show snoozed
			<input class={check} type="checkbox" checked={$inboxDisplay.showSnoozed} onchange={(e) => set({ showSnoozed: e.currentTarget.checked })} />
		</label>
	{/if}
	<label class={row}>Show unread first
		<input class={check} type="checkbox" checked={$inboxDisplay.unreadFirst} onchange={(e) => set({ unreadFirst: e.currentTarget.checked })} />
	</label>
	<fieldset class="flex flex-wrap gap-1">
		<legend class="mb-1.5 text-small text-text-muted">Display properties</legend>
		{#each props as prop (prop)}
			{@const on = $inboxDisplay.show.includes(prop)}
			<button class={chip(on)} aria-pressed={on} onclick={() => set({ show: toggle($inboxDisplay.show, prop) })}>{INBOX_PROPS[prop]}</button>
		{/each}
	</fieldset>
	{#if $me?.kind === 'cloud'}
		<SettingsStatus saved="Display options and manual unread marks sync with your Jira Cloud account." />
	{:else}
		<p class="text-small text-text-muted">Display options and manual unread marks last until reload.</p>
	{/if}
	{#if asking}
		<div class="flex items-center gap-2 border-t pt-2">
			<span class="flex-1 text-small text-text-muted">Background alerts for mentions and failed pipelines</span>
			<button class="min-h-control rounded-md border px-2 hover:bg-hover pointer-coarse:min-h-11" onclick={allow}>Notify me</button>
		</div>
	{/if}
</div>
