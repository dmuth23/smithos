/**
 * live.ts — detects running `claude` CLI processes and heuristically matches
 * each one to a session transcript under ~/.claude/projects/<slug>/*.jsonl.
 *
 * Process discovery shells out to `pgrep`/`ps` rather than parsing /proc
 * directly — simpler, and this box has both tools available.
 *
 * MATCHING: the CLI maintains a live registry at ~/.claude/sessions/<pid>.json
 * ({pid, sessionId, cwd, name, kind, status}) — when an entry exists for a
 * discovered pid (and its cwd still matches, guarding pid reuse) the mapping
 * is EXACT and carries the session's real name. Only when the registry has no
 * entry do we fall back to the old heuristic: cwd + "started before, modified
 * since" transcript ordering, which is inherently ambiguous when several
 * `claude` processes share a cwd.
 */

// @ts-ignore — no @types/node in this project (baseline; see CLAUDE.md scope note)
import { readdir, stat, readFile, readlink } from 'fs/promises';
// @ts-ignore
import { homedir } from 'os';
// @ts-ignore
import { join } from 'path';
// @ts-ignore
import { execFile } from 'child_process';
// @ts-ignore
import { promisify } from 'util';
import { projectsRoot } from './paths';

// `process` has no ambient type without @types/node (not installed — out of
// scope for this task); scoped local `any` shim, file-local only.
declare const process: any;

const execFileAsync = promisify(execFile);

export type MatchConfidence = 'exact' | 'likely' | 'ambiguous' | 'none';

export interface LiveProcess {
	pid: number;
	cwd: string;
	project: string; // short display name, decoded from cwd
	rssKb: number;
	etimeS: number; // process uptime in seconds
	uptime: string; // human string like "2d 20h"
	sessionId: string | null; // registry-exact or best-guess transcript match
	name: string | null; // session name from the CLI registry, if any
	confidence: MatchConfidence;
}

export interface LiveSummary {
	processes: LiveProcess[];
	totalRssKb: number;
}

/** Decode a cwd to a short display name (mirrors sessions.ts decodeProjectName). */
function decodeProject(cwd: string): string {
	const projectsBase = projectsRoot();
	if (cwd === projectsBase) return '(root)';
	if (cwd.startsWith(projectsBase + '/')) return cwd.slice(projectsBase.length + 1);
	return cwd;
}

/** Encode a cwd the same way Claude Code does for ~/.claude/projects/<slug>. */
function encodeSlug(cwd: string): string {
	return cwd.replace(/\//g, '-');
}

/** Human uptime string from a seconds count: "2d 20h", "3h 5m", "42m". */
function fmtUptime(totalS: number): string {
	const days = Math.floor(totalS / 86400);
	const hours = Math.floor((totalS % 86400) / 3600);
	const mins = Math.floor((totalS % 3600) / 60);
	if (days > 0) return `${days}d ${hours}h`;
	if (hours > 0) return `${hours}h ${mins}m`;
	return `${mins}m`;
}

interface RegistryEntry {
	sessionId: string;
	name: string | null;
	kind: string; // 'interactive' | 'bg' | ...
}

/** Read the CLI's own session registry for a pid. cwd must match the live
 *  process (pid-reuse guard); returns null when absent/stale/unparseable. */
async function readRegistryEntry(pid: number, cwd: string): Promise<RegistryEntry | null> {
	try {
		const txt = await readFile(join(homedir(), '.claude', 'sessions', `${pid}.json`), 'utf8');
		const d = JSON.parse(txt);
		if (d?.pid !== pid || typeof d?.sessionId !== 'string') return null;
		if (typeof d?.cwd === 'string' && d.cwd !== cwd) return null;
		return {
			sessionId: d.sessionId,
			name: typeof d.name === 'string' && d.name.trim() ? d.name : null,
			kind: typeof d.kind === 'string' ? d.kind : 'interactive'
		};
	} catch {
		return null;
	}
}

/** Find the best-matching transcript file for a process given its cwd + start time. */
async function matchSession(
	cwd: string,
	startedAtMs: number
): Promise<{ sessionId: string | null; candidateCount: number }> {
	const slug = encodeSlug(cwd);
	const dir = join(homedir(), '.claude', 'projects', slug);

	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return { sessionId: null, candidateCount: 0 };
	}

	const jsonl = entries.filter((e: string) => e.endsWith('.jsonl'));
	const candidates: { name: string; mtimeMs: number }[] = [];
	for (const name of jsonl) {
		try {
			const st = await stat(join(dir, name));
			// Only transcripts modified at/after process start are plausible matches.
			if (st.mtimeMs >= startedAtMs - 5000) {
				candidates.push({ name, mtimeMs: st.mtimeMs });
			}
		} catch {
			// skip unreadable
		}
	}
	if (candidates.length === 0) return { sessionId: null, candidateCount: 0 };

	candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const best = candidates[0].name.replace(/\.jsonl$/, '');
	return { sessionId: best, candidateCount: candidates.length };
}

