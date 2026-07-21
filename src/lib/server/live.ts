/**
 * live.ts — enumerates running Claude Code sessions.
 *
 * DISCOVERY is registry-first: the CLI maintains ~/.claude/sessions/<pid>.json
 * ({pid, sessionId, cwd, name, kind, status}) for every live session, and that
 * is the primary source — each entry is verified against /proc (pid alive,
 * cwd matches — pid-reuse guard) and yields an EXACT sessionId + real name.
 * This matters because `pgrep -x claude` is no longer sufficient: CLI ≥2.1.206
 * can spawn processes whose comm is the version string ("2.1.206"), invisible
 * to a name-based pgrep — that was the "renamed session vanished" bug.
 *
 * pgrep + the old heuristic (cwd + "started before, modified since" transcript
 * ordering) survive only as a FALLBACK for claude processes that predate the
 * registry; that path is inherently ambiguous when several share a cwd.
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
	nameSource: string | null; // 'derived' = CLI auto-name ("proj-16"), not human
	kind: 'interactive' | 'bg'; // registry kind; fallback-discovered = interactive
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
	nameSource: string | null; // 'derived' = CLI auto-name, not a human choice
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
		// Agent-tool child processes register with an `agent` field — they
		// already render inside their parent card's agent fold; a top-level
		// card would be a duplicate.
		if (typeof d?.agent === 'string') return null;
		return {
			sessionId: d.sessionId,
			name: typeof d.name === 'string' && d.name.trim() ? d.name : null,
			nameSource: typeof d.nameSource === 'string' ? d.nameSource : null,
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

/** Live cwd of a pid, or null if the process is gone / unreadable. */
async function procCwd(pid: number): Promise<string | null> {
	try {
		return await readlink(`/proc/${pid}/cwd`);
	} catch {
		return null;
	}
}

/** Process uptime in seconds via ps; 0 when unreadable. */
async function procEtimeS(pid: number): Promise<number> {
	try {
		const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-o', 'etimes=']);
		return parseInt(stdout.trim(), 10) || 0;
	} catch {
		return 0;
	}
}

/** Enumerate live Claude Code sessions owned by the current user. */
export async function getLiveProcesses(): Promise<LiveSummary> {
	const processes: LiveProcess[] = [];
	const seen = new Set<number>();
	let totalRssKb = 0;

	// PASS 1 — the registry IS the session list. One json per live pid; a file
	// whose pid is dead or whose cwd no longer matches /proc is stale and skipped.
	let regFiles: string[] = [];
	try {
		regFiles = await readdir(join(homedir(), '.claude', 'sessions'));
	} catch {
		// no registry dir (old CLI) — fallback pass covers everything
	}
	for (const f of regFiles) {
		if (!f.endsWith('.json')) continue;
		const pid = parseInt(f, 10);
		if (!Number.isFinite(pid) || seen.has(pid)) continue;
		const cwd = await procCwd(pid);
		if (!cwd) continue; // dead pid → stale registry file
		const reg = await readRegistryEntry(pid, cwd);
		if (!reg) continue; // cwd mismatch (pid reuse) or unparseable
		seen.add(pid);
		const etimeS = await procEtimeS(pid);
		const rssKb = await readRssKb(pid);
		totalRssKb += rssKb;
		processes.push({
			pid,
			cwd,
			project: decodeProject(cwd),
			rssKb,
			etimeS,
			uptime: fmtUptime(etimeS),
			sessionId: reg.sessionId,
			name: reg.name,
			nameSource: reg.nameSource,
			kind: reg.kind === 'bg' ? 'bg' : 'interactive',
			confidence: 'exact'
		});
	}

	// PASS 2 — pgrep fallback for claude processes with no registry entry
	// (pre-registry CLI versions). Heuristic transcript match, old caveats apply.
	let pidLines: string[] = [];
	try {
		const { stdout } = await execFileAsync('pgrep', ['-x', 'claude']);
		pidLines = stdout.split('\n').map((s: string) => s.trim()).filter(Boolean);
	} catch {
		// pgrep exits 1 with no output when there are no matches
	}

	const raw: { pid: number; cwd: string; etimeS: number; startedAtMs: number }[] = [];
	for (const line of pidLines) {
		const pid = parseInt(line, 10);
		if (!Number.isFinite(pid) || seen.has(pid)) continue;

		const cwd = await procCwd(pid);
		if (!cwd) continue; // process gone, or not ours to read

		// `claude daemon run` shares the comm name but is plumbing, not a
		// session — it produced a bogus home-dir idle card. Skip it.
		// Same for Agent-tool children (--agent flag): they live inside their
		// parent card's agent fold, never as top-level cards.
		try {
			const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0');
			if (argv[1] === 'daemon' || argv.includes('--agent')) continue;
		} catch {
			// cmdline unreadable — keep the process, worst case is the old behavior
		}

		const etimeS = await procEtimeS(pid);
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
		for (const p of group) {
			let sessionId: string | null = null;
			let confidence: MatchConfidence = 'none';

			const m = await matchSession(cwd, p.startedAtMs);
			sessionId = m.sessionId;
			if (sessionId) {
				confidence = group.length > 1 || m.candidateCount > 1 ? 'ambiguous' : 'likely';
			}

			const rssKb = await readRssKb(p.pid);
			totalRssKb += rssKb;

			processes.push({
				pid: p.pid,
				cwd,
				project: decodeProject(cwd),
				rssKb,
				etimeS: p.etimeS,
				uptime: fmtUptime(p.etimeS),
				sessionId,
				name: null,
				nameSource: null,
				kind: 'interactive',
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
		// CLI ≥2.1.206 can run with comm = version string; trust the pid only if
		// the CLI's own registry claims it.
		try {
			const txt = await readFile(join(homedir(), '.claude', 'sessions', `${pid}.json`), 'utf8');
			const d = JSON.parse(txt);
			if (d?.pid !== pid) return { ok: false, reason: 'not-claude' };
		} catch {
			return { ok: false, reason: 'not-claude' };
		}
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
