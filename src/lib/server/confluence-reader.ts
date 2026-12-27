import type { Adf } from '#lib/shared/jira/adf.ts';
import { destination } from '#lib/shared/helpers/links.ts';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const textMarks = new Set(['strong', 'em', 'code', 'strike', 'underline']);
const containers = new Set([
	'paragraph', 'heading', 'blockquote', 'panel', 'bulletList', 'listItem', 'orderedList', 'taskList', 'taskItem',
	'codeBlock', 'expand', 'nestedExpand', 'table', 'tableRow', 'tableHeader', 'tableCell', 'layoutSection', 'layoutColumn'
]);

// Rebuild the subset the shared renderer can display without fetching resources.
// Raw macro payloads, user identifiers, embedded media and provider HTML never leave the server.
export function documentBody(nodes: unknown[], site: string) {
	let partial = false;
	let budget = 5000;
	function skip(): [] {
		partial = true;
		return [];
	}
	function link(value: unknown) {
		if (typeof value !== 'string' || value.length > 2048) return;
		return destination(value.startsWith('/wiki/') ? site + value : value)?.href;
	}
	function marks(values: unknown) {
		const result: NonNullable<Adf['marks']> = [];
		if (!Array.isArray(values)) return result;
		for (const mark of values) {
			if (!object(mark) || typeof mark.type !== 'string' || result.some(m => m.type === mark.type)) continue;
			if (textMarks.has(mark.type)) result.push({ type: mark.type });
			if (mark.type === 'link') {
				const href = object(mark.attrs) && link(mark.attrs.href);
				if (href) result.push({ type: 'link', attrs: { href } });
				else partial = true;
			}
		}
		return result;
	}
	function children(content: unknown[], depth: number) {
		const out: Adf[] = [];
		for (const item of content) {
			if (--budget < 0 || depth > 24) {
				partial = true;
				break;
			}
			out.push(...read(item, depth));
		}
		return out;
	}
	function read(value: unknown, depth: number): Adf[] {
		if (!object(value) || typeof value.type !== 'string') return skip();
		const { type } = value;
		const attrs = object(value.attrs) ? value.attrs : {};
		if (type === 'text' && typeof value.text === 'string') {
			const text = value.text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ' ');
			const style = marks(value.marks);
			return text ? [{ type, text, ...(style.length && { marks: style }) }] : [];
		}
		if (type === 'hardBreak' || type === 'rule') return [{ type }];
		if (type === 'inlineCard' || type === 'blockCard') {
			const url = link(attrs.url);
			if (!url) return skip();
			return [{ type, attrs: { url } }];
		}
		if (!containers.has(type)) return skip();
		const content = Array.isArray(value.content) ? children(value.content, depth + 1) : [];
		if (type === 'layoutSection' || type === 'layoutColumn') return content;
		const block: Adf = { type, content };
		if (type === 'heading' && typeof attrs.level === 'number' && Number.isInteger(attrs.level))
			block.attrs = { level: Math.min(6, Math.max(1, attrs.level)) };
		if (type === 'taskItem') block.attrs = { state: attrs.state === 'DONE' ? 'DONE' : 'TODO' };
		if (type === 'orderedList' && typeof attrs.order === 'number' && Number.isSafeInteger(attrs.order) && attrs.order > 0)
			block.attrs = { order: attrs.order };
		if ((type === 'expand' || type === 'nestedExpand') && typeof attrs.title === 'string')
			block.attrs = { title: attrs.title.slice(0, 512) };
		if (type === 'panel' && typeof attrs.panelType === 'string' && ['info', 'note', 'warning', 'error', 'success'].includes(attrs.panelType))
			block.attrs = { panelType: attrs.panelType };
		if (type === 'tableCell' || type === 'tableHeader') {
			for (const key of ['colspan', 'rowspan']) {
				const span = attrs[key];
				if (typeof span === 'number' && Number.isInteger(span) && span > 1 && span <= 100) (block.attrs ??= {})[key] = span;
			}
		}
		return [block];
	}
	const body: Adf = { type: 'doc', version: 1, content: children(nodes, 1) };
	return { body, partial };
}
