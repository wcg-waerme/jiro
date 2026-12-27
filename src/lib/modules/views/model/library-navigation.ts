import { goto } from '$app/navigation';
import { page } from '$app/state';
import { assetId, assetWorkspace, type Asset, type AssetRef } from '#lib/shared/jira/assets.ts';
import { pageId, type DocumentSummary } from '#lib/shared/jira/confluence.ts';

export type Directory = 'documents' | 'objects';
export type Entry = DocumentSummary | Asset;
export type Target = { object?: AssetRef; doc?: string; space?: string; invalid?: boolean };

// Never put object names, search terms or titles in URLs or browser history.
export function openDirectory(kind: Directory, ref?: string) {
	const depth = page.state.menuDepth;
	return goto('/' + kind + (ref ? '#' + ref : ''), {
		reset: false, persistState: true,
		state: { inApp: true, menuDepth: depth === undefined ? undefined : depth + 1 }
	});
}

export function target(kind: Directory, hash: string): Target {
	if (!hash) return {};
	const ref = hash.slice(1);
	if (kind === 'documents') {
		if (ref.startsWith('space-') && pageId(ref.slice(6))) return { space: ref.slice(6) };
		if (pageId(ref)) return { doc: ref };
	} else {
		const [workspaceId, id, ...extra] = ref.split(':');
		if (!extra.length && assetWorkspace.test(workspaceId) && assetId(id)) return { object: { workspaceId, id } };
	}
	return { invalid: true };
}

export const openDocument = (id: string) => openDirectory('documents', id);
export function openEntry(item: Entry) {
	return 'title' in item ? openDocument(item.id) : openDirectory('objects', item.workspaceId + ':' + item.id);
}
