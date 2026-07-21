/**
 * usage.ts — per-project cap-share + burn-shape for the /usage drill-down
 * (steal list #13 reframed + #14).
 *
 * Doug is on subscription: dollars are noise, CAP CAPACITY is the scarce
 * resource. "Which project ate the window" is answered as each project's
 * share of observed usage inside the active 5h block and week windows.
 *
 * HONESTY NOTE: Anthropic's true cap weighting is not visible from here.
 * Share is est-price-weighted token consumption (same static map burn uses)
 * — a proxy, labeled as such in the UI. Raw token splits (cache-read /
 * cache-write / uncached-in / output) are exact from transcript usage events.
 */

// @ts-ignore — no @types/node in this project (baseline)
import { readdir, stat, open } from 'fs/promises';
// @ts-ignore
import { homedir } from 'os';
// @ts-ignore
import { join } from 'path';

import { decodeSlugDir } from './paths';

declare const Buffer: any;

interface UsageEvent {
	ts: number;
	inTok: number;
	outTok: number;
	crTok: number; // cache read
	cwTok: number; // cache write
	model: string;
}

export interface TokenShape {
	inTok: number;
	outTok: number;
	crTok: number;
	cwTok: number;
}

export interface ProjectShare {
	project: string;
	sharePct: number; // of est-weighted usage in the window
	weighted: number; // internal weight (est USD) — kept for sorting, not shown
	tokens: TokenShape;
}

export interface UsageWindowReport {
	key: '5h' | 'week';
	sinceTs: number;
	perProject: ProjectShare[];
	shape: TokenShape;
	filesScanned: number;
}

export interface UsageReport {
	generatedAt: number;
	windows: UsageWindowReport[];
	weightingNote: string;
}

// same static pricing burn uses (estate.ts) — duplicated deliberately: this
// module must stay importable without dragging the whole estate spine in
const PRICING: Record<string, { in: number; out: number; cr: number; cw: number }> = {
	opus: { in: 15, out: 75, cr: 1.5, cw: 18.75 },
	sonnet: { in: 3, out: 15, cr: 0.3, cw: 3.75 },
	haiku: { in: 0.8, out: 4, cr: 0.08, cw: 1 }
};
function priceFor(model: string) {
	const m = model.toLowerCase();
	if (m.includes('sonnet')) return PRICING.sonnet;
	if (m.includes('haiku')) return PRICING.haiku;
	return PRICING.opus;
}

// per-file parsed events, memoized by (mtime,size) — the week window touches
// many MB on first scan, near-zero after
const fileCache = new Map<string, { mtimeMs: number; size: number; events: UsageEvent[] }>();
const READ_CAP = 16 * 1024 * 1024; // per-file read ceiling; beyond this the head is dropped

async function eventsOf(path: string, mtimeMs: number, size: number): Promise<UsageEvent[]> {
	const hit = fileCache.get(path);
	if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.events;
	let text: string;
	try {
		const fh = await open(path, 'r');
		try {
			const len = Math.min(size, READ_CAP);
			const buf = Buffer.alloc(len);
			await fh.read(buf, 0, len, Math.max(0, size - len));
			text = buf.toString('utf8');
		} finally {
			await fh.close();
		}
	} catch {
		return [];
	}
	const events: UsageEvent[] = [];
	for (const line of text.split('\n')) {
		if (!line.includes('"usage"')) continue;
		let e: any;
		try {
			e = JSON.parse(line);
		} catch {
			continue; // truncated head line at the read cap — fine
		}
		if (e?.type !== 'assistant') continue;
		const ts = Date.parse(e?.timestamp ?? '');
		const u = e?.message?.usage;
		if (!Number.isFinite(ts) || !u) continue;
		events.push({
			ts,
			inTok: u.input_tokens ?? 0,
			outTok: u.output_tokens ?? 0,
			crTok: u.cache_read_input_tokens ?? 0,
			cwTok: u.cache_creation_input_tokens ?? 0,
			model: e?.message?.model ?? ''
		});
	}
	if (fileCache.size > 512) fileCache.clear();
	fileCache.set(path, { mtimeMs, size, events });
	return events;
}

function projectOf(dirName: string): string {
	return decodeSlugDir(dirName);
}

