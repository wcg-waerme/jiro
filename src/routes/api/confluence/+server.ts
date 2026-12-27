import { productRequest } from '#lib/server/product-request.ts';
import { confluencePage, ConfluenceError } from '#lib/server/confluence.ts';

export const POST = productRequest('confluence',
	({ cloud, authorization }, input) => confluencePage(cloud, authorization, input),
	error => error instanceof ConfluenceError ? error.status : undefined);
