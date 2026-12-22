// Jira Cloud's rich text (ADF, the Atlassian Document Format) to and from Tiptap's JSON. Both are ProseMirror documents,
// so most nodes map one to one, tables and mentions included. What Tiptap has no node or mark for (attachments,
// emoji, text colour…) becomes an opaque atom that holds the original ADF in `adf`: shown, not editable, and written
// back exactly as it came, so editing the text around it loses nothing in Jira. Its `view` is only how it shows.
// A table's, cell's or paragraph's extras Tiptap has no use for (layout, background, alignment) ride along in `adf` too.

import { smartCard } from './smart-link.ts';
import { webUrl } from '#lib/shared/helpers/links.ts';

export type Adf = { type: string; attrs?: Record<string, any>; content?: Adf[]; marks?: Mark[]; text?: string; version?: number };
type Mark = { type: string; attrs?: Record<string, any> };
export type Pm = { type: string; attrs?: Record<string, any>; content?: Pm[]; marks?: Mark[]; text?: string };
/**
 * An issue's attachment, which an ADF `media` names by `mediaId` (Cloud: the media file's id, from where the
 * attachment's content redirects) or, failing that, by its file name.
 */
export type File = { id: string; name: string; mime: string; mediaId?: string };
/** How an opaque atom shows: a file of the issue's, a link, or text. */
export type View = { files?: File[]; href?: string; text?: string; kind?: string; width?: number; caption?: string };

export const mediaUuid = (id: string | null) =>
	id && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : undefined;

/** Strip a signed media redirect down to the UUID in its path. Never inspect query parameters. */
export function redirectedMediaId(location: string | null) {
	if (!location || !URL.canParse(location)) return;
	const url = new URL(location);
	if (url.protocol !== 'https:' || url.username || url.password) return;
	return mediaUuid(url.pathname.match(/^\/file\/([^/]+)(?:\/|$)/)?.[1] ?? null);
}

const NODES: Record<string, string> = {
	paragraph: 'paragraph',
	heading: 'heading',
	bulletList: 'bulletList',
	orderedList: 'orderedList',
	listItem: 'listItem',
	codeBlock: 'codeBlock',
	blockquote: 'blockquote',
	rule: 'horizontalRule',
	hardBreak: 'hardBreak',
	text: 'text',
	table: 'table',
	tableRow: 'tableRow',
	tableHeader: 'tableHeader',
	tableCell: 'tableCell',
	mention: 'mention'
};
const MARKS: Record<string, string> = { strong: 'bold', em: 'italic', code: 'code', strike: 'strike', underline: 'underline', link: 'link' };
const flip = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k]));
const BACK_NODES = flip(NODES);
const BACK_MARKS = flip(MARKS);
const INLINE = new Set(['emoji', 'inlineCard', 'status', 'date', 'mediaInline', 'placeholder', 'inlineExtension']);

/** Only web and mail links: a `javascript:` href never reaches the page. */
export const safe = (href: unknown): href is string => webUrl(href) || (typeof href === 'string' && /^mailto:/i.test(href) && URL.canParse(href));

const text = (t: string, marks?: Mark[]): Pm => ({ type: 'text', text: t, ...(marks?.length ? { marks } : {}) });
const para = (content: Pm[]): Pm => ({ type: 'paragraph', ...(content.length ? { content } : {}) });

/** The text an ADF subtree reads as: what an opaque atom shows of a panel or an expand. */
const plain = (n: Adf): string =>
	n.type === 'text' ? (n.text ?? '') : n.type === 'hardBreak' ? '\n' : [n.attrs?.title, ...(n.content ?? []).map(plain)].filter(Boolean).join(n.content?.some((c) => c.content) ? '\n' : '');

/** Keep explicit lines, including empty ones, when turning a plain Jira field or draft into editable content. */
export function plainDocument(value: string): Pm {
	return { type: 'doc', content: value.split(/\r?\n/).map((text) => ({
		type: 'paragraph', content: text ? [{ type: 'text', text }] : []
	})) };
}

