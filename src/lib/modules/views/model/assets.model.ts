import { atom } from 'nanostores';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';
import { features, me } from '#lib/modules/session/model/session.model.ts';
import type { AssetRef, AssetsPage } from '#lib/shared/jira/assets.ts';

export const assetDialog = atom<{ link?: AssetRef } | null>(null);

export function openAssets(link?: AssetRef) {
	if (features.get().assets) assetDialog.set({ link });
}

export function assetReader() {
	const owner = me.get();
	const current = () => sameSession(owner) && features.get().assets;
	async function read(input: { query: string; startAt: number } | { id: string; workspaceId?: string }, signal: AbortSignal) {
		if (!owner?.oauth || !owner.sessionId || !current()) throw 401;
		const response = await fetch('/api/assets', {
			method: 'POST', cache: 'no-store', signal,
			headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': owner.sessionId },
			body: JSON.stringify(input)
		});
		if (!response.ok) throw response.status;
		const page: AssetsPage = await response.json();
		if (!current()) throw 401;
		if ('id' in input && (page.items.length !== 1 || page.items[0].id !== input.id)) throw 502;
		return page;
	}
	return { current, read };
}
