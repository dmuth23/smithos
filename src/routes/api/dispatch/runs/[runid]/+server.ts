import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { dispatchEnabled, getMeta } from '$lib/server/dispatch.js';

export const GET: RequestHandler = async ({ params }) => {
	if (!dispatchEnabled()) {
		throw error(403, 'DISPATCH_ENABLED is not set to "1"');
	}
	const meta = getMeta(params.runid);
	if (!meta) throw error(404, 'run not found');
	return json(meta);
};