/** ADF to Tiptap JSON; `files` are the issue's attachments, which the document's media are shown from. */
export function toPm(adf: Adf | null | undefined, files: File[] = [], missingHref?: string): Pm {
	// by media id (most pasted media come without a name), else by name
	function find(a?: Record<string, any>) {
		const id = typeof a?.id === 'string' ? a.id.toLowerCase() : '';
		const exact = id && (files.find((f) => f.mediaId?.toLowerCase() === id && f.name === a?.alt) ?? files.find((f) => f.mediaId?.toLowerCase() === id));
		if (exact) return exact;
		// Two different screenshots may share a name. Never substitute one for the other.
		const named = files.filter((f) => a?.alt && f.name === a.alt);
		return named.length === 1 && (!id || !named[0].mediaId) ? named[0] : undefined;
	}
	const media = (n: Adf): (File | undefined)[] => (n.type === 'media' || n.type === 'mediaInline' ? [find(n.attrs)] : (n.content ?? []).flatMap(media));

	function view(n: Adf): View {
		const matches = media(n);
		const found = matches.filter((f) => f !== undefined);
		if (found.length) {
			const caption = n.content?.find((c) => c.type === 'caption');
			const width = n.type === 'mediaSingle' && n.attrs?.widthType !== 'pixel' ? Number(n.attrs?.width) : 0;
			const missing = matches.length > found.length && safe(missingHref) ? { href: missingHref, text: 'Open missing attachments in Jira' } : {};
			return { files: found, ...missing, ...(caption && { caption: plain(caption) }), ...(width > 0 && width <= 100 && { width }) };
		}
		const card = smartCard(n);
		if (card) return { href: card.url, text: card.title || card.url || 'Smart link' };
		if (n.type === 'date') return { text: new Date(Number(n.attrs?.timestamp)).toLocaleDateString(undefined, { timeZone: 'UTC' }) };
		if (n.type === 'emoji') return { text: n.attrs?.text || n.attrs?.shortName || '' };
		if (n.type === 'status') return { text: n.attrs?.text ?? '', kind: 'status' };
		if (/^media/.test(n.type)) {
			const name = n.attrs?.alt || n.content?.find((c) => c.type === 'media')?.attrs?.alt || 'attachment';
			return safe(missingHref) ? { href: missingHref, text: `Open ${name} in Jira`, kind: 'missing' } : { text: name, kind: 'missing' };
		}
		return { text: plain(n).trim(), kind: n.type };
	}
	const opaque = (n: Adf, inline: boolean): Pm => ({ type: inline ? 'adfInline' : 'adfBlock', attrs: { adf: n, view: view(n) } });

	function marks(ms: Mark[] = []): Mark[] {
		const out: Mark[] = [];
		const other: Mark[] = [];
		for (const m of ms) {
			const type = Object.hasOwn(MARKS, m.type) ? MARKS[m.type] : undefined;
			if (type === 'link' && safe(m.attrs?.href)) out.push({ type, attrs: { href: m.attrs!.href, ...carry(m, 'href') } });
			else if (type && type !== 'link') out.push({ type });
			else other.push(m); // text colour, sub/superscript, annotations, a link Jiro won't render
		}
		if (other.length) out.push({ type: 'adfMarks', attrs: { marks: other } });
		return out;
	}

	function inline(n: Adf): Pm[] {
		switch (n.type) {
			case 'text':
				return n.text ? [text(n.text, marks(n.marks))] : [];
			case 'hardBreak':
				return [{ type: 'hardBreak' }];
			case 'mention':
				return [{ type: 'mention', attrs: { ...carry(n, 'id', 'text'), id: n.attrs?.id, label: String(n.attrs?.text ?? '').replace(/^@/, '') || null } }];
			default:
				return [opaque(n, true)];
		}
	}

	// Preserve Jira attributes the editor does not own (e.g. localId) and alignment/indentation marks.
	function carry(n: Adf, ...handled: string[]) {
		const attrs = Object.fromEntries(Object.entries(n.attrs ?? {}).filter(([k]) => !handled.includes(k)));
		const adf = { ...(Object.keys(attrs).length && { attrs }), ...(n.marks?.length && { marks: n.marks }) };
		return Object.keys(adf).length ? { adf } : {};
	}

	// a task list's item, its id kept: ADF's holds inline content, Tiptap's a paragraph
	const task = (content: Pm[], checked: boolean, localId?: string): Pm => ({ type: 'taskItem', attrs: { checked, adf: localId ? { localId } : null }, content });

	function block(n: Adf): Pm[] {
		const kids = () => (n.content ?? []).flatMap(block);
		switch (n.type) {
			case 'paragraph':
				return [{ ...para((n.content ?? []).flatMap(inline)), ...(n.marks?.length || n.attrs ? { attrs: carry(n) } : {}) }];
			case 'heading':
				return [{ type: 'heading', attrs: { level: Math.min(6, Math.max(1, n.attrs?.level ?? 1)), ...carry(n, 'level') }, content: (n.content ?? []).flatMap(inline) }];
			case 'bulletList':
			case 'blockquote':
				return [{ type: NODES[n.type], attrs: carry(n), content: kids() }];
			case 'panel': {
				const { panelType = 'info', ...rest } = n.attrs ?? {};
				const content = kids();
				return [{ type: 'panel', attrs: { panelType, adf: Object.keys(rest).length ? rest : null }, content: content.length ? content : [para([])] }];
			}
			case 'expand':
			case 'nestedExpand': {
				const { title = '', ...rest } = n.attrs ?? {};
				const content = kids();
				return [{ type: 'expand', attrs: { title, nested: n.type === 'nestedExpand', adf: Object.keys(rest).length ? rest : null }, content: content.length ? content : [para([])] }];
			}
			case 'taskList': {
				// a nested task list follows the item it belongs to, in ADF; in Tiptap it is inside that item
				const items: Pm[] = [];
				for (const c of n.content ?? []) {
					if (c.type === 'taskItem') items.push(task([para((c.content ?? []).flatMap(inline))], c.attrs?.state === 'DONE', c.attrs?.localId));
					else if (c.type === 'taskList') (items.at(-1) ?? items[items.push(task([para([])], false)) - 1]).content!.push(...block(c));
				}
				return items.length ? [{ type: 'taskList', attrs: { adf: n.attrs?.localId ? { localId: n.attrs.localId } : null }, content: items }] : [];
			}
			case 'listItem': {
				// a list item opens with a paragraph in Tiptap; ADF lets it open with a code block or a media
				const content = kids();
				return [{ type: 'listItem', attrs: carry(n), content: content[0]?.type === 'paragraph' ? content : [para([]), ...content] }];
			}
			case 'orderedList':
				return [{ type: 'orderedList', attrs: { ...carry(n, 'order'), start: n.attrs?.order ?? 1 }, content: kids() }];
			case 'codeBlock':
				return [{ type: 'codeBlock', attrs: { ...carry(n, 'language'), language: n.attrs?.language ?? null }, content: (n.content ?? []).filter((t) => t.text).map((t) => text(t.text!)) }];
			case 'rule':
				return [{ type: 'horizontalRule', attrs: carry(n) }];
			case 'table':
				return [{ type: 'table', attrs: { adf: n.attrs ?? null }, content: (n.content ?? []).map((row) => ({ type: 'tableRow', attrs: carry(row), content: (row.content ?? []).map(cell) })) }];
			default:
				// a stray inline node at block level is wrapped; anything else is one opaque block
				return INLINE.has(n.type) ? [para([opaque(n, true)])] : [opaque(n, false)];
		}
	}

	function cell(c: Adf): Pm {
		const { colspan = 1, rowspan = 1, colwidth = null, ...rest } = c.attrs ?? {};
		const content = (c.content ?? []).flatMap(block);
		return { type: c.type === 'tableHeader' ? 'tableHeader' : 'tableCell', attrs: { colspan, rowspan, colwidth, adf: Object.keys(rest).length ? rest : null }, content: content.length ? content : [para([])] };
	}

	const content = (adf?.content ?? []).flatMap(block);
	return { type: 'doc', content: content.length ? content : [para([])] };
}

