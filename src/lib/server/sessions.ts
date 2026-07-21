/**
 * sessions.ts — reads ~/.claude/projects/ to build the sessions & spend monitor.
 *
 * Each subdirectory of ~/.claude/projects/ encodes a project path (slashes → dashes).
 * Inside each project dir, top-level *.jsonl files are session transcripts.
 * Assistant messages carry a `usage` object; we accumulate token totals and
 * compute cost-share and cache-health verdicts matching cache_analyze.py semantics.
 *
 * PRIVACY: only metadata and usage numbers are extracted — no transcript text content.
 * PERFORMANCE: files are read line-by-line via readline; capped at MAX_PER_PROJECT.
 */

import { createReadStream } from 'fs';
import { readdir, stat } from 'fs/promises';
import { createInterface } from 'readline';
import { homedir } from 'os';
import { join } from 'path';
import { projectsRoot } from './paths';

/** Maximum sessions returned per project (most recent first). */
const MAX_PER_PROJECT = 5;

/** Idle gap (seconds) that counts as a cold resume for re-warm tracking. */
const GAP_THRESHOLD_S = 60 * 60; // 1 hour — matches cache_analyze.py default

// Cost weights from cache_analyze.py (lines 29-33):
// base uncached input = 1.0; cache-read = 0.1x; 5m-write = 1.25x; 1h-write = 2.0x; output = 5x
const W_INPUT = 1.0;
const W_CR = 0.1;
const W_CC5M = 1.25;
const W_CC1H = 2.0;
const W_OUT = 5.0;

// Tripwire thresholds from cache_analyze.py (lines 35-39):
const TRIP_REWARM_COST = 0.10;
const TRIP_WRITE_SHARE = 0.45;
const WATCH_REWARM_COST = 0.07;
const WATCH_WRITE_SHARE = 0.40;

export interface TokenTotals {
	input: number;
	cacheRead: number;
	cacheWrite: number; // total cache_creation_input_tokens
	output: number;
	turns: number; // assistant messages with billed usage
}

export interface CostShare {
	read: number; // fraction of total cost
	write: number;
	output: number;
	uncached: number;
}

export type Verdict = 'PASS' | 'WATCH' | 'TRIP';

export interface SessionInfo {
	sessionId: string; // filename stem (UUID)
	project: string; // human-decoded project name
	projectSlug: string; // raw encoded dir name
	fileSizeBytes: number;
	lastModified: string; // ISO
	messageCount: number; // user + assistant turns
	tokens: TokenTotals;
	costShare: CostShare;
	verdict: Verdict;
}

export interface ProjectGroup {
	project: string;
	projectSlug: string;
	sessions: SessionInfo[];
}

export interface SessionsSummary {
	totalSessions: number;
	totalTokens: TokenTotals;
	projectGroups: ProjectGroup[];
}

/** Decode a project slug to a display name.
 *  <projectsRoot slug>-foo  →  foo
 *  <projectsRoot slug>      →  (root)
 */
