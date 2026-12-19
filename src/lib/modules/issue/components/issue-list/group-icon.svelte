<script lang="ts">
	import CalendarRange from '@lucide/svelte/icons/calendar-range';
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CircleDashed from '@lucide/svelte/icons/circle-dashed';
	import Flag from '@lucide/svelte/icons/flag';
	import ListTodo from '@lucide/svelte/icons/list-todo';
	import ListTree from '@lucide/svelte/icons/list-tree';
	import Shapes from '@lucide/svelte/icons/shapes';
	import UserPen from '@lucide/svelte/icons/user-pen';
	import Users from '@lucide/svelte/icons/users';
	import { choices, type HeadingIcon } from '#lib/modules/issue/model/index.ts';
	import { teamField } from '#lib/modules/views/model/index.ts';
	import { StatusIcon } from '#lib/modules/issue/components/status-icon/index.ts';
	import { Avatar } from '#lib/shared/components/avatar/index.ts';
	import { JiraIcon } from '#lib/shared/components/jira-icon/index.ts';
	import { ProjectIcon } from '#lib/shared/components/project-icon/index.ts';

	let { icon }: { icon?: HeadingIcon } = $props();
	const teamIcon = (name: string | null) => name && $teamField ? $choices[$teamField]?.find((t) => t.name === name)?.icon : undefined;
	const symbols = {
		type: Shapes, priority: Flag, team: Users, parent: ListTree,
		sprint: CalendarRange, backlog: ListTodo, resolved: CircleCheck, unresolved: CircleDashed
	};
</script>

{#if icon}
	<span aria-hidden="true" data-group-icon={icon.kind} class="group/icon grid size-4 shrink-0 place-items-center text-text-muted">
		{#if icon.kind === 'status'}
			<StatusIcon cat={icon.cat} />
		{:else if icon.kind === 'project'}
			{#key icon.project.avatar}<ProjectIcon name={icon.project.name} avatar={icon.project.avatar} />{/key}
		{:else if 'user' in icon}
			{#if icon.kind === 'reporter' && !icon.user}<UserPen class="size-icon-sm" />
			{:else}<Avatar user={icon.user} class="size-4 text-[0.4375rem]" />{/if}
		{:else}
			{@const Icon = symbols[icon.kind]}
			{@const url = icon.kind === 'team' ? teamIcon(icon.name) : 'url' in icon ? icon.url : undefined}
			{#if url}{#key url}<JiraIcon {url} title="" />{/key}{/if}
			<!-- JiraIcon removes failed images. Keep a field symbol in their place. -->
			<Icon class="size-icon-sm group-has-[img]/icon:hidden" />
		{/if}
	</span>
{/if}