/** Tiptap JSON to ADF; null for an empty document (Jira's "no description"). */
export function toAdf(doc: Pm): Adf | null {
	function marks(ms: Mark[] = []): Mark[] | undefined {
		let out = ms.flatMap((m): Mark[] => {
			if (m.type === 'adfMarks') return m.attrs?.marks ?? [];
			if (m.type === 'link') return safe(m.attrs?.href) ? [{ type: 'link', attrs: { ...m.attrs?.adf?.attrs, href: m.attrs.href } }] : [];
			return Object.hasOwn(BACK_MARKS, m.type) ? [{ type: BACK_MARKS[m.type] }] : [];
		});
		// ADF lets code combine with a link only: Jira refuses bold code
		if (out.some((m) => m.type === 'code')) out = out.filter((m) => m.type === 'code' || m.type === 'link');
		return out.length ? out : undefined;
	}
	// Pasting an existing task or splitting a list can duplicate a local id. Jira needs one per node.
	const ids = new Set<string>();
	function id(n: Pm): string {
		const previous = n.attrs?.adf?.localId;
		const next = previous && !ids.has(previous) ? previous : crypto.randomUUID();
		ids.add(next);
		return next;
	}
	/** A Tiptap task list as ADF's: an item's paragraphs as its inline content, a list inside it after it. */
	function tasks(n: Pm): Adf {
		const content = (n.content ?? []).flatMap((item): Adf[] => {
			const [lines, lists] = [(item.content ?? []).filter((c) => c.type === 'paragraph'), (item.content ?? []).filter((c) => c.type === 'taskList')];
			const inline = lines.flatMap((p, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(p.content ?? [])]).map(node).filter((c): c is Adf => !!c);
			return [{ type: 'taskItem', attrs: { localId: id(item), state: item.attrs?.checked ? 'DONE' : 'TODO' }, ...(inline.length ? { content: inline } : {}) }, ...lists.map(tasks)];
		});
		return { type: 'taskList', attrs: { localId: id(n) }, content };
	}
	function node(n: Pm): Adf | null {
		if (n.type === 'adfBlock' || n.type === 'adfInline') return n.attrs?.adf ?? null;
		if (n.type === 'taskList') return tasks(n);
		const kids = () => (n.content ?? []).map(node).filter((c): c is Adf => !!c);
		if (n.type === 'panel') return { type: 'panel', attrs: { ...n.attrs?.adf, panelType: n.attrs?.panelType ?? 'info' }, content: kids() };
		if (n.type === 'expand') return { type: n.attrs?.nested ? 'nestedExpand' : 'expand', attrs: { ...n.attrs?.adf, title: n.attrs?.title ?? '' }, content: kids() };
		const type = BACK_NODES[n.type];
		if (!type) return null;
		if (type === 'text') return n.text ? { type, text: n.text, ...(marks(n.marks) ? { marks: marks(n.marks) } : {}) } : null;
		if (type === 'mention') return { type, attrs: { ...n.attrs?.adf?.attrs, id: n.attrs?.id, text: `@${n.attrs?.label ?? ''}` } };
		const out: Adf = { type };
		if (type === 'heading') out.attrs = { level: n.attrs?.level ?? 1 };
		if (type === 'orderedList' && (n.attrs?.start ?? 1) !== 1) out.attrs = { order: n.attrs!.start };
		if (type === 'codeBlock' && n.attrs?.language) out.attrs = { language: n.attrs.language };
		if (type === 'table' && n.attrs?.adf) out.attrs = n.attrs.adf;
		if (type === 'tableCell' || type === 'tableHeader') {
			const a = { ...n.attrs?.adf, ...(n.attrs?.colspan > 1 && { colspan: n.attrs!.colspan }), ...(n.attrs?.rowspan > 1 && { rowspan: n.attrs!.rowspan }), ...(n.attrs?.colwidth && { colwidth: n.attrs!.colwidth }) };
			if (Object.keys(a).length) out.attrs = a;
		}
		if (type !== 'table' && type !== 'tableHeader' && type !== 'tableCell') {
			if (n.attrs?.adf?.attrs) out.attrs = { ...n.attrs.adf.attrs, ...out.attrs };
			if (n.attrs?.adf?.marks) out.marks = n.attrs.adf.marks;
		}
		let content = (n.content ?? []).map(node).filter((c): c is Adf => !!c);
		// the empty paragraph Tiptap needs before a list item's code block or media is not Jira's
		if (type === 'listItem' && content.length > 1 && content[0].type === 'paragraph' && !content[0].content) content = content.slice(1);
		if (content.length) out.content = content;
		return out;
	}
	const blocks = (doc.content ?? []).map(node).filter((c): c is Adf => !!c);
	if (blocks.every((b) => b.type === 'paragraph' && !b.content && !b.marks)) return null;
	return { type: 'doc', version: 1, content: blocks };
}

