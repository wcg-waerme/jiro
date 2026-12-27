import { goto, onNavigate } from '$app/navigation';
import { page } from '$app/state';
import { tick } from 'svelte';
import type { Issue } from '#lib/shared/jira/api.ts';
import { favoriteIds, visitDestination, type Mode } from '#lib/modules/views/model/index.ts';
import { rowFor, rendered, focusRow, type RowSelection } from './row-selection.svelte.ts';

type PageContext = {
	narrow: boolean;
	phoneRail: boolean;
	menuPage: boolean;
	signedIn: boolean;
	view: string;
	mode: Mode;
	inbox: boolean;
	order: Issue[];
	leave(): void;
	snapshot(list: boolean, keys: string[] | null): void;
};

export function issueNavigation(ctx: PageContext, rows: RowSelection) {
	const key = $derived(page.params.key ?? null);
	// A phone's moves between pages, shown as iOS shows them: an issue slides in over the list from the right and back
	// out, anything else (another view, the next issue) fades. The browser's view transition, the motion in app.css by
	// <html data-nav>; none where Safari's own back swipe has shown the move already
	onNavigate((nav) => {
		const [from, to] = [nav.from?.params, nav.to?.params];
		if (nav.shallow || !ctx.narrow || !from || !to || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		if (nav.type === 'popstate' && nav.event.hasUAVisualTransition) return;
		const kind = ctx.menuPage || (!from.key && to.key) ? 'push' : to.view === 'menu' || (from.key && !to.key) ? 'pop' : from.key !== to.key || from.view !== to.view ? 'fade' : null;
		if (!kind) return;
		return new Promise<void>((resolve) => {
			document.documentElement.dataset.nav = kind;
			const moved = document.startViewTransition(async () => {
				resolve();
				await nav.complete.catch(() => {});
				// the issue's own code, loaded with the first one opened: the page to slide in is the issue, not a blank
				if (to.key) await import('#lib/modules/issue/components/issue-detail/issue-detail.svelte').then(tick, () => {});
			});
			moved.finished.catch(() => {}).then(() => delete document.documentElement.dataset.nav);
		});
	});
	// Give an installed compact app a real bottom entry, even when it starts on
	// My issues. Never seed on Back or across an unrelated browser navigation.
	let seeded = false;
	$effect(() => {
		if (!ctx.phoneRail || !ctx.signedIn || seeded || key || page.state.inApp || ctx.menuPage) return;
		seeded = true;
		const url = page.url.href;
		void goto('/menu', { shallow: true, replace: true, persistState: true, state: { menuDepth: 0 } })
			.then(() => goto(url, { shallow: true, persistState: true, state: { menuDepth: 1, inApp: true } }));
	});

	// a view or an opened issue is a new history entry; stepping to the next or previous issue (J/K) replaces it, so Back
	// leaves the issue rather than walking every one passed
	function go(viewId: string, issue: string | null, replace = false) {
		if (!issue || favoriteIds.get().has('i-' + issue)) visitDestination(issue ? 'i-' + issue : viewId);
		if (!ctx.menuPage && viewId === (page.params.view ?? 'mine') && issue === key && !page.url.hash) return Promise.resolve();
		const depth = page.state.menuDepth ?? (ctx.menuPage ? 0 : undefined);
		const state = viewId === 'menu' ? { menuDepth: 0 } : replace ? page.state : {
			fromList: !key && !!issue, inApp: true,
			menuDepth: depth === undefined ? undefined : depth + 1
		};
		return goto('/' + viewId + (issue ? '/' + issue : ''), {
			replace, reset: false, state, persistState: state.menuDepth !== undefined
		});
	}
	function openIssue(k: string) {
		rows.peek = null;
		rows.select(k);
		go(ctx.view, k);
	}
	function back() {
		if (ctx.menuPage) return;
		if (key) rows.cursor = key;
		// opened from this list: Esc is Back, so the history doesn't grow list → issue → list
		if (page.state.fromList || page.state.inApp) history.back();
		else go(key ? ctx.view : ctx.phoneRail ? 'menu' : 'mine', null, true);
	}
	// Opening a ticket unmounts the list. Save both axes, including the board's independent column scrolls.
	const offsets = new Map<string, [number, number]>();
	const scrollers = () => document.querySelectorAll<HTMLElement>('main [data-issue-scroll]');
	onNavigate(({ from, to, complete, shallow }) => {
		if (shallow) return;
		ctx.leave();
		if (to?.params?.view === 'search' && !to.params.key && from?.params?.view !== 'search') {
			complete.then(() => document.querySelector<HTMLInputElement>('main input[name=q]')?.focus({ preventScroll: true }), () => {});
		}
		if (!from?.params || !to?.params || (from.params.view ?? 'mine') !== (to.params.view ?? 'mine')) return;
		if (!from.params.key && to.params.key) {
			const keys = ctx.mode === 'timeline' || ctx.inbox ? rendered() : [];
			ctx.snapshot(ctx.mode === 'list' && !!rowFor(to.params.key), keys.includes(to.params.key) ? keys : null);
			offsets.clear();
			scrollers().forEach((el) => offsets.set(el.dataset.issueScroll!, [el.scrollLeft, el.scrollTop]));
		} else if (from.params.key && !to.params.key) {
			const k = from.params.key;
			rows.lead(k);
			complete.then(() => {
				scrollers().forEach((el) => {
					const xy = offsets.get(el.dataset.issueScroll!);
					if (xy) el.scrollTo(...xy);
				});
				focusRow(k);
			}, () => {});
		}
	});
	const at = $derived(key ? ctx.order.findIndex((i) => i.key === key) : -1);
	const issueNav = $derived(at === -1 ? undefined : { index: at, total: ctx.order.length, prev: at > 0 ? () => go(ctx.view, ctx.order[at - 1].key, true) : undefined, next: at < ctx.order.length - 1 ? () => go(ctx.view, ctx.order[at + 1].key, true) : undefined });
	const step = (by: number, from = key ?? rows.peek ?? rows.cursor) => {
		// the rows on screen when the list is (a folded group's are not), else the list's order
		const keys = key ? ctx.order.map((i) => i.key) : rendered();
		const i = from ? keys.indexOf(from) : -1;
		return i === -1 ? keys[by > 0 ? 0 : keys.length - 1] : keys[Math.min(keys.length - 1, Math.max(0, i + by))];
	};

	return { go, back, openIssue, step, get issueNav() { return issueNav; } };
}

export type IssueNavigation = ReturnType<typeof issueNavigation>;
