import { json, error } from '@sveltejs/kit';
import { homedir } from 'os';
import { join } from 'path';
import { existsSync } from 'fs';
import type { RequestHandler } from './$types.js';
import { dispatchEnabled, launchRun, listRuns } from '$lib/server/dispatch.js';
import { getLiveProcesses } from '$lib/server/live';

// haiku ID confirmed from live stream-json output; sonnet/opus use documented
// aliases; fable for the rare run that needs the chief-tier model.
const ALLOWED_MODELS = [
	'claude-haiku-4-5-20251001',
	'sonnet',
	'opus',
	'claude-fable-5'
];

function expandHome(p: string): string {
	if (p.startsWith('~/')) return join(homedir(), p.slice(2));
	return p;
}

export const GET: RequestHandler = async () => {
	if (!dispatchEnabled()) {
		throw error(403, 'DISPATCH_ENABLED is not set to "1"');
	}
	return json(listRuns());
};

export const POST: RequestHandler = async ({ request }) => {
	if (!dispatchEnabled()) {
		throw error(403, 'DISPATCH_ENABLED is not set to "1"');
	}

	let body: Record<string, unknown>;
	try {
		body = await request.json();
	} catch {
		throw error(400, 'invalid JSON body');
	}

	const {
		prompt,
		project,
		model = 'claude-haiku-4-5-20251001',
		maxTurns = 30,
		fullPerms = false,
		resumeSessionId = null
	} = body as {
		prompt?: string;
		project?: string;
		model?: string;
		maxTurns?: number;
		fullPerms?: boolean;
		resumeSessionId?: string | null;
	};

	if (!prompt?.trim()) throw error(400, 'prompt is required');
	if (!project) throw error(400, 'project is required');
	if (!ALLOWED_MODELS.includes(model ?? '')) {
		throw error(400, `model must be one of: ${ALLOWED_MODELS.join(', ')}`);
	}
	const turns = Math.max(1, Math.min(100, Math.round(Number(maxTurns) || 30)));

	const absPath = expandHome(project);
	if (!existsSync(absPath)) {
		throw error(400, `project path does not exist: ${absPath}`);
	}

	if (resumeSessionId) {
		if (!/^[0-9a-f-]{36}$/i.test(resumeSessionId)) {
			throw error(400, 'resumeSessionId must be a session UUID');
		}
		// a session whose process is still alive cannot be resumed twice —
		// fail loud here instead of letting the run die on the conflict
		const live = await getLiveProcesses();
		if (live.processes.some((p) => p.sessionId === resumeSessionId)) {
			throw error(409, 'that session is still running — resume conflicts with the live process');
		}
	}

	const meta = launchRun({
		prompt: prompt.trim(),
		project: absPath,
		model: model ?? 'claude-haiku-4-5-20251001',
		maxTurns: turns,
		fullPerms: Boolean(fullPerms),
		resumeSessionId: resumeSessionId || null
	});

	return json(meta, { status: 201 });
};
