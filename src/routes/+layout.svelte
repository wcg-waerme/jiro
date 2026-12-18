<script lang="ts">
	import '../app.css';
	import { UpdateNotice } from '#lib/modules/app/components/update-notice/index.ts';
	import favicon from '#lib/assets/favicon.svg';
	import { Tooltip } from '#lib/shared/components/tooltip/index.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

{@render children()}
<Tooltip />
<UpdateNotice />
