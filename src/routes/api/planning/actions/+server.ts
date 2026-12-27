import { productRequest } from '#lib/server/product-request.ts';
import { planningWrite, PlanningError } from '#lib/server/planning-write.ts';

export const POST = productRequest('write',
	({ cloud, authorization }, input, active) => planningWrite(cloud, authorization, input, active),
	error => error instanceof PlanningError ? error.status : undefined);
