import { persistentJSON, setPersistentEngine, windowPersistentEvents } from '@nanostores/persistent';
import { rest } from '#lib/shared/jira/api.ts';

/** A stable colour for a name (a project, a person): its hue spread by the golden angle, so close names differ. */
export function color(name: string) {
	let h = 0;
	for (const c of name) h = (Math.imul(h, 31) + c.codePointAt(0)!) >>> 0;
	return `hsl(${Math.floor((h * 137.508) % 360)} 45% 50%)`;
}

// localStorage for @nanostores/persistent, except that a full one drops the write instead of throwing it out of a click.
// No localStorage at all (blocked site data): the package keeps the values in memory on its own.
try {
	const ls = localStorage;
	setPersistentEngine(
		new Proxy(ls, {
			set(t, k, v) {
				try {
					t.setItem(String(k), v);
				} catch {}
				return true;
			}
		}),
		windowPersistentEvents
	);
} catch {}

/** A viewer's UI choice, kept in this browser as JSON under `jiro.<key>` and the same in every tab of it. */
export const kept = <T>(key: string, initial: T) => persistentJSON<T>(`jiro.${key}`, initial);

/**
 * An attachment for an element at the end of a scroller (its parent): `more()` while the element is within a screen of
 * the scroller's view, again after each frame while it stays there. A long list renders what is near the screen.
 */
export const nearEnd = (more: () => void) => (el: HTMLElement) => {
	let frame = 0;
	const io = new IntersectionObserver(
		([e]) => {
			if (!e.isIntersecting) return;
			more();
			// observing anew reports where it is once the new rows are in
			io.unobserve(el);
			frame = requestAnimationFrame(() => io.observe(el));
		},
		{ root: el.parentElement, rootMargin: '100%' }
	);
	io.observe(el);
	return () => (cancelAnimationFrame(frame), io.disconnect());
};

/** 1rem in px: the root font-size, the UI's scale (app.css). */
export const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/** A Jira URL under the site's /rest/ as the proxy's path, for an <img>; null for anything else (Server's /secure/ avatars). */
export const proxied = (url: string | undefined, site: string | undefined) =>
	url && site && url.startsWith(`${site}/rest/`) ? rest(url.slice(site.length + 6)) : null;

export const initials =(name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]!.toUpperCase())
		.join('');

export const day = (at: string) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function ago(at: string) {
	const m = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
	return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : m < 43200 ? `${Math.floor(m / 1440)}d ago` : day(at);
}

/** A box on screen, as `getBoundingClientRect()` gives it. */
export type Box = { left: number; top: number; right: number; bottom: number };

/**
 * Closes a popover on a press outside `inside()`, a scroll that moves one of them (the popover stays where its owner
 * was), a resize or leaving the window; returns the cleanup. Any other scroll leaves it: a timeline scrolls itself to
 * today when Display switches to it.
 * A phone's keyboard is neither: it changes only the window's height, and iOS scrolls the document (which never scrolls
 * here otherwise) to the field.
 */
export function dismissOn(inside: () => Array<Element | null | undefined>, onclose: () => void, onscroll = onclose): () => void {
	const outside = (e: Event) => e.target !== document && !inside().some((el) => el?.contains(e.target as Node)) && onclose();
	const width = innerWidth;
	const resize = () => innerWidth !== width && onclose();
	const scroll = (e: Event) => e.target !== document && inside().some((el) => el && (e.target as Node).contains(el)) && onscroll();
	addEventListener('pointerdown', outside, true);
	addEventListener('scroll', scroll, true);
	addEventListener('resize', resize);
	addEventListener('blur', onclose);
	return () => {
		removeEventListener('pointerdown', outside, true);
		removeEventListener('scroll', scroll, true);
		removeEventListener('resize', resize);
		removeEventListener('blur', onclose);
	};
}

/** The key of the card or row (`data-key`) in `box` a drag at `e` would land before, the dragged one (`skip`) aside; null: after the last. */
export function dropBefore(e: DragEvent, box: Element, skip?: string): string | null {
	for (const el of box.querySelectorAll<HTMLElement>('[data-key]')) {
		const r = el.getBoundingClientRect();
		if (el.dataset.key !== skip && e.clientY < r.top + r.height / 2) return el.dataset.key!;
	}
	return null;
}

// a date field's value is a day; a datetime's has a time too
export const when = (at: string) => (at.length <= 10 ? new Date(`${at}T00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : day(at));
