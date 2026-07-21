/**
 * dispatch.ts — headless claude run management for spec D4d.
 *
 * Spawns `claude -p --output-format stream-json --verbose` per run.
 * Stdout is streamed to var/runs/<runid>.jsonl; meta to var/runs/<runid>.meta.json.
 * Processes are children of the server — runs survive page navigation.
 * On module load, any "running" run not in the activeRuns Map is marked "unknown"
 * (server restart orphan recovery).
 */

import { spawn } from 'child_process';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore — no @types/node in this project (baseline)
import { homedir } from 'os';
import { randomUUID } from 'crypto';

// var/runs/ relative to project root (process.cwd() when server starts)
const RUNS_DIR = join(process.cwd(), 'var', 'runs');
mkdirSync(RUNS_DIR, { recursive: true });

// ── types ────────────────────────────────────────────────────────────────────

export interface RunUsage {
	inputTokens: number;
	outputTokens: number;
	cacheReadInputTokens: number;
	cacheCreationInputTokens: number;
	totalCostUsd: number;
}

export interface RunMeta {
	runid: string;
	prompt: string;
	project: string; // absolute path used as cwd
	model: string;
	budget?: number; // legacy --max-budget-usd (pre-convergence metas only)
	maxTurns?: number; // --max-turns guardrail (replaces $ budget on subscription)
	permMode?: 'acceptEdits' | 'bypass'; // headless permission stance
	resumeOf?: string | null; // sessionId this run continued (Done-card follow-up)
	sessionId?: string | null; // transcript identity — runs ARE sessions (convergence)
	started: string; // ISO 8601
	ended?: string | null; // ISO 8601, stamped when the stream flushes
	pid: number | null;
	status: 'running' | 'completed' | 'error' | 'killed' | 'unknown';
	exitCode: number | null;
	result: string | null; // text from the result event
	usage: RunUsage | null;
}

// ── module-level active-run registry ─────────────────────────────────────────

/** pid for every process we've spawned this server lifetime */
const activeRuns = new Map<string, number>();

// ── helpers ───────────────────────────────────────────────────────────────────

export function dispatchEnabled(): boolean {
	return process.env.DISPATCH_ENABLED === '1';
}

function metaPath(runid: string): string {
	return join(RUNS_DIR, `${runid}.meta.json`);
}

export function jsonlPath(runid: string): string {
	return join(RUNS_DIR, `${runid}.jsonl`);
}

function writeMeta(meta: RunMeta): void {
	writeFileSync(metaPath(meta.runid), JSON.stringify(meta, null, 2), 'utf8');
}

function readMetaFile(runid: string): RunMeta | null {
	const p = metaPath(runid);
	if (!existsSync(p)) return null;
	try {
		return JSON.parse(readFileSync(p, 'utf8')) as RunMeta;
	} catch {
		return null;
	}
}

/** Verify a pid looks like a claude process via /proc/pid/cmdline (Linux). */
function isClaude(pid: number): boolean {
	try {
		const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
		return cmdline.toLowerCase().includes('claude');
	} catch {
		return false;
	}
}

// ── orphan recovery on module load ───────────────────────────────────────────

function markOrphans(): void {
	if (!existsSync(RUNS_DIR)) return;
	try {
		for (const f of readdirSync(RUNS_DIR)) {
			if (!f.endsWith('.meta.json')) continue;
			try {
				const m = JSON.parse(readFileSync(join(RUNS_DIR, f), 'utf8')) as RunMeta;
				if (m.status === 'running') {
					m.status = 'unknown';
					writeFileSync(join(RUNS_DIR, f), JSON.stringify(m, null, 2), 'utf8');
				}
			} catch { /* ignore */ }
		}
	} catch { /* ignore */ }
}

markOrphans();

// ── public API ────────────────────────────────────────────────────────────────

export interface LaunchOptions {
	prompt: string;
	project: string; // absolute path
	model: string;
	maxTurns: number; // guardrail in turns, not dollars (Doug is on subscription)
	fullPerms: boolean; // true → --dangerously-skip-permissions (per-run escalation)
	resumeSessionId?: string | null; // continue an existing session's context
}

