import { Slice } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { webUrl } from '#lib/shared/helpers/links.ts';
import { portableCard } from '#lib/shared/jira/smart-link.ts';
import { safe, toPm, type Adf } from '#lib/shared/jira/adf.ts';

const tags = new Set('div p span a b strong i em s strike del u code pre br hr blockquote h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr th td'.split(' '));

function cardTarget(el: Element) {
	const explicit = el.getAttribute('data-card-url');
	const href = el.getAttribute('href');
	if (explicit !== null && href !== null && explicit !== href) return;
	const type = el.getAttribute('data-node-type') ?? el.getAttribute('data-type');
	const appearance = el.getAttribute('data-card-appearance') ?? type;
	if (explicit === null && !['inline', 'block', 'embed', 'inlineCard', 'blockCard', 'embedCard'].includes(appearance ?? '')) return;
	const url = explicit ?? href;
	if (!webUrl(url)) return;
	const embed = appearance === 'embed' || appearance === 'embedCard';
	const block = embed || appearance === 'block' || appearance === 'blockCard';
	return { url, block, type: embed ? 'embedCard' : block ? 'blockCard' : 'inlineCard' };
}

// Parse in inert template content. Only copy semantic markup into a fresh tree.
// In particular no media URLs, event handlers, raw CSS or serialized ProseMirror
// contexts (data-pm-slice can contain arbitrary node attributes) reach the editor.
export function clipboardHTML(html: string) {
	const source = document.createElement('template');
	source.innerHTML = html;
	const clean = document.createElement('div');
	function copy(node: Node, parent: HTMLElement, depth: number) {
		if (node.nodeType === Node.TEXT_NODE) return parent.append(node.textContent ?? '');
		if (!(node instanceof HTMLElement) || /^(script|style|template|iframe|object|embed|noscript)$/.test(node.localName)) return;
		if (depth > 64) return parent.append(node.textContent ?? '');
		const attr = (name: string) => node.getAttribute(name);
		const kind = attr('data-node-type') ?? attr('data-type');
		const tasks = kind === 'taskList' || node.hasAttribute('data-task-list');
		const item = kind === 'taskItem' || node.hasAttribute('data-task-state');
		const card = cardTarget(node);
		if (card) {
			const atom = document.createElement(card.block ? 'div' : 'span');
			atom.dataset.cardUrl = card.url;
			atom.dataset.nodeType = card.type;
			atom.textContent = card.url;
			return parent.append(atom);
		}
		const href = attr('href');
		const tag = tasks ? 'ul' : item ? 'li' : safe(href) ? 'a' : node.localName;
		if (tag === 'img') return parent.append(attr('alt') ?? '');
		const out = document.createElement(tags.has(tag) ? tag : 'span');
		if (tag === 'a' && safe(href)) out.setAttribute('href', href);
		if (tasks) out.dataset.type = 'taskList';
		if (item) {
			out.dataset.type = 'taskItem';
			out.dataset.checked = String(attr('data-task-state') === 'DONE' || attr('data-checked') === 'true');
		}
		if (tag === 'span' && kind === 'mention' && attr('data-id')) {
			out.dataset.type = 'mention';
			out.dataset.id = attr('data-id')!;
			out.dataset.label = (node.textContent || attr('data-label') || attr('data-text') || '').replace(/^@/, '');
		}
		if (tag === 'ol' && /^\d{1,8}$/.test(attr('start') ?? '')) out.setAttribute('start', attr('start')!);
		if (tag === 'th' || tag === 'td') {
			for (const key of ['colspan', 'rowspan']) {
				if (/^[1-9]\d?$/.test(attr(key) ?? '')) out.setAttribute(key, attr(key)!);
			}
		}
		const style = node.style;
		if (style.fontWeight === 'bold' || Number(style.fontWeight) >= 500) out.style.fontWeight = 'bold';
		if (style.fontStyle === 'italic') out.style.fontStyle = 'italic';
		if (/^(underline|line-through)$/.test(style.textDecorationLine)) out.style.textDecoration = style.textDecorationLine;
		node.childNodes.forEach((child) => copy(child, out, depth + 1));
		if (tag === 'a' && safe(href) && !out.textContent) out.textContent = href;
		parent.append(out);
	}
	source.content.childNodes.forEach((node) => copy(node, clean, 0));
	return clean.innerHTML;
}