/** Read VmRSS (kB) from /proc/<pid>/status. */
async function readRssKb(pid: number): Promise<number> {
	try {
		const txt = await readFile(`/proc/${pid}/status`, 'utf8');
		const m = txt.match(/^VmRSS:\s+(\d+) kB/m);
		return m ? parseInt(m[1], 10) : 0;
	} catch {
		return 0;
	}
}

/** Enumerate live `claude` processes owned by the current user, matched to sessions. */
export async function getLiveProcesses(): Promise<LiveSummary> {
	let pidLines: string[];
	try {
		const { stdout } = await execFileAsync('pgrep', ['-x', 'claude']);
		pidLines = stdout.split('\n').map((s: string) => s.trim()).filter(Boolean);
	} catch {
		// pgrep exits 1 with no output when there are no matches
		return { processes: [], totalRssKb: 0 };
	}

	const processes: LiveProcess[] = [];
	let totalRssKb = 0;

	// First pass: gather raw process info + cwd, so we can rank same-cwd processes.
	const raw: { pid: number; cwd: string; etimeS: number; startedAtMs: number }[] = [];
	for (const line of pidLines) {
		const pid = parseInt(line, 10);
		if (!Number.isFinite(pid)) continue;

		let cwd: string;
		try {
			cwd = await readlink(`/proc/${pid}/cwd`);
		} catch {
			continue; // process gone, or not ours to read
		}

		// `claude daemon run` shares the comm name but is plumbing, not a
		// session — it produced a bogus home-dir idle card. Skip it.
		try {
			const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
			if (argv[1] === 'daemon') continue;
		} catch {
			// cmdline unreadable — keep the process, worst case is the old behavior
		}

		let etimeS = 0;
		try {
			const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'etimes=']);
			etimeS = parseInt(stdout.trim(), 10) || 0;
		} catch {
			continue;
		}

		raw.push({ pid, cwd, etimeS, startedAtMs: Date.now() - etimeS * 1000 });
	}

	// Group by cwd to flag ambiguous matches when multiple processes share one.
	const byCwd = new Map<string, typeof raw>();
	for (const p of raw) {
		const list = byCwd.get(p.cwd) ?? [];
		list.push(p);
		byCwd.set(p.cwd, list);
	}

	for (const [cwd, group] of byCwd) {
		const rssByPid: Record<number, number> = {};
		for (const p of group) rssByPid[p.pid] = await readRssKb(p.pid);

		for (const p of group) {
			let sessionId: string | null = null;
			let name: string | null = null;
			let confidence: MatchConfidence = 'none';

			const reg = await readRegistryEntry(p.pid, cwd);
			if (reg) {
				sessionId = reg.sessionId;
				name = reg.name;
				confidence = 'exact';
			} else {
				const m = await matchSession(cwd, p.startedAtMs);
				sessionId = m.sessionId;
				if (sessionId) {
					confidence = group.length > 1 || m.candidateCount > 1 ? 'ambiguous' : 'likely';
				}
			}

			const rssKb = rssByPid[p.pid] ?? 0;
			totalRssKb += rssKb;

			processes.push({
				pid: p.pid,
				cwd,
				project: decodeProject(cwd),
				rssKb,
				etimeS: p.etimeS,
				uptime: fmtUptime(p.etimeS),
				sessionId,
				name,
				confidence
			});
		}
	}

	processes.sort((a, b) => b.etimeS - a.etimeS);
	return { processes, totalRssKb };
}

/** Re-verify a pid is actually a `claude` process owned by us, then SIGTERM it.
 *  Returns { ok: true } on success, or { ok: false, reason } — callers should
 *  map `reason === 'not-claude'` to an HTTP 409.
 */
export async function killLiveProcess(pid: number): Promise<{ ok: boolean; reason?: string }> {
	if (!Number.isFinite(pid) || pid <= 0) {
		return { ok: false, reason: 'invalid pid' };
	}

	let comm: string;
	let statusTxt: string;
	try {
		comm = (await readFile(`/proc/${pid}/comm`, 'utf8')).trim();
		statusTxt = await readFile(`/proc/${pid}/status`, 'utf8');
	} catch {
		return { ok: false, reason: 'not-claude' };
	}
	if (comm !== 'claude') {
		return { ok: false, reason: 'not-claude' };
	}
	const uidMatch = statusTxt.match(/^Uid:\s+(\d+)/m);
	const procUid = uidMatch ? parseInt(uidMatch[1], 10) : -1;
	if (procUid !== process.getuid?.()) {
		return { ok: false, reason: 'not-claude' };
	}

	try {
		process.kill(pid, 'SIGTERM');
		return { ok: true };
	} catch (e) {
		return { ok: false, reason: e instanceof Error ? e.message : 'kill failed' };
	}
}
