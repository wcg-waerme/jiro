import { productRequest } from '#lib/server/product-request.ts';
import { assetsPage, AssetsError } from '#lib/server/assets.ts';

export const POST = productRequest('assets',
	({ cloud, authorization }, input) => assetsPage(cloud, authorization, input),
	error => error instanceof AssetsError ? error.status : undefined);
