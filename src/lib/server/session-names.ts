/**
 * session-names.ts — custom display names for sessions, plus an auto-label
 * fallback sourced from ~/.claude/history.jsonl.
 *
 * Custom names are a small sidecar JSON file at var/session-names.json,
 * keyed by session UUID, so renaming never touches Claude Code's own
 * transcript/history files. Written atomically (temp file + rename).
 */

// @ts-ignore — no @types/node in this project (baseline; see CLAUDE.md scope note)
import { readFile, writeFile, rename, mkdir } from 'fs/promises';
// @ts-ignore
import { createReadStream } from 'fs';
// @ts-ignore
import { createInterface } from 'readline';
// @ts-ignore
import { homedir } from 'os';
// @ts-ignore
import { join, dirname } from 'path';

// `process` has no ambient type without @types/node (not installed — out of
// scope for this task); scoped local `any` shim, file-local only.
declare const process: any;

const NAMES_PATH = join(process.cwd(), 'var', 'session-names.json');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSessionId(id: string): boolean {
	return UUID_RE.test(id);
}

/** Read the custom-name map; returns {} if the file doesn't exist yet. */
export async function readSessionNames(): Promise<Record<string, string>> {
	try {
		const txt = await readFile(NAMES_PATH, 'utf8');
		return JSON.parse(txt) as Record<string, string>;
	} catch {
		return {};
	}
}

/** Set (or, if name is blank, delete) a session's custom name. Atomic write. */
export async function setSessionName(sessionId: string, name: string): Promise<void> {
	if (!isValidSessionId(sessionId)) {
		throw new Error('invalid session id');
	}
	const names = await readSessionNames();
	const trimmed = name.trim();
	if (trimmed) {
		names[sessionId] = trimmed;
	} else {
		delete names[sessionId];
	}

	await mkdir(dirname(NAMES_PATH), { recursive: true });
	const tmpPath = `${NAMES_PATH}.tmp-${process.pid}`;
	await writeFile(tmpPath, JSON.stringify(names, null, 2), 'utf8');
	await rename(tmpPath, NAMES_PATH);
}

/** Auto-label cache: last non-slash-command `display` per sessionId from history.jsonl. */
let autoLabelCache: Record<string, string> | null = null;

async function buildAutoLabels(): Promise<Record<string, string>> {
	const historyPath = join(homedir(), '.claude', 'history.jsonl');
	const labels: Record<string, string> = {};

	let rl;
	try {
		rl = createInterface({
			input: createReadStream(historyPath, { encoding: 'utf8' }),
			crlfDelay: Infinity
		});
	} catch {
		return labels;
	}

	for await (const line of rl) {
		if (!line.trim()) continue;
		let rec: Record<string, unknown>;
		try {
			rec = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue;
		}
		const sessionId = rec.sessionId as string | undefined;
		const display = rec.display as string | undefined;
		if (!sessionId || !display) continue;
		if (display.trim().startsWith('/')) continue; // skip slash commands
		labels[sessionId] = display.length > 80 ? display.slice(0, 80) + '…' : display;
	}
	return labels;
}

/** Best display name for a session: custom name if set, else auto-label, else null. */
export async function getSessionName(sessionId: string): Promise<string | null> {
	const names = await readSessionNames();
	if (names[sessionId]) return names[sessionId];

	if (!autoLabelCache) autoLabelCache = await buildAutoLabels();
	return autoLabelCache[sessionId] ?? null;
}

/** Bulk variant used by the sessions page: avoids re-reading history.jsonl per session. */
export async function getSessionNames(
	sessionIds: string[]
): Promise<Record<string, string | null>> {
	const names = await readSessionNames();
	if (!autoLabelCache) autoLabelCache = await buildAutoLabels();

	const out: Record<string, string | null> = {};
	for (const id of sessionIds) {
		out[id] = names[id] ?? autoLabelCache[id] ?? null;
	}
	return out;
}
