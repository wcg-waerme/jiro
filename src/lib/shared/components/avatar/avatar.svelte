<script lang="ts">
	import type { User } from '#lib/shared/jira/api.ts';
	import { me } from '#lib/modules/session/model/index.ts';
	import { color, initials, proxied } from '#lib/shared/helpers/ui.ts';

	let { user, eager = false, class: cls = 'size-5 text-[0.5625rem]' }: { user: User | null; eager?: boolean; class?: string } = $props();
	// initials until the image loads, and for good when it can't (Server/DC without a Jira session in this browser)
	let failed = $state<string>();
	const src = $derived(user?.avatar && user.avatar !== failed ? (proxied(user.avatar, $me?.site) ?? user.avatar) : null);
</script>

{#if user}
	<span class="relative grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold text-white {cls}" style:background-color={color(user.name)} title={user.name}>
		{initials(user.name)}
		{#if src}<img class="absolute inset-0 size-full object-cover" {src} alt="" loading={eager ? 'eager' : 'lazy'} referrerpolicy="no-referrer" onerror={() => (failed = user?.avatar)} />{/if}
	</span>
{:else}
	<span class="shrink-0 rounded-full border border-dashed border-text-faint {cls}" title="Unassigned"></span>
{/if}
