import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getLimits } from '$lib/server/limits';

/** GET /api/limits — plan usage windows (5h block / weekly / model-scoped).
 *  Server-side 60s cache; token never leaves the box. */
export const GET: RequestHandler = async () => {
	return json(await getLimits());
};
