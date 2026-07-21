import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types.js';
import { isValidSessionId, setSessionName } from '$lib/server/session-names.js';

export const PUT: RequestHandler = async ({ params, request }) => {
	const sessionId = params.sessionid;
	if (!isValidSessionId(sessionId)) {
		throw error(400, 'invalid session id');
	}

	const body = await request.json().catch(() => null);
	if (!body || typeof body.name !== 'string') {
		throw error(400, 'expected { name: string }');
	}

	await setSessionName(sessionId, body.name);
	return json({ ok: true });
};