export function launchRun(opts: LaunchOptions): RunMeta {
	const runid = randomUUID();

	const meta: RunMeta = {
		runid,
		prompt: opts.prompt,
		project: opts.project,
		model: opts.model,
		maxTurns: opts.maxTurns,
		permMode: opts.fullPerms ? 'bypass' : 'acceptEdits',
		resumeOf: opts.resumeSessionId ?? null,
		sessionId: null,
		started: new Date().toISOString(),
		ended: null,
		pid: null,
		status: 'running',
		exitCode: null,
		result: null,
		usage: null
	};
	writeMeta(meta);

	const args = [
		...(opts.resumeSessionId ? ['--resume', opts.resumeSessionId] : []),
		'-p', opts.prompt,
		'--output-format', 'stream-json',
		'--verbose',
		'--model', opts.model,
		'--max-turns', String(opts.maxTurns),
		// acceptEdits: file edits allowed, arbitrary bash still gated — the
		// unattended default (Doug 2026-07-20); bypass is per-run escalation
		...(opts.fullPerms ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits'])
	];

	// systemd's user-session PATH misses ~/.local/bin where claude lives —
	// resolve explicitly rather than trusting the environment
	const claudeBin = existsSync(join(homedir(), '.local', 'bin', 'claude'))
		? join(homedir(), '.local', 'bin', 'claude')
		: 'claude';

	const child = spawn(claudeBin, args, {
		cwd: opts.project,
		stdio: ['ignore', 'pipe', 'ignore'],
		detached: false
	});

	// an unhandled 'error' event here is an uncaught exception that takes the
	// WHOLE SERVER down (observed live: ENOENT → systemd restart). Absorb it.
	child.on('error', (err: any) => {
		activeRuns.delete(runid);
		const cur = readMetaFile(runid) ?? meta;
		cur.status = 'error';
		cur.ended = new Date().toISOString();
		cur.result = `failed to launch: ${err?.message ?? err}`;
		writeMeta(cur);
	});

	if (child.pid) {
		meta.pid = child.pid;
		activeRuns.set(runid, child.pid);
		writeMeta(meta);
	}

	const out = createWriteStream(jsonlPath(runid), { flags: 'w' });
	child.stdout.pipe(out);

	// convergence linchpin: the init event names the session this run IS —
	// capture it once off the live stream (the pipe above still owns the file)
	let sidDone = false;
	let sidAcc = '';
	child.stdout.on('data', (chunk: any) => {
		if (sidDone) return;
		sidAcc += chunk.toString('utf8');
		const nl = sidAcc.indexOf('\n');
		if (nl < 0) {
			if (sidAcc.length > 65536) sidDone = true; // init line absurdly long — give up
			return;
		}
		sidDone = true;
		try {
			const e = JSON.parse(sidAcc.slice(0, nl));
			if (typeof e?.session_id === 'string' && e.session_id) {
				const cur = readMetaFile(runid) ?? meta;
				cur.sessionId = e.session_id;
				writeMeta(cur);
			}
		} catch {
			// malformed first line — run still works, just unlinked
		}
	});

	// Capture exit code via closure so it's available when the WriteStream flushes.
	let exitCode: number | null = null;
	child.on('close', (code) => {
		exitCode = code ?? null;
		activeRuns.delete(runid);
		// Don't read the JSONL here — the WriteStream may not have flushed yet.
		// Finalize inside out.on('finish') which fires after the last byte is on disk.
		out.end();
	});

	// 'finish' fires after all data is flushed to the OS — safe to read the file.
	out.on('finish', () => {
		const finalMeta = readMetaFile(runid) ?? { ...meta };
		finalMeta.exitCode = exitCode;
		finalMeta.ended = new Date().toISOString();

		// Extract result + usage from the JSONL result event
		try {
			const content = readFileSync(jsonlPath(runid), 'utf8');
			for (const line of content.split('\n')) {
				if (!line.trim()) continue;
				try {
					const evt = JSON.parse(line);
					if (evt.type === 'result') {
						finalMeta.result = typeof evt.result === 'string' ? evt.result : null;
						if (evt.usage) {
							finalMeta.usage = {
								inputTokens: evt.usage.input_tokens ?? 0,
								outputTokens: evt.usage.output_tokens ?? 0,
								cacheReadInputTokens: evt.usage.cache_read_input_tokens ?? 0,
								cacheCreationInputTokens: evt.usage.cache_creation_input_tokens ?? 0,
								totalCostUsd: evt.total_cost_usd ?? 0
							};
						}
						finalMeta.status = evt.is_error ? 'error' : 'completed';
						break;
					}
				} catch { /* ignore bad lines */ }
			}
		} catch { /* ignore */ }

		if (finalMeta.status === 'running') {
			finalMeta.status = exitCode === 0 ? 'completed' : 'error';
		}

		writeMeta(finalMeta);
	});

	return meta;
}

export function listRuns(): RunMeta[] {
	if (!existsSync(RUNS_DIR)) return [];
	const metas: RunMeta[] = [];
	try {
		for (const f of readdirSync(RUNS_DIR)) {
			if (!f.endsWith('.meta.json')) continue;
			try {
				const m = JSON.parse(readFileSync(join(RUNS_DIR, f), 'utf8')) as RunMeta;
				// Sync in-memory state: running + not in activeRuns = orphaned
				if (m.status === 'running' && !activeRuns.has(m.runid)) {
					m.status = 'unknown';
				}
				metas.push(m);
			} catch { /* ignore */ }
		}
	} catch { /* ignore */ }
	return metas.sort((a, b) => b.started.localeCompare(a.started));
}

export function getMeta(runid: string): RunMeta | null {
	const m = readMetaFile(runid);
	if (!m) return null;
	if (m.status === 'running' && !activeRuns.has(runid)) m.status = 'unknown';
	return m;
}

/**
 * Read raw JSONL event objects from byte offset.
 * nextByte advances only to the end of the last *complete* line so that a
 * partially-written trailing chunk is never silently skipped.
 */
export function readEvents(
	runid: string,
	fromByte: number
): { events: unknown[]; nextByte: number } {
	const p = jsonlPath(runid);
	if (!existsSync(p)) return { events: [], nextByte: 0 };
	try {
		const buf = readFileSync(p);
		if (fromByte >= buf.length) return { events: [], nextByte: buf.length };
		const slice = buf.slice(fromByte);

		// Find the byte position of the last newline so we don't try to parse
		// a partial JSON line that is still being written.
		const lastNl = slice.lastIndexOf(0x0a /* '\n' */);
		if (lastNl < 0) return { events: [], nextByte: fromByte }; // no complete line yet

		const complete = slice.slice(0, lastNl + 1).toString('utf8');
		const nextByte = fromByte + lastNl + 1;

		const events: unknown[] = [];
		for (const line of complete.split('\n')) {
			if (!line.trim()) continue;
			try { events.push(JSON.parse(line)); } catch { /* ignore */ }
		}
		return { events, nextByte };
	} catch {
		return { events: [], nextByte: fromByte };
	}
}

export function killRun(runid: string): { ok: boolean; reason?: string } {
	const meta = readMetaFile(runid);
	if (!meta) return { ok: false, reason: 'run not found' };
	if (meta.status !== 'running') return { ok: false, reason: `run status is "${meta.status}"` };
	if (!meta.pid) return { ok: false, reason: 'no pid recorded' };

	const trackedPid = activeRuns.get(runid);
	if (trackedPid !== meta.pid) {
		return { ok: false, reason: 'pid not in active map (may be orphaned)' };
	}
	if (!isClaude(meta.pid)) {
		return { ok: false, reason: 'pid does not look like a claude process' };
	}

	try {
		process.kill(meta.pid, 'SIGTERM');
		meta.status = 'killed';
		writeMeta(meta);
		activeRuns.delete(runid);
		return { ok: true };
	} catch (e: unknown) {
		return { ok: false, reason: String(e) };
	}
}