/** All transcript files (sessions + their subagents — subagents eat cap too). */
async function transcriptFiles(sinceMs: number): Promise<{ path: string; project: string; mtimeMs: number; size: number }[]> {
	const base = join(homedir(), '.claude', 'projects');
	const out: { path: string; project: string; mtimeMs: number; size: number }[] = [];
	let dirs: string[] = [];
	try {
		dirs = await readdir(base);
	} catch {
		return out;
	}
	for (const d of dirs) {
		const project = projectOf(d);
		let entries: string[] = [];
		try {
			entries = await readdir(join(base, d));
		} catch {
			continue;
		}
		for (const f of entries) {
			if (f.endsWith('.jsonl')) {
				try {
					const st = await stat(join(base, d, f));
					if (st.mtimeMs > sinceMs) out.push({ path: join(base, d, f), project, mtimeMs: st.mtimeMs, size: st.size });
				} catch { /* vanished */ }
			} else if (!f.includes('.')) {
				// session subdirectory → subagents/
				const sub = join(base, d, f, 'subagents');
				let subs: string[] = [];
				try {
					subs = await readdir(sub);
				} catch {
					continue;
				}
				for (const sf of subs) {
					if (!sf.endsWith('.jsonl')) continue;
					try {
						const st = await stat(join(sub, sf));
						if (st.mtimeMs > sinceMs) out.push({ path: join(sub, sf), project, mtimeMs: st.mtimeMs, size: st.size });
					} catch { /* vanished */ }
				}
			}
		}
	}
	return out;
}

async function windowReport(key: '5h' | 'week', sinceTs: number): Promise<UsageWindowReport> {
	const files = await transcriptFiles(sinceTs);
	const per = new Map<string, ProjectShare>();
	const shape: TokenShape = { inTok: 0, outTok: 0, crTok: 0, cwTok: 0 };
	let totalWeighted = 0;
	for (const f of files) {
		const events = await eventsOf(f.path, f.mtimeMs, f.size);
		for (const ev of events) {
			if (ev.ts < sinceTs) continue;
			const p = priceFor(ev.model);
			const w =
				(ev.inTok * p.in + ev.outTok * p.out + ev.crTok * p.cr + ev.cwTok * p.cw) / 1_000_000;
			let row = per.get(f.project);
			if (!row) {
				row = { project: f.project, sharePct: 0, weighted: 0, tokens: { inTok: 0, outTok: 0, crTok: 0, cwTok: 0 } };
				per.set(f.project, row);
			}
			row.weighted += w;
			row.tokens.inTok += ev.inTok;
			row.tokens.outTok += ev.outTok;
			row.tokens.crTok += ev.crTok;
			row.tokens.cwTok += ev.cwTok;
			shape.inTok += ev.inTok;
			shape.outTok += ev.outTok;
			shape.crTok += ev.crTok;
			shape.cwTok += ev.cwTok;
			totalWeighted += w;
		}
	}
	const perProject = [...per.values()].sort((a, b) => b.weighted - a.weighted);
	for (const row of perProject) {
		row.sharePct = totalWeighted > 0 ? Math.round((row.weighted / totalWeighted) * 100) : 0;
	}
	return { key, sinceTs, perProject, shape, filesScanned: files.length };
}

let reportCache: { at: number; report: UsageReport } | null = null;
const REPORT_TTL_MS = 120_000;

/** windowStarts: reset instants from the limits feed (resetsAt − window length)
 *  when available; rolling 5h/7d otherwise. */
export async function getUsageReport(starts?: { fiveH?: number; week?: number }): Promise<UsageReport> {
	if (reportCache && Date.now() - reportCache.at < REPORT_TTL_MS) return reportCache.report;
	const now = Date.now();
	const fiveH = starts?.fiveH && starts.fiveH < now ? starts.fiveH : now - 5 * 3600 * 1000;
	const week = starts?.week && starts.week < now ? starts.week : now - 7 * 24 * 3600 * 1000;
	const report: UsageReport = {
		generatedAt: now,
		windows: [await windowReport('5h', fiveH), await windowReport('week', week)],
		weightingNote:
			'share = est-price-weighted tokens observed in local transcripts; Anthropic’s real cap weighting is not visible from here'
	};
	reportCache = { at: now, report };
	return report;
}
