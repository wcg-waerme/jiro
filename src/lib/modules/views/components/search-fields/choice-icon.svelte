<script lang="ts">
	import Calendar from '@lucide/svelte/icons/calendar';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import Folder from '@lucide/svelte/icons/folder';
	import Layers from '@lucide/svelte/icons/layers';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import Plus from '@lucide/svelte/icons/plus';
	import Shapes from '@lucide/svelte/icons/shapes';
	import SignalHigh from '@lucide/svelte/icons/signal-high';
	import Tag from '@lucide/svelte/icons/tag';
	import UserCheck from '@lucide/svelte/icons/user-check';
	import UserIcon from '@lucide/svelte/icons/user';
	import UserPen from '@lucide/svelte/icons/user-pen';
	import Users from '@lucide/svelte/icons/users';
	import X from '@lucide/svelte/icons/x';
	import Text from '@lucide/svelte/icons/text';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { color } from '#lib/shared/helpers/ui.ts';
	import type { Look } from './options.ts';

	let { look }: { look: Look } = $props();
	const icons: Record<string, typeof Folder> = {
		assignee: UserIcon, reporter: UserPen, reviewer: UserCheck, team: Users, watcher: UserIcon, user: UserIcon,
		status: CircleDashed, statuscategory: Layers, project: Folder, priority: SignalHigh, issuetype: Shapes,
		labels: Tag, created: Calendar, updated: Calendar, resolved: Calendar, duedate: Calendar, date: Calendar,
		rules: ListTree, clear: X, more: Plus
	};
</script>

<span class="grid size-4 shrink-0 place-items-center" aria-hidden="true">
	{#if look.project}<ProjectIcon name={look.project.name} avatar={look.project.avatar} />
	{:else if look.cat}<StatusIcon cat={look.cat} />
	{:else if 'user' in look}<Avatar eager user={look.user ?? null} class="size-4 text-[0.4375rem]" />
	{:else if look.label}<span class="size-2 rounded-full" style:background={color(look.label)}></span>
	{:else if look.icon}<JiraIcon url={look.icon} title="" />
	{:else}
		{@const key = look.field?.toLowerCase() ?? ''}
		{@const Icon = look.team ? Users : Object.hasOwn(icons, key) ? icons[key] : Text}
		<Icon class="size-icon-sm text-text-muted" />
	{/if}
</span>
