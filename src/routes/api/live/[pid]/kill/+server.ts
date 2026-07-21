import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { killLiveProcess } from '$lib/server/live.js';

export const POST: RequestHandler = async ({ params }) => {
	const pid = parseInt(params.pid, 10);
	const result = await killLiveProcess(pid);
	if (!result.ok) {
		if (result.reason === 'not-claude') {
			throw error(409, 'pid is not a claude process owned by this user');
		}
		throw error(400, result.reason ?? 'kill failed');
	}
	return json({ ok: true });
};