// Explicit ADF clipboard data only. Rebuild a portable subset and let the schema
// check its structure. Prefer the HTML/text fallback over copying opaque metadata,
// site-bound files or an incomplete document.
export function clipboardAdf(raw: string) {
	function read(n: Adf, depth = 0): Adf {
		if (depth > 64) throw new Error();
		const { type, attrs } = n;
		switch (type) {
			case 'text': {
				if (!n.text || typeof n.text !== 'string') throw new Error();
				const marks = (n.marks ?? []).flatMap((m): NonNullable<Adf['marks']> => {
					if (m.type === 'link' && safe(m.attrs?.href)) return [{ type: 'link', attrs: { href: m.attrs!.href } }];
					if (['strong', 'em', 'strike', 'underline', 'code'].includes(m.type)) return [{ type: m.type }];
					return [];
				});
				return { type, text: n.text, marks };
			}
			case 'inlineCard':
			case 'blockCard':
			case 'embedCard': {
				const card = portableCard(n);
				if (!card) throw new Error();
				return card;
			}
			case 'mention':
				if (typeof attrs?.id !== 'string' || typeof attrs.text !== 'string') throw new Error();
				return { type, attrs: { id: attrs.id, text: attrs.text } };
			case 'hardBreak':
			case 'rule':
				return { type };
			case 'paragraph':
			case 'heading':
			case 'orderedList':
			case 'bulletList':
			case 'listItem':
			case 'taskList':
			case 'taskItem':
			case 'codeBlock':
			case 'blockquote':
			case 'table':
			case 'tableRow':
			case 'tableHeader':
			case 'tableCell': {
				const out: Adf = { type, content: (n.content ?? []).map((c) => read(c, depth + 1)) };
				if (type === 'tableHeader' || type === 'tableCell') {
					const { colspan = 1, rowspan = 1 } = attrs ?? {};
					if (![colspan, rowspan].every((span) => Number.isInteger(span) && span >= 1 && span <= 99)) throw new Error();
					out.attrs = { colspan, rowspan };
				}
				if (type === 'heading' && Number.isInteger(attrs?.level)) out.attrs = { level: attrs!.level };
				if (type === 'orderedList' && Number.isSafeInteger(attrs?.order)) out.attrs = { order: attrs!.order };
				if (type === 'taskItem') out.attrs = { state: attrs?.state === 'DONE' ? 'DONE' : 'TODO' };
				if (type === 'codeBlock' && typeof attrs?.language === 'string') out.attrs = { language: attrs.language };
				return out;
			}
			default: throw new Error();
		}
	}
	try {
		const adf = JSON.parse(raw);
		if (adf.type === 'doc' && adf.version === 1 && adf.content?.length)
			return toPm({ type: 'doc', content: adf.content.map((n: Adf) => read(n)) });
	} catch { /* malformed or unsupported: use the normal paste path */ }
}

const adfData = (data: DataTransfer) => data.getData('application/vnd.atlaskit.adf+json') ||
	data.getData('application/vnd.atlassian.adf+json') || data.getData('application/x-atlassian-adf');

// Spreadsheets and rich editors can include a PNG rendition of the copied text.
// Prefer editable content and never attach that preview as a separate file.
export function clipboardFiles(data: DataTransfer | null) {
	if (!data?.files.length) return null;
	const raw = adfData(data);
	if (raw && clipboardAdf(raw)) return null;
	const html = data.getData('text/html');
	if (html) {
		const source = document.createElement('template');
		source.innerHTML = html;
		source.content.querySelectorAll('script,style,template,noscript').forEach((el) => el.remove());
		if (source.content.textContent?.trim() || source.content.querySelector('table') ||
			Array.from(source.content.querySelectorAll('[data-card-url],a[href]')).some(cardTarget)) return null;
		// Copy Image can include a URL as plain text alongside the actual file.
		if (source.content.querySelector('img')) return data.files;
	}
	return data.getData('text/plain').trim() ? null : data.files;
}

export function pasteAdf(view: EditorView, data?: DataTransfer | null) {
	if (!data || view.state.selection.$from.parent.type.spec.code) return false;
	const raw = adfData(data);
	let value = raw ? clipboardAdf(raw) : undefined;
	// A bare URL pasted at a caret becomes an inline card. Named hyperlinks, code, selected
	// text and the text alternative of a copied file stay with the native paste path.
	if (!value && !raw && !data.files.length && !data.getData('text/html') && view.state.selection.empty &&
		!(view.state.storedMarks ?? view.state.selection.$from.marks()).some((m) => ['code', 'link'].includes(m.type.name))) {
		const url = data.getData('text/plain').trim();
		if (webUrl(url)) value = toPm({ type: 'doc', content: [{ type: 'inlineCard', attrs: { url } }] });
	}
	if (!value) return false;
	try {
		const doc = view.state.schema.nodeFromJSON(value);
		doc.check();
		const inline = doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph';
		const slice = new Slice(inline ? doc.firstChild!.content : doc.content, 0, 0);
		view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
		return true;
	} catch { return false; }
}