/** A caption holds inline content directly. Its editor holds exactly one paragraph. */
export function captionDoc(media: Adf): Pm {
	const caption = media.content?.find((n) => n.type === 'caption');
	return toPm({ type: 'doc', content: [{ type: 'paragraph', content: caption?.content }] });
}

/** Replace just this caption, leaving Jira's original media and any extra children in place. */
export function withCaption(media: Adf, doc: Pm): Adf {
	const content = [...(media.content ?? [])];
	const index = content.findIndex((n) => n.type === 'caption');
	const inline = toAdf(doc)?.content?.[0]?.content;
	if (inline?.length) {
		const caption = { ...content[index], type: 'caption', content: inline };
		if (index === -1) content.push(caption);
		else content[index] = caption;
	} else if (index >= 0) content.splice(index, 1);
	return { ...media, content };
}

/**
 * A Tiptap node for a file just attached to the issue: Jira's media node by the file's media id (an image or video on
 * its own, another file as a card), shown from the file like any other media.
 */
export function mediaNode(f: File, mediaId: string): Pm {
	const media: Adf = { type: 'media', attrs: { type: 'file', id: mediaId, collection: '', alt: f.name } };
	const single = /^(image|video)\//.test(f.mime);
	return { type: 'adfBlock', attrs: { adf: single ? { type: 'mediaSingle', attrs: { layout: 'center' }, content: [media] } : { type: 'mediaGroup', content: [media] }, view: { files: [f] } } };
}