function decodeProjectName(slug: string): string {
	const projectsBase = projectsRoot();
	const slugBase = projectsBase.replace(/\//g, '-');
	if (slug === slugBase) return '(root)';
	if (slug.startsWith(slugBase + '-')) return slug.slice(slugBase.length + 1);
	return slug; // fallback: unknown encoding
}

/** Parse a single session JSONL file line-by-line, returning stats or null if no usage found. */
async function readSessionFile(
	filePath: string,
	fileSizeBytes: number,
	lastModified: string,
	project: string,
	projectSlug: string
): Promise<SessionInfo | null> {
	const sessionId = filePath.split('/').pop()!.replace(/\.jsonl$/, '');

	let messageCount = 0;
	const tokens: TokenTotals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, turns: 0 };

	// Accumulated cost components (per-turn, matching cache_analyze.py rows_for+summarize)
	let costRead = 0;
	let costWrite = 0;
	let costInp = 0;
	let costOut = 0;
	let costTotal = 0;

	// Cold-resume re-warm tracking
	let prevTs: Date | null = null;
	let rewarmCost = 0;

	const rl = createInterface({
		input: createReadStream(filePath, { encoding: 'utf8' }),
		crlfDelay: Infinity
	});

	for await (const line of rl) {
		if (!line.trim()) continue;
		let record: Record<string, unknown>;
		try {
			record = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue;
		}

		const type = record.type as string | undefined;

		if (type === 'user' || type === 'assistant') messageCount++;

		if (type !== 'assistant') continue;

		const msg = record.message as Record<string, unknown> | undefined;
		if (!msg) continue;
		const usage = msg.usage as Record<string, unknown> | undefined;
		if (!usage || !('input_tokens' in usage)) continue;

		const inp = (usage.input_tokens as number) || 0;
		const cr = (usage.cache_read_input_tokens as number) || 0;
		const cc = (usage.cache_creation_input_tokens as number) || 0;
		const out = (usage.output_tokens as number) || 0;
		const cco = usage.cache_creation as Record<string, number> | undefined;
		const cc1h = cco?.ephemeral_1h_input_tokens || 0;
		const cc5m = cco?.ephemeral_5m_input_tokens || 0;

		// Per-turn cost accumulation — matches cache_analyze.py lines 70-72:
		// use cc1h/cc5m split when available; fall back to weighting all cc at 1h rate.
		const turnWrite = (cc1h + cc5m) > 0 ? (cc5m * W_CC5M + cc1h * W_CC1H) : cc * W_CC1H;
		const turnRead = cr * W_CR;
		const turnInp = inp * W_INPUT;
		const turnOut = out * W_OUT;
		const turnCost = turnRead + turnWrite + turnInp + turnOut;

		// Cold-resume re-warm: cache-write on a turn after a long idle gap
		const tsRaw = record.timestamp as string | undefined;
		const ts = tsRaw ? new Date(tsRaw) : null;
		if (ts && prevTs) {
			const gapS = (ts.getTime() - prevTs.getTime()) / 1000;
			if (gapS > GAP_THRESHOLD_S) {
				rewarmCost += (cc1h + cc5m) > 0 ? cc1h * W_CC1H + cc5m * W_CC5M : cc * W_CC1H;
			}
		}
		if (ts) prevTs = ts;

		costRead += turnRead;
		costWrite += turnWrite;
		costInp += turnInp;
		costOut += turnOut;
		costTotal += turnCost;
		tokens.input += inp;
		tokens.cacheRead += cr;
		tokens.cacheWrite += cc;
		tokens.output += out;
		tokens.turns++;
	}

	// Zero-usage sessions (metadata-only, no billed turns) are skipped — matches
	// cache_analyze.py: `if not rows: return None`
	if (tokens.turns === 0) return null;

	const safeTotal = costTotal || 1;
	const costShare: CostShare = {
		read: costRead / safeTotal,
		write: costWrite / safeTotal,
		output: costOut / safeTotal,
		uncached: costInp / safeTotal
	};

	const rewarmShare = rewarmCost / safeTotal;
	let verdict: Verdict;
	if (rewarmShare > TRIP_REWARM_COST || costShare.write > TRIP_WRITE_SHARE) {
		verdict = 'TRIP';
	} else if (rewarmShare > WATCH_REWARM_COST || costShare.write > WATCH_WRITE_SHARE) {
		verdict = 'WATCH';
	} else {
		verdict = 'PASS';
	}

	return {
		sessionId,
		project,
		projectSlug,
		fileSizeBytes,
		lastModified,
		messageCount,
		tokens,
		costShare,
		verdict
	};
}

/** Public entry point: enumerate sessions across all project dirs, newest first, capped per project. */
export async function getSessions(): Promise<SessionsSummary> {
	const projectsDir = join(homedir(), '.claude', 'projects');
	const totalTokens: TokenTotals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, turns: 0 };
	const projectGroups: ProjectGroup[] = [];

	let slugs: string[];
	try {
		slugs = await readdir(projectsDir);
	} catch {
		return { totalSessions: 0, totalTokens, projectGroups };
	}

	for (const slug of slugs.sort()) {
		const slugPath = join(projectsDir, slug);

		// Stat the entry; skip non-directories and the memory subdirs
		let isDir = false;
		try {
			const st = await stat(slugPath);
			isDir = st.isDirectory();
		} catch {
			continue;
		}
		if (!isDir) continue;

		// List *.jsonl files at the top level only (non-recursive — subagent/ dirs are excluded)
		let files: string[];
		try {
			const entries = await readdir(slugPath);
			files = entries.filter((e) => e.endsWith('.jsonl'));
		} catch {
			continue;
		}
		if (files.length === 0) continue;

		// Stat each file for mtime, then sort newest first, cap at MAX_PER_PROJECT
		const statted: { name: string; mtime: number; size: number }[] = [];
		for (const name of files) {
			try {
				const st = await stat(join(slugPath, name));
				statted.push({ name, mtime: st.mtimeMs, size: st.size });
			} catch {
				// skip unreadable
			}
		}
		statted.sort((a, b) => b.mtime - a.mtime);
		const capped = statted.slice(0, MAX_PER_PROJECT);

		const project = decodeProjectName(slug);
		const sessions: SessionInfo[] = [];

		for (const f of capped) {
			try {
				const info = await readSessionFile(
					join(slugPath, f.name),
					f.size,
					new Date(f.mtime).toISOString(),
					project,
					slug
				);
				if (!info) continue;
				sessions.push(info);

				totalTokens.input += info.tokens.input;
				totalTokens.cacheRead += info.tokens.cacheRead;
				totalTokens.cacheWrite += info.tokens.cacheWrite;
				totalTokens.output += info.tokens.output;
				totalTokens.turns += info.tokens.turns;
			} catch {
				// skip unreadable or truncated file
			}
		}

		if (sessions.length > 0) {
			projectGroups.push({ project, projectSlug: slug, sessions });
		}
	}

	const totalSessions = projectGroups.reduce((n, g) => n + g.sessions.length, 0);
	return { totalSessions, totalTokens, projectGroups };
}
