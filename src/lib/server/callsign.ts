/**
 * callsign.ts — the OS names its own sessions.
 *
 * A card wearing a derived name ("agentic-os-25", a uuid stub) gets a
 * ✦ callsign button. One tap launches a small headless dispatch run (haiku,
 * read-only) that reads the session's transcript and replies with a 2–4 word
 * title; the estate poll pumps finished runs and applies the title to the
 * sidecar name store (top of the display-name chain). No CLI files touched.
 *
 * Pending state lives at var/callsigns.json so a server restart can't
 * orphan a run mid-flight.
 */

// @ts-ignore — no @types/node ambient process type wanted here
import { readFile, writeFile, rename, mkdir } from 'fs/promises';
// @ts-ignore
import { homedir } from 'os';
// @ts-ignore
import { join, dirname } from 'path';

import { launchRun, getMeta, dispatchEnabled } from './dispatch';
import { setSessionName, isValidSessionId } from './session-names';

declare const process: any;

const STATE_PATH = join(process.cwd(), 'var', 'callsigns.json');

interface Callsign {
	runid: string;
	at: string; // ISO launch time
	status: 'pending' | 'done' | 'failed';
	title?: string;
}

type StateMap = Record<string, Callsign>; // keyed by sessionId

async function readState(): Promise<StateMap> {
	try {
		return JSON.parse(await readFile(STATE_PATH, 'utf8')) as StateMap;
	} catch {
		return {};
	}
}

async function writeState(s: StateMap): Promise<void> {
	await mkdir(dirname(STATE_PATH), { recursive: true });
	const tmp = `${STATE_PATH}.tmp-${process.pid}`;
	await writeFile(tmp, JSON.stringify(s, null, 2), 'utf8');
	await rename(tmp, STATE_PATH);
}

/** Does this display name look machine-made? (project-N, uuid stub, = project) */
export function looksDerived(
	name: string | null,
	project: string,
	nameSource: string | null
): boolean {
	if (nameSource === 'derived') return true;
	if (!name) return true;
	if (name === project) return true;
	if (/^[0-9a-f]{8}$/i.test(name)) return true; // uuid stub ("fbd6377e")
	if (new RegExp(`^${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`).test(name)) return true;
	return false;
}

function transcriptPath(cwd: string, sessionId: string): string {
	const slug = cwd.replace(/\//g, '-');
	return join(homedir(), '.claude', 'projects', slug, `${sessionId}.jsonl`);
}

/** Launch a callsign run for a session. Throws on bad input / disabled dispatch. */
export async function launchCallsign(sessionId: string, cwd: string): Promise<string> {
	if (!isValidSessionId(sessionId)) throw new Error('invalid session id');
	if (!dispatchEnabled()) throw new Error('dispatch disabled');

	const state = await readState();
	const cur = state[sessionId];
	if (cur?.status === 'pending') return cur.runid; // idempotent: one at a time

	const tp = transcriptPath(cwd, sessionId);
	const prompt =
		`You are callsignPending a Claude Code session for a dashboard card. ` +
		`Its transcript is the JSONL file at ${tp} — read enough of it to understand ` +
		`the session's main work (the first ~100 lines and the last ~100 lines are ` +
		`usually plenty; user and assistant text fields matter, tool noise does not). ` +
		`Then reply with ONLY the new session title: 2-4 words, Title Case, ` +
		`no quotes, no trailing punctuation, maximum 40 characters. ` +
		`Your entire reply must be the title and nothing else.`;

	const meta = launchRun({
		prompt,
		project: cwd,
		model: 'claude-haiku-4-5-20251001',
		maxTurns: 8,
		fullPerms: false // Read-only work; acceptEdits is plenty
	});

	state[sessionId] = { runid: meta.runid, at: new Date().toISOString(), status: 'pending' };
	await writeState(state);
	return meta.runid;
}

/** Result text → clean title, or null when the run produced garbage. */
function sanitizeTitle(raw: string | null): string | null {
	if (!raw) return null;
	let t = raw.trim();
	// take the last non-empty line — models sometimes preface despite orders
	const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
	if (!lines.length) return null;
	t = lines[lines.length - 1];
	t = t.replace(/^["'“”]+|["'“”.]+$/g, '').replace(/\s+/g, ' ').trim();
	if (!t || t.length > 60) return null;
	return t.slice(0, 48);
}

/** Apply finished callsign runs to the sidecar store. Called per estate poll. */
export async function pumpCallsigns(): Promise<void> {
	const state = await readState();
	let dirty = false;
	for (const [sessionId, c] of Object.entries(state)) {
		if (c.status !== 'pending') continue;
		const meta = getMeta(c.runid);
		if (!meta) {
			c.status = 'failed';
			dirty = true;
			continue;
		}
		if (meta.status === 'running') continue;
		if (meta.status === 'completed') {
			const title = sanitizeTitle(meta.result);
			if (title) {
				await setSessionName(sessionId, title);
				c.status = 'done';
				c.title = title;
			} else {
				c.status = 'failed';
			}
		} else {
			c.status = 'failed'; // errored / killed / unknown
		}
		dirty = true;
	}
	if (dirty) await writeState(state);
}

/** sessionIds with a callsignPending currently in flight (for the button spinner). */
export async function pendingCallsigns(): Promise<Set<string>> {
	const state = await readState();
	return new Set(
		Object.entries(state)
			.filter(([, c]) => c.status === 'pending')
			.map(([id]) => id)
	);
}
