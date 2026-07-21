import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { dispatchEnabled, killRun } from '$lib/server/dispatch.js';

export const POST: RequestHandler = async ({ params }) => {
	if (!dispatchEnabled()) {
		throw error(403, 'DISPATCH_ENABLED is not set to "1"');
	}

	const result = killRun(params.runid);
	if (!result.ok) {
		throw error(400, result.reason ?? 'kill failed');
	}
	return json({ ok: true });
};
