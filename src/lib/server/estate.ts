/**
 * estate.ts — the cockpit landing's data spine (increment 2).
 *
 * Aggregates: live sessions with STATE classification (needs-you / running /
 * idle), estimated burn rate, "since you last opened" delta, and the search
 * index for the command field.
 *
 * STATE IS A HEURISTIC (30-BUILD-PLAN inc-3 design, built early): the last
 * message-event in a session transcript tells us what the session is doing —
 * an assistant message ending in a tool_use with no tool_result after it and
 * a stale mtime means the session is almost certainly waiting on a permission
 * prompt. Positive-case validation happens at increment 3's blocked-session
 * test; until then states carry the same "heuristic" caveat as live.ts match.
 *
 * BURN IS AN ESTIMATE: usage events in the last 60 min × a static pricing map
 * (per-MTok USD). Unknown models are priced as Opus. Label it "est" in UI.
 */

// @ts-ignore — no @types/node in this project (baseline; see CLAUDE.md scope note)
import { readFile, writeFile, rename, mkdir, open, stat, readdir } from 'fs/promises';
// @ts-ignore
import { homedir, cpus } from 'os';
// @ts-ignore
import { join, dirname } from 'path';
// @ts-ignore
import { execFile } from 'child_process';
// @ts-ignore
import { promisify } from 'util';

import { getLiveProcesses, type LiveProcess } from './live';
import { decodeSlugDir } from './paths';
import { getSessionNames, readSessionNames } from './session-names';
import { looksDerived, pumpCallsigns, pendingCallsigns } from './callsign';
import { getProjects, type DomainGroup } from './projects';
import { getEfforts } from './efforts';
import { getSkills } from './skills';
import { listRuns } from './dispatch';

declare const process: any;
// Buffer is a Node global; no @types/node in this project (baseline)
declare const Buffer: any;

const VISIT_PATH = join(process.cwd(), 'var', 'cockpit-visit.json');

const execFileAsync = promisify(execFile);

// ---- tmux attachability (terminal hatch, inc 7) ----
// A session card earns ATTACH only when its claude process lives inside a tmux
// pane: map pane pid → tmux session name, then walk the claude pid's ppid chain
// a few hops looking for a pane pid. Plain desk sessions correctly match
// nothing — no fake buttons (R-ATTACH, 50-TERMINAL-FALLBACK.md tier model).
let tmuxCache: { at: number; panes: Map<number, string> } | null = null;
async function tmuxPanes(): Promise<Map<number, string>> {
	if (tmuxCache && Date.now() - tmuxCache.at < 10_000) return tmuxCache.panes;
	const panes = new Map<number, string>();
	try {
		const { stdout } = await execFileAsync('tmux', [
			'list-panes',
			'-a',
			'-F',
			'#{pane_pid} #{session_name}'
		]);
		for (const line of String(stdout).trim().split('\n')) {
			const sp = line.indexOf(' ');
			if (sp > 0) panes.set(Number(line.slice(0, sp)), line.slice(sp + 1));
		}
	} catch {
		// no tmux server running — nothing attachable
	}
	tmuxCache = { at: Date.now(), panes };
	return panes;
}

async function ppidOf(pid: number): Promise<number | null> {
	try {
		const st = await readFile(`/proc/${pid}/stat`, 'utf8');
		// ppid is the 2nd field after the (comm), which may itself contain spaces
		const after = st.slice(st.lastIndexOf(')') + 2).split(' ');
		return Number(after[1]) || null;
	} catch {
		return null;
	}
}

// ---- per-cwd uncommitted diff stat (steal list #3: "+31 −1" chip) ----
// Working-tree churn of the session's project = "how big is what it's doing".
// Cached per cwd, 15s TTL — several sessions often share one cwd.
const diffCache = new Map<string, { at: number; add: number | null; del: number | null }>();
async function gitDiffStat(cwd: string | null): Promise<{ add: number | null; del: number | null }> {
	if (!cwd) return { add: null, del: null };
	const hit = diffCache.get(cwd);
	if (hit && Date.now() - hit.at < 15_000) return hit;
	let add: number | null = null;
	let del: number | null = null;
	try {
		const { stdout } = await execFileAsync('git', ['-C', cwd, 'diff', '--shortstat', 'HEAD']);
		const s = String(stdout);
		if (s.trim() === '') {
			add = 0;
			del = 0;
		} else {
			add = Number(/(\d+) insertion/.exec(s)?.[1] ?? 0);
			del = Number(/(\d+) deletion/.exec(s)?.[1] ?? 0);
		}
	} catch {
		// not a git repo / no HEAD yet — chip just doesn't render
	}
	const entry = { at: Date.now(), add, del };
	if (diffCache.size > 256) diffCache.clear();
	diffCache.set(cwd, entry);
	return entry;
}

async function tmuxSessionFor(pid: number, panes: Map<number, string>): Promise<string | null> {
	if (panes.size === 0) return null;
	let cur: number | null = pid;
	for (let i = 0; i < 6 && cur && cur > 1; i++) {
		const hit = panes.get(cur);
		if (hit) return hit;
		cur = await ppidOf(cur);
	}
	return null;
}

// ---- pricing (USD per MTok; static map, revisit on price changes) ----
const PRICING: Record<string, { in: number; out: number; cr: number; cw: number }> = {
	opus: { in: 15, out: 75, cr: 1.5, cw: 18.75 },
	sonnet: { in: 3, out: 15, cr: 0.3, cw: 3.75 },
	haiku: { in: 0.8, out: 4, cr: 0.08, cw: 1 }
};
function priceFor(model: string | undefined) {
	const m = (model ?? '').toLowerCase();
	if (m.includes('sonnet')) return PRICING.sonnet;
	if (m.includes('haiku')) return PRICING.haiku;
	return PRICING.opus; // opus, fable, unknown → priced as opus
}

// ---- types ----

export type SessionState = 'needs-you' | 'running' | 'idle';

// how the session was launched — grouping axis for the board (steal list #6).
// cockpit = dispatched from this app · tmux = attachable via the terminal hatch ·
// desk = plain terminal on the box (no tmux ancestry)
export type SessionSource = 'cockpit' | 'tmux' | 'desk';

export interface EstateSession {
	pid: number;
	sessionId: string | null;
	name: string; // display name (custom > auto-label > project)
	project: string;
	state: SessionState;
	why: string; // human one-liner for the card
	promptPreview: string | null; // the pending tool call awaiting approval
	lastText: string | null; // last assistant prose — "where were we"
	lastUserText: string | null; // last thing Doug typed — the other half of "where were we"
	rcUrl: string | null; // exact-session Remote Control deep-link (null → use list)
	tmuxSession: string | null; // tmux session name when attachable via the hatch
	ctxTokens: number | null; // current context size in tokens
	ctxPct: number | null; // % of window (null when window unknown for the model)
	diffAdd: number | null; // uncommitted insertions in the session's project
	diffDel: number | null; // uncommitted deletions
	usdPerHr: number | null; // est burn, this session, last hour
	source: SessionSource;
	tokPerMin: number | null; // context-growth velocity — runaway-loop detector (#12)
	pulse: number[] | null; // per-segment tok/min over the velocity window — card heartbeat sparkline
	conflictWith: string[]; // other live sessions in the same dirty repo (#19)
	agents: AgentInfo[]; // subagents fanned out under this session (#18)
	uptime: string;
	rssKb: number;
	mtimeAgoS: number | null;
	confidence: string;
	kind: 'interactive' | 'bg'; // bg = headless/app-bridge process (registry kind)
	nameDerived: boolean; // machine-made name → card offers ✦ callsign
	callsignPending: boolean; // a callsign run is in flight for this session
}

// a transcript with no live process behind it — the "Done" tier of the board.
// Exists so the landing shows EVERYTHING (Doug 2026-07-20), folded by default.
export interface RecentSession {
	sessionId: string;
	project: string;
	name: string;
	cwd: string | null; // absolute path from the transcript — feeds the continue link
	mtimeAgoS: number;
	ctxTokens: number | null;
	ctxPct: number | null;
	runStatus: string | null; // when a dispatch run produced this session: its outcome
	runResult: string | null; // clamped result text from that run
}

// one KPI-strip sample per minute — feeds the stat-atom micro-sparklines (#5)
export interface KpiSample {
	at: number;
	total: number;
	needsYou: number;
	running: number;
	burn: number;
}

export interface HostVitals {
	load1: number;
	cores: number;
	ramPct: number;
	diskPct: number;
}

// one subagent under a live session (#18 — the card's expandable tree)
export interface AgentInfo {
	id: string;
	// NOTE: the transcript's `slug` is session-scoped (verified 2026-07-20),
	// so the dispatch prompt is the only honest per-agent label
	prompt: string; // clamped dispatch ask — "what was it sent to do"
	working: boolean; // transcript written to in the last 90s
	elapsedS: number; // first event → last write
	agoS: number; // since last write
	lastText: string | null; // latest output line — "what is it doing"
}

export interface EstateDelta {
	sinceTs: number | null; // null on first ever visit
	runsCompleted: number;
	runsFailed: number;
	newSessions: string[]; // display names appeared since last visit
	goneSessions: string[]; // display names gone since last visit
	spentUsdEst: number | null; // null when last visit is outside the scan window
}

export interface EstateSummary {
	now: number;
	burnUsdPerHr: number;
	burnIsEst: true;
	sessions: EstateSession[];
	recent: RecentSession[]; // done sessions (last 48h, no live process), newest first
	kpiHistory: KpiSample[]; // ~last hour of strip samples, oldest first
	counts: { total: number; running: number; needsYou: number; idle: number };
	delta: EstateDelta;
	tiles: {
		projects: number;
		skills: number;
		efforts: number;
		runs24hOk: number;
		runs24hFailed: number;
		totalRssKb: number;
		gitDirty: number;
		gitUnpushed: number;
	};
	search: SearchItem[];
	termUrl: string | null; // terminal hatch base URL (env TERM_URL; null → hatch hidden)
	owner: string | null; // display name for the greeting (env OWNER_NAME; null → "operator")
	vitals: HostVitals;
}

export interface SearchItem {
	kind: 'session' | 'project' | 'skill' | 'effort' | 'action';
	label: string;
	sub: string;
	href: string | null; // null → client scrolls to the session card
	sessionPid?: number;
}

// ---- transcript tail classification ----

const NOISE_TYPES = new Set([
	'attachment',
	'last-prompt',
	'ai-title',
	'mode',
	'permission-mode',
	'file-history-snapshot',
	'queue-operation',
	'system'
]);

interface TailInfo {
	lastMsg: 'assistant-tool' | 'assistant-text' | 'user' | 'unknown';
	toolName: string | null;
	toolInput: string | null; // human preview of the pending tool call
	lastText: string | null; // most recent assistant prose — "where were we"
	lastUserText: string | null; // most recent thing Doug actually typed
	title: string | null; // session title from transcript (custom-title > ai-title)
	ctxTokens: number | null; // latest context size (input + cache read + cache write)
	ctxPct: number | null; // % of window — only when the model's window is known
	mtimeAgoS: number;
}

// context window by model id — % is shown only when this returns a number.
// 1m-window variants marked in the id; fable window unpublished → tokens only.
function ctxWindowFor(model: string | null): number | null {
	if (!model) return null;
	const m = model.toLowerCase();
	if (m.includes('[1m]') || m.includes('-1m')) return 1_000_000;
	if (m.includes('opus') || m.includes('sonnet') || m.includes('haiku')) return 200_000;
	return null;
}

/** Extract genuine typed-by-the-user prose from a user event (not tool_results,
 *  not command/caveat/system wrappers), trimmed to preview length. */
function userProseFrom(e: any): string | null {
	const c = e?.message?.content;
	let txt = '';
	if (typeof c === 'string') txt = c;
	else if (Array.isArray(c)) {
		for (const b of c) {
			if (b?.type === 'tool_result') return null; // tool round-trip, not typing
			if (b?.type === 'text' && (b?.text ?? '').trim()) {
				txt = b.text;
				break;
			}
		}
	}
	txt = txt.trim();
	if (!txt || txt.startsWith('<') || txt.startsWith('Caveat:') || txt.startsWith('[Request interrupted'))
		return null;
	const clean = txt.replace(/\s+/g, ' ');
	return clean.length > 180 ? clean.slice(0, 180) + '…' : clean;
}

/** One-line human preview of a tool_use input (the thing awaiting approval). */
function previewToolInput(name: string | null, input: any): string | null {
	if (!input || typeof input !== 'object') return null;
	const s = (v: any) => (typeof v === 'string' ? v.trim() : null);
	// AskUserQuestion: surface the question VERBATIM — "what is it asking me"
	// beats "a tool wants approval" (steal list #1)
	if (name === 'AskUserQuestion' && Array.isArray(input.questions)) {
		const qs = input.questions.map((q: any) => s(q?.question)).filter(Boolean);
		if (qs.length) {
			const out = qs.join(' · ');
			return out.length > 200 ? out.slice(0, 200) + '…' : out;
		}
	}
	const raw =
		s(input.command) ??
		s(input.file_path) ??
		s(input.url) ??
		s(input.prompt) ??
		s(input.description) ??
		null;
	let out = raw;
	if (!out) {
		try {
			out = JSON.stringify(input);
		} catch {
			return null;
		}
	}
	const prefix = name === 'Bash' ? '$ ' : '';
	out = prefix + out.replace(/\s+/g, ' ');
	return out.length > 140 ? out.slice(0, 140) + '…' : out;
}

// memoized by (mtime,size) — a 12s poll across N sessions must not re-parse unchanged files
const tailCache = new Map<string, { mtimeMs: number; size: number; info: Omit<TailInfo, 'mtimeAgoS'> }>();

/** Read the last ~64KB of a transcript and classify its final message event. */
async function readTail(path: string): Promise<TailInfo | null> {
	let st;
	try {
		st = await stat(path);
	} catch {
		return null;
	}
	const mtimeAgoS = Math.max(0, Math.round((Date.now() - st.mtimeMs) / 1000));

	const cached = tailCache.get(path);
	if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
		return { ...cached.info, mtimeAgoS };
	}

	// 256KB back-window: tool-heavy sessions can go a long way without prose,
	// and the "where were we" line needs to find the last text block
	const CHUNK = 262144;
	const start = Math.max(0, st.size - CHUNK);
	let text: string;
	try {
		const fh = await open(path, 'r');
		try {
			const buf = Buffer.alloc(Math.min(CHUNK, st.size));
			await fh.read(buf, 0, buf.length, start);
			text = buf.toString('utf8');
		} finally {
			await fh.close();
		}
	} catch {
		return null;
	}

	const lines = text.split('\n').filter(Boolean);
	// drop first line — likely truncated by the byte offset
	if (start > 0) lines.shift();

	let head: { lastMsg: TailInfo['lastMsg']; toolName: string | null; toolInput: string | null } | null = null;
	let lastText: string | null = null;
	let lastUserText: string | null = null;
	let customTitle: string | null = null;
	let aiTitle: string | null = null;
	let ctxTokens: number | null = null;
	let ctxPct: number | null = null;

	for (let i = lines.length - 1; i >= 0; i--) {
		let e: any;
		try {
			e = JSON.parse(lines[i]);
		} catch {
			continue;
		}
		const t = e?.type;
		// titles are re-emitted near the end of the file every turn — scanning
		// backwards, the first one seen is the current one
		if (t === 'custom-title') {
			if (customTitle === null && typeof e?.customTitle === 'string' && e.customTitle.trim())
				customTitle = e.customTitle.trim();
			continue;
		}
		if (t === 'ai-title') {
			if (aiTitle === null && typeof e?.aiTitle === 'string' && e.aiTitle.trim())
				aiTitle = e.aiTitle.trim();
			continue;
		}
		if (t == null || NOISE_TYPES.has(t)) continue;

		if (t === 'user') {
			if (!head) head = { lastMsg: 'user', toolName: null, toolInput: null };
			if (lastUserText === null) lastUserText = userProseFrom(e);
			continue; // keep scanning back for the last assistant prose
		}
		if (t === 'assistant') {
			// context gauge: first usage seen scanning backwards = current size
			if (ctxTokens === null) {
				const u = e?.message?.usage;
				if (u && typeof u.cache_read_input_tokens === 'number') {
					const total =
						(u.input_tokens ?? 0) +
						(u.cache_read_input_tokens ?? 0) +
						(u.cache_creation_input_tokens ?? 0);
					ctxTokens = total;
					const win = ctxWindowFor(e?.message?.model ?? null);
					ctxPct = win ? Math.min(100, Math.round((total / win) * 100)) : null;
				}
			}
			const content = e?.message?.content;
			if (Array.isArray(content)) {
				if (!head) {
					// classify by the FINAL block of the final assistant message
					for (let j = content.length - 1; j >= 0; j--) {
						if (content[j]?.type === 'tool_use') {
							head = {
								lastMsg: 'assistant-tool',
								toolName: content[j]?.name ?? null,
								toolInput: previewToolInput(content[j]?.name ?? null, content[j]?.input)
							};
							break;
						}
						if (content[j]?.type === 'text' && (content[j]?.text ?? '').trim()) {
							head = { lastMsg: 'assistant-text', toolName: null, toolInput: null };
							break;
						}
					}
					if (!head) head = { lastMsg: 'assistant-text', toolName: null, toolInput: null };
				}
				if (lastText === null) {
					for (let j = content.length - 1; j >= 0; j--) {
						const txt = content[j]?.type === 'text' ? (content[j]?.text ?? '').trim() : '';
						if (txt) {
							const clean = txt.replace(/\s+/g, ' ');
							// keep the TAIL — the conclusion/ask lands at the end of a reply
							lastText = clean.length > 180 ? '…' + clean.slice(-180) : clean;
							break;
						}
					}
				}
			} else if (!head) {
				head = { lastMsg: 'assistant-text', toolName: null, toolInput: null };
			}
		}
		if (head && lastText !== null && lastUserText !== null) break;
	}

	const info = {
		...(head ?? { lastMsg: 'unknown' as const, toolName: null, toolInput: null }),
		lastText,
		lastUserText,
		title: customTitle ?? aiTitle,
		ctxTokens,
		ctxPct
	};
	if (tailCache.size > 256) tailCache.clear();
	tailCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, info });
	return { ...info, mtimeAgoS };
}

// ---- per-session Remote Control URL (GT1-amended: exact-session deep-link) ----
// The claude.ai/code/session_<id> URL appears in the transcript of any
// --remote-control session (RC banner / system events). Immutable per session →
// cache forever. Undocumented format (R-CHURN) — callers must keep the
// session-list URL as fallback.
// The URL is carried by system/bridge_status events in a dedicated `url` field
// (verified against a live retrofit session). Requiring that context kills false
// positives from RC URLs merely QUOTED in message content (e.g. captured panes).
// found URLs cache forever (immutable per session); misses expire so a session
// whose RC banner prints AFTER first poll (retrofit) still gets its deep-link
const rcUrlCache = new Map<string, string | null>();
const rcUrlMissAt = new Map<string, number>();
const RC_MISS_TTL_MS = 60_000;

function rcUrlFromChunk(text: string): string | null {
	let found: string | null = null;
	for (const line of text.split('\n')) {
		if (!line.includes('session_') || !line.includes('bridge_status')) continue;
		try {
			const e = JSON.parse(line);
			if (
				e?.type === 'system' &&
				typeof e?.url === 'string' &&
				e.url.startsWith('https://claude.ai/') && // navigation target — never trust another host
				/session_[A-Za-z0-9]{16,}/.test(e.url)
			) {
				found = e.url; // keep the LAST banner (most recent)
			}
		} catch {
			// truncated line at chunk edge — skip
		}
	}
	return found;
}

async function findRcUrl(path: string, sessionId: string): Promise<string | null> {
	const hit = rcUrlCache.get(sessionId);
	if (hit != null) return hit;
	if (hit === null && Date.now() - (rcUrlMissAt.get(sessionId) ?? 0) < RC_MISS_TTL_MS) return null;
	let url: string | null = null;
	try {
		const fh = await open(path, 'r');
		try {
			const st = await fh.stat();
			// banner prints near session start; retrofits print it mid-stream — head then tail
			const headBuf = Buffer.alloc(Math.min(131072, st.size));
			await fh.read(headBuf, 0, headBuf.length, 0);
			url = rcUrlFromChunk(headBuf.toString('utf8'));
			if (!url && st.size > headBuf.length) {
				const sz = Math.min(524288, st.size);
				const tailBuf = Buffer.alloc(sz);
				await fh.read(tailBuf, 0, sz, st.size - sz);
				url = rcUrlFromChunk(tailBuf.toString('utf8'));
			}
		} finally {
			await fh.close();
		}
	} catch {
		// unreadable → no deep-link, fallback URL applies
	}
	if (rcUrlCache.size > 512) {
		rcUrlCache.clear();
		rcUrlMissAt.clear();
	}
	rcUrlCache.set(sessionId, url);
	if (url === null) rcUrlMissAt.set(sessionId, Date.now());
	return url;
}

const FRESH_S = 45; // transcript touched within this window → actively running

function classify(tail: TailInfo | null): { state: SessionState; why: string } {
	if (!tail) return { state: 'idle', why: 'no transcript matched' };
	const ago = fmtAgo(tail.mtimeAgoS);
	if (tail.mtimeAgoS < FRESH_S) return { state: 'running', why: 'active now' };
	if (tail.lastMsg === 'assistant-tool') {
		return {
			state: 'needs-you',
			why: `waiting on approval: ${tail.toolName ?? 'tool'} · ${ago}`
		};
	}
	if (tail.lastMsg === 'user') {
		// tool_result/user delivered, no assistant output written since: genuinely
		// generating for a few minutes, or just quiet — degrade to idle after 10m
		if (tail.mtimeAgoS < 600) return { state: 'running', why: `working · last event ${ago}` };
		return { state: 'idle', why: `quiet · last event ${ago}` };
	}
	return { state: 'idle', why: `turn complete · ${ago}` };
}

function fmtAgo(s: number): string {
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.floor(s / 60)}m ago`;
	if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
	return `${Math.floor(s / 86400)}d ago`;
}

function transcriptPath(cwd: string, sessionId: string): string {
	return join(homedir(), '.claude', 'projects', cwd.replace(/\//g, '-'), `${sessionId}.jsonl`);
}

// ---- burn estimate ----

interface UsageWindow {
	usdLastHour: number;
	perSession: Record<string, number>; // sessionId → est USD in last hour
}

// parsed (ts, cost) events memoized by (mtime,size) — the 2MB parse is the
// single most expensive step per poll and transcripts only change on activity
const burnCache = new Map<string, { mtimeMs: number; size: number; events: { ts: number; cost: number }[] }>();

/** Estimate USD spent in the last 60 min across recently-active transcripts. */
async function scanBurn(procs: LiveProcess[]): Promise<UsageWindow> {
	const cutoff = Date.now() - 60 * 60 * 1000;
	let usd = 0;
	const perSession: Record<string, number> = {};

	// only transcripts belonging to live processes (mtime-fresh files)
	const paths = new Map<string, string>(); // path → sessionId
	for (const p of procs) {
		if (p.sessionId) paths.set(transcriptPath(p.cwd, p.sessionId), p.sessionId);
	}

	for (const [path, sid] of paths) {
		let st;
		try {
			st = await stat(path);
		} catch {
			continue;
		}
		if (st.mtimeMs < cutoff) continue;

		let events: { ts: number; cost: number }[];
		const cached = burnCache.get(path);
		if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
			events = cached.events;
		} else {
			// read up to the last 2MB — enough for an hour of events
			const CHUNK = 2 * 1024 * 1024;
			const startAt = Math.max(0, st.size - CHUNK);
			let text: string;
			try {
				const fh = await open(path, 'r');
				try {
					const buf = Buffer.alloc(Math.min(CHUNK, st.size));
					await fh.read(buf, 0, buf.length, startAt);
					text = buf.toString('utf8');
				} finally {
					await fh.close();
				}
			} catch {
				continue;
			}

			events = [];
			for (const line of text.split('\n')) {
				if (!line.includes('"usage"')) continue;
				let e: any;
				try {
					e = JSON.parse(line);
				} catch {
					continue;
				}
				if (e?.type !== 'assistant') continue;
				const ts = Date.parse(e?.timestamp ?? '');
				if (!Number.isFinite(ts)) continue;
				const u = e?.message?.usage;
				if (!u) continue;
				const p = priceFor(e?.message?.model);
				const cost =
					((u.input_tokens ?? 0) * p.in +
						(u.output_tokens ?? 0) * p.out +
						(u.cache_read_input_tokens ?? 0) * p.cr +
						(u.cache_creation_input_tokens ?? 0) * p.cw) /
					1_000_000;
				events.push({ ts, cost });
			}
			if (burnCache.size > 128) burnCache.clear();
			burnCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, events });
		}

		for (const ev of events) {
			if (ev.ts < cutoff) continue;
			usd += ev.cost;
			perSession[sid] = (perSession[sid] ?? 0) + ev.cost;
		}
	}
	return { usdLastHour: usd, perSession };
}

// ---- visit / delta ----

interface VisitSnapshot {
	ts: number;
	sessionNames: string[];
}

async function readVisit(): Promise<VisitSnapshot | null> {
	try {
		return JSON.parse(await readFile(VISIT_PATH, 'utf8')) as VisitSnapshot;
	} catch {
		return null;
	}
}

async function writeVisit(snap: VisitSnapshot): Promise<void> {
	await mkdir(dirname(VISIT_PATH), { recursive: true });
	const tmp = `${VISIT_PATH}.tmp-${process.pid}`;
	await writeFile(tmp, JSON.stringify(snap), 'utf8');
	await rename(tmp, VISIT_PATH);
}

// ---- search index (cached — projects/skills scans are not per-poll cheap) ----

let searchCache: { at: number; items: SearchItem[] } | null = null;
const SEARCH_TTL_MS = 120_000;

async function buildStaticSearch(): Promise<SearchItem[]> {
	if (searchCache && Date.now() - searchCache.at < SEARCH_TTL_MS) return searchCache.items;

	const items: SearchItem[] = [];
	let groups: DomainGroup[] = [];
	try {
		groups = getProjects();
	} catch {
		// projects table unreadable — search still works for the rest
	}
	for (const g of groups) {
		for (const p of g.projects) {
			items.push({ kind: 'project', label: p.name, sub: g.domain, href: '/projects' });
		}
	}
	try {
		for (const e of getEfforts(groups)) {
			items.push({ kind: 'effort', label: e.slug, sub: `${e.project} · ${e.phase ?? ''}`, href: '/projects' });
		}
	} catch {
		// efforts scan failed — non-fatal
	}
	try {
		const skills = await getSkills();
		for (const s of skills.skills) {
			items.push({ kind: 'skill', label: s.name, sub: 'skill', href: '/skills' });
		}
	} catch {
		// skills scan failed — non-fatal
	}
	items.push({ kind: 'action', label: 'New dispatch run', sub: 'launch headless work', href: '/dispatch' });

	searchCache = { at: Date.now(), items };
	return items;
}

// ---- context-growth velocity (#12 runaway detector) ----
// ctxTokens only moves when an assistant message lands, so its slope over the
// last few minutes is a clean "how hard is this session looping" signal.
// Samples decay: an idle session's window empties and velocity returns null.
// PERSISTED across restarts (var/velo-samples.json, debounced): a deploy used
// to wipe the map and flatline every heartbeat sparkline for minutes.
const veloSamples = new Map<string, { at: number; tok: number }[]>();
const VELO_WINDOW_MS = 10 * 60_000;
const VELO_PATH = join(process.cwd(), 'var', 'velo-samples.json');
let veloLoaded = false;
let veloSavedAt = 0;

async function veloRestore(): Promise<void> {
	if (veloLoaded) return;
	veloLoaded = true;
	try {
		const d = JSON.parse(await readFile(VELO_PATH, 'utf8')) as Record<
			string,
			{ at: number; tok: number }[]
		>;
		const cutoff = Date.now() - VELO_WINDOW_MS;
		for (const [id, arr] of Object.entries(d)) {
			const fresh = (arr ?? []).filter((s) => s && s.at > cutoff);
			if (fresh.length) veloSamples.set(id, fresh);
		}
	} catch {
		// no file yet / corrupt — sampler just starts cold
	}
}

async function veloPersist(): Promise<void> {
	if (Date.now() - veloSavedAt < 30_000) return; // debounce: at most 2/min
	veloSavedAt = Date.now();
	try {
		await mkdir(dirname(VELO_PATH), { recursive: true });
		const tmp = `${VELO_PATH}.tmp-${process.pid}`;
		await writeFile(tmp, JSON.stringify(Object.fromEntries(veloSamples)), 'utf8');
		await rename(tmp, VELO_PATH);
	} catch {
		// persistence is best-effort; the live map is still authoritative
	}
}

function sampleVelocity(sessionId: string, ctxTokens: number | null): number | null {
	if (ctxTokens == null) return null;
	const now = Date.now();
	const arr = veloSamples.get(sessionId) ?? [];
	const last = arr[arr.length - 1];
	// context SHRANK a lot → compaction/new window; old slope is meaningless
	if (last && ctxTokens < last.tok - 10_000) arr.length = 0;
	if (!arr.length || arr[arr.length - 1].tok !== ctxTokens || now - arr[arr.length - 1].at > 60_000) {
		arr.push({ at: now, tok: ctxTokens });
	}
	while (arr.length && now - arr[0].at > VELO_WINDOW_MS) arr.shift();
	veloSamples.set(sessionId, arr);
	if (veloSamples.size > 128) veloSamples.clear();
	if (arr.length < 2) return null;
	const mins = (arr[arr.length - 1].at - arr[0].at) / 60_000;
	if (mins < 1) return null;
	return Math.round((arr[arr.length - 1].tok - arr[0].tok) / mins);
}

// heartbeat sparkline: the velocity window's samples as per-segment tok/min.
// Call after sampleVelocity so the freshest sample is in. Idle sessions decay
// to null as the window empties — the card's pulse literally flatlines away.
function pulseFor(sessionId: string): number[] | null {
	const arr = veloSamples.get(sessionId);
	if (!arr || arr.length < 3) return null;
	const out: number[] = [];
	for (let i = 1; i < arr.length; i++) {
		const mins = (arr[i].at - arr[i - 1].at) / 60_000;
		out.push(mins > 0 ? Math.max(0, Math.round((arr[i].tok - arr[i - 1].tok) / mins)) : 0);
	}
	return out.slice(-24);
}

// ---- recent-but-not-running sessions (the "Done" fold) ----
// Everything under ~/.claude/projects/ touched in the last 48h that has no live
// process. Capped + cached: the full readdir sweep is not per-poll cheap.
const RECENT_WINDOW_MS = 48 * 3600 * 1000;
const RECENT_CAP = 12;
let recentsCache: { at: number; items: RecentSession[] } | null = null;

async function scanRecents(liveIds: Set<string>): Promise<RecentSession[]> {
	if (recentsCache && Date.now() - recentsCache.at < 30_000) return recentsCache.items;
	const base = join(homedir(), '.claude', 'projects');
	const found: { path: string; dir: string; id: string; mtimeMs: number }[] = [];
	let dirs: string[] = [];
	try {
		dirs = await readdir(base);
	} catch {
		return [];
	}
	const cutoff = Date.now() - RECENT_WINDOW_MS;
	for (const d of dirs) {
		let files: string[] = [];
		try {
			files = await readdir(join(base, d));
		} catch {
			continue;
		}
		for (const f of files) {
			// agent-*.jsonl are subagent transcripts, not resumable sessions
			if (!f.endsWith('.jsonl') || f.startsWith('agent-')) continue;
			const id = f.slice(0, -6);
			if (liveIds.has(id)) continue;
			try {
				const st = await stat(join(base, d, f));
				// >2KB: skip touched-but-empty session stubs
				if (st.mtimeMs > cutoff && st.size > 2048)
					found.push({ path: join(base, d, f), dir: d, id, mtimeMs: st.mtimeMs });
			} catch {
				// vanished mid-scan — fine
			}
		}
	}
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	// convergence: a dispatch run IS a session — decorate its Done card with
	// the run's outcome (latest run wins if a session was continued repeatedly)
	const runBySession = new Map<string, { status: string; result: string | null }>();
	try {
		for (const r of listRuns()) {
			if (r.sessionId && !runBySession.has(r.sessionId)) {
				const clamp = (r.result ?? '').replace(/\s+/g, ' ').trim();
				runBySession.set(r.sessionId, {
					status: r.status,
					result: clamp ? (clamp.length > 140 ? clamp.slice(0, 140) + '…' : clamp) : null
				});
			}
		}
	} catch {
		// runs dir unreadable — Done cards just go undecorated
	}
	const items: RecentSession[] = [];
	for (const r of found.slice(0, RECENT_CAP)) {
		const tail = await readTail(r.path);
		const project = decodeSlugDir(r.dir);
		const run = runBySession.get(r.id);
		items.push({
			sessionId: r.id,
			project,
			name: tail?.title ?? project,
			cwd: await transcriptCwd(r.path),
			mtimeAgoS: tail?.mtimeAgoS ?? Math.max(0, Math.round((Date.now() - r.mtimeMs) / 1000)),
			ctxTokens: tail?.ctxTokens ?? null,
			ctxPct: tail?.ctxPct ?? null,
			runStatus: run?.status ?? null,
			runResult: run?.result ?? null
		});
	}
	recentsCache = { at: Date.now(), items };
	return items;
}

// transcript's own cwd (first events carry it) — the honest path for the
// Done-card continue link; the dir-slug decode is lossy for dashed names
const cwdCache = new Map<string, string | null>();
async function transcriptCwd(path: string): Promise<string | null> {
	if (cwdCache.has(path)) return cwdCache.get(path) ?? null;
	let cwd: string | null = null;
	try {
		const fh = await open(path, 'r');
		try {
			const buf = Buffer.alloc(65536);
			const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
			const text = buf.toString('utf8', 0, bytesRead);
			for (const line of text.split('\n').slice(0, 20)) {
				if (!line.includes('"cwd"')) continue;
				try {
					const e = JSON.parse(line);
					if (typeof e?.cwd === 'string' && e.cwd.startsWith('/')) {
						cwd = e.cwd;
						break;
					}
				} catch {
					// truncated line at buffer edge
				}
			}
		} finally {
			await fh.close();
		}
	} catch {
		// unreadable — continue link just won't render
	}
	if (cwdCache.size > 512) cwdCache.clear();
	cwdCache.set(path, cwd);
	return cwd;
}

// ---- KPI strip history ring (#5 stat-atom sparklines) ----
// In-memory, resets on restart — the sparkline is a shape, not a record.
const kpiRing: KpiSample[] = [];
function pushKpiSample(s: Omit<KpiSample, 'at'>): void {
	const now = Date.now();
	if (kpiRing.length && now - kpiRing[kpiRing.length - 1].at < 55_000) return;
	kpiRing.push({ at: now, ...s });
	if (kpiRing.length > 64) kpiRing.shift();
}

// ---- host vitals (#20 — one quiet line; Zabbix owns the deep dig) ----
let vitalsCache: { at: number; v: HostVitals } | null = null;
async function hostVitals(): Promise<HostVitals> {
	if (vitalsCache && Date.now() - vitalsCache.at < 15_000) return vitalsCache.v;
	let load1 = 0;
	let ramPct = 0;
	let diskPct = 0;
	try {
		load1 = Number((await readFile('/proc/loadavg', 'utf8')).split(' ')[0]) || 0;
	} catch { /* leave 0 */ }
	try {
		const mem = await readFile('/proc/meminfo', 'utf8');
		const total = Number(/MemTotal:\s+(\d+)/.exec(mem)?.[1] ?? 0);
		const avail = Number(/MemAvailable:\s+(\d+)/.exec(mem)?.[1] ?? 0);
		if (total > 0) ramPct = Math.round(((total - avail) / total) * 100);
	} catch { /* leave 0 */ }
	try {
		const { stdout } = await execFileAsync('df', ['-k', '/']);
		const cells = String(stdout).trim().split('\n').pop()?.split(/\s+/) ?? [];
		diskPct = Number((cells[4] ?? '0').replace('%', '')) || 0;
	} catch { /* leave 0 */ }
	const v = { load1, cores: cpus().length, ramPct, diskPct };
	vitalsCache = { at: Date.now(), v };
	return v;
}

// ---- conflict radar (#19 — repo-level, chip only when nonzero) ----
// Two live sessions in the same git repo with uncommitted churn = they can
// step on each other. Same-cwd sessions share one working tree, so repo-level
// is the honest granularity (Doug 2026-07-20).
const gitRootCache = new Map<string, string | null>();
async function gitRootOf(cwd: string | null): Promise<string | null> {
	if (!cwd) return null;
	if (gitRootCache.has(cwd)) return gitRootCache.get(cwd) ?? null;
	let root: string | null = null;
	try {
		const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--show-toplevel']);
		root = String(stdout).trim() || null;
	} catch {
		// not a repo
	}
	if (gitRootCache.size > 256) gitRootCache.clear();
	gitRootCache.set(cwd, root);
	return root;
}

// ---- subagent tree (#18) ----
// Subagent transcripts live at <projects>/<slug>/<sessionId>/subagents/
// agent-<id>.jsonl. First event is immutable (dispatch prompt) →
// cached forever; tails ride the existing readTail memo.
const AGENT_FRESH_S = 90; // written within this → "working"
const AGENT_SHOW_MS = 6 * 3600 * 1000; // older fan-outs stop cluttering the card
const AGENT_CAP = 8;
const agentHeadCache = new Map<string, { prompt: string; firstTs: number }>();

async function agentHead(path: string): Promise<{ prompt: string; firstTs: number } | null> {
	const hit = agentHeadCache.get(path);
	if (hit) return hit;
	let text: string;
	try {
		const fh = await open(path, 'r');
		try {
			const buf = Buffer.alloc(65536);
			const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
			text = buf.toString('utf8', 0, bytesRead);
		} finally {
			await fh.close();
		}
	} catch {
		return null;
	}
	const nl = text.indexOf('\n');
	if (nl < 0) return null; // first line longer than the window — skip, retry next poll
	let e: any;
	try {
		e = JSON.parse(text.slice(0, nl));
	} catch {
		return null;
	}
	const c = e?.message?.content;
	let prompt = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((b: any) => b?.type === 'text')?.text ?? '') : '';
	prompt = prompt.replace(/\s+/g, ' ').trim();
	if (prompt.length > 120) prompt = prompt.slice(0, 120) + '…';
	const head = {
		prompt,
		firstTs: Date.parse(e?.timestamp ?? '') || 0
	};
	if (agentHeadCache.size > 512) agentHeadCache.clear();
	agentHeadCache.set(path, head);
	return head;
}

async function agentsFor(cwd: string, sessionId: string): Promise<AgentInfo[]> {
	const dir = join(homedir(), '.claude', 'projects', cwd.replace(/\//g, '-'), sessionId, 'subagents');
	let files: string[] = [];
	try {
		files = await readdir(dir);
	} catch {
		return []; // session never fanned out
	}
	const found: { path: string; id: string; mtimeMs: number }[] = [];
	const cutoff = Date.now() - AGENT_SHOW_MS;
	for (const f of files) {
		if (!f.startsWith('agent-') || !f.endsWith('.jsonl')) continue;
		try {
			const st = await stat(join(dir, f));
			if (st.mtimeMs > cutoff) found.push({ path: join(dir, f), id: f.slice(6, -6), mtimeMs: st.mtimeMs });
		} catch {
			// vanished mid-scan
		}
	}
	found.sort((a, b) => b.mtimeMs - a.mtimeMs);
	const out: AgentInfo[] = [];
	for (const a of found.slice(0, AGENT_CAP)) {
		const head = await agentHead(a.path);
		const tail = await readTail(a.path);
		const agoS = Math.max(0, Math.round((Date.now() - a.mtimeMs) / 1000));
		out.push({
			id: a.id,
			prompt: head?.prompt ?? '',
			working: agoS < AGENT_FRESH_S,
			elapsedS: head?.firstTs ? Math.max(0, Math.round((a.mtimeMs - head.firstTs) / 1000)) : 0,
			agoS,
			lastText: tail?.lastText ?? null
		});
	}
	return out;
}

// ---- session source (#6) ----
// cockpit = the run's captured sessionId matches (exact, post-convergence) or
// its pid matches a run started no earlier than the process (pid-reuse guard,
// covers pre-capture runs) · tmux = pane in the ancestry · desk = rest.
function sourceFor(p: LiveProcess, tmuxSession: string | null): SessionSource {
	try {
		for (const r of listRuns()) {
			if (r.sessionId && p.sessionId && r.sessionId === p.sessionId) return 'cockpit';
			if (r.pid !== p.pid) continue;
			const started = Date.parse(r.started);
			const procStart = Date.now() - p.etimeS * 1000;
			if (Number.isFinite(started) && started >= procStart - 60_000) return 'cockpit';
		}
	} catch {
		// runs dir unreadable — fall through
	}
	return tmuxSession ? 'tmux' : 'desk';
}

// ---- the aggregate ----

export async function getEstate(markVisit: boolean): Promise<EstateSummary> {
	const live = await getLiveProcesses();

	// apply any finished callsign runs BEFORE reading names, so a coined
	// title lands on this very poll instead of the next one
	await pumpCallsigns().catch(() => {});
	await veloRestore(); // no-op after first poll
	const callsignPending = await pendingCallsigns().catch(() => new Set<string>());

	const ids = live.processes.map((p) => p.sessionId).filter(Boolean) as string[];
	const sidecar = await readSessionNames(); // app-side renames only
	const names = await getSessionNames(ids); // sidecar ?? history auto-label

	const burn = await scanBurn(live.processes);
	const panes = await tmuxPanes();

	const sessions: EstateSession[] = [];
	const sessionRoots: (string | null)[] = []; // parallel to sessions, for the radar
	for (const p of live.processes) {
		let tail: TailInfo | null = null;
		let rcUrl: string | null = null;
		if (p.sessionId) {
			const tp = transcriptPath(p.cwd, p.sessionId);
			tail = await readTail(tp);
			rcUrl = await findRcUrl(tp, p.sessionId);
		}
		const { state, why } = classify(tail);
		// name chain: app rename > CLI registry name (~/.claude/sessions/<pid>.json,
		// the session's real title) > transcript title > history auto-label
		// (unless a "[Pasted text …]" placeholder) > project
		const autoLabel = p.sessionId ? names[p.sessionId] : null;
		const display =
			(p.sessionId ? sidecar[p.sessionId] : null) ??
			p.name ??
			tail?.title ??
			(autoLabel && !/^\[pasted text/i.test(autoLabel) ? autoLabel : null) ??
			p.project ??
			`pid ${p.pid}`;
		const sessUsd = p.sessionId != null ? burn.perSession[p.sessionId] : undefined;
		const diff = await gitDiffStat(p.cwd ?? null);
		const tmuxSess = await tmuxSessionFor(p.pid, panes);
		sessions.push({
			pid: p.pid,
			sessionId: p.sessionId,
			name: display,
			project: p.project,
			state,
			why,
			promptPreview: state === 'needs-you' ? (tail?.toolInput ?? null) : null,
			lastText: tail?.lastText ?? null,
			lastUserText: tail?.lastUserText ?? null,
			rcUrl,
			tmuxSession: tmuxSess,
			ctxTokens: tail?.ctxTokens ?? null,
			ctxPct: tail?.ctxPct ?? null,
			diffAdd: diff.add,
			diffDel: diff.del,
			usdPerHr: sessUsd != null ? Math.round(sessUsd * 100) / 100 : null,
			source: sourceFor(p, tmuxSess),
			tokPerMin: p.sessionId ? sampleVelocity(p.sessionId, tail?.ctxTokens ?? null) : null,
			pulse: p.sessionId ? pulseFor(p.sessionId) : null,
			conflictWith: [], // filled after the loop — needs every session's repo root
			agents: p.sessionId ? await agentsFor(p.cwd, p.sessionId) : [],
			uptime: p.uptime,
			rssKb: p.rssKb,
			mtimeAgoS: tail?.mtimeAgoS ?? null,
			confidence: p.confidence,
			kind: p.kind,
			nameDerived:
				!(p.sessionId && sidecar[p.sessionId]) &&
				looksDerived(p.name, p.project, p.nameSource),
			callsignPending: p.sessionId != null && callsignPending.has(p.sessionId)
		});
		sessionRoots.push(await gitRootOf(p.cwd ?? null));
	}
	// conflict radar: 2+ sessions in the same repo while it carries uncommitted
	// churn → each card names the others
	for (let i = 0; i < sessions.length; i++) {
		const root = sessionRoots[i];
		if (!root) continue;
		const dirty = (sessions[i].diffAdd ?? 0) + (sessions[i].diffDel ?? 0) > 0;
		if (!dirty) continue;
		for (let j = 0; j < sessions.length; j++) {
			if (j !== i && sessionRoots[j] === root) sessions[i].conflictWith.push(sessions[j].name);
		}
	}
	// STABLE order (Doug: cards were bouncing every poll): only BLOCKED bubbles
	// to the top; running↔idle flapping no longer reorders — the dot + label
	// carry that signal. pid tiebreak = fixed identity order between polls.
	const rank = (s: EstateSession) => (s.state === 'needs-you' ? 0 : 1);
	sessions.sort((a, b) => rank(a) - rank(b) || a.pid - b.pid);
	veloPersist().catch(() => {}); // fire-and-forget, debounced inside

	// counts speak SESSIONS, not processes: two processes sharing one cwd can
	// ambiguously match the same transcript (live.ts caveat) — dedup by
	// sessionId so the SESSIONS atom doesn't double-count (grader finding)
	const byKey = new Map<string, SessionState>();
	for (const s of sessions) {
		const k = s.sessionId ?? `pid-${s.pid}`;
		if (!byKey.has(k)) byKey.set(k, s.state);
	}
	const stateVals = [...byKey.values()];
	const counts = {
		total: byKey.size,
		running: stateVals.filter((st) => st === 'running').length,
		needsYou: stateVals.filter((st) => st === 'needs-you').length,
		idle: stateVals.filter((st) => st === 'idle').length
	};

	// delta vs last visit
	const prev = await readVisit();
	const nowNames = sessions.map((s) => s.name);
	let delta: EstateDelta = {
		sinceTs: prev?.ts ?? null,
		runsCompleted: 0,
		runsFailed: 0,
		newSessions: [],
		goneSessions: [],
		spentUsdEst: null
	};
	const runs = safeRuns();
	if (prev) {
		const prevSet = new Set(prev.sessionNames);
		const nowSet = new Set(nowNames);
		delta.newSessions = nowNames.filter((n) => !prevSet.has(n));
		delta.goneSessions = prev.sessionNames.filter((n) => !nowSet.has(n));
		for (const r of runs) {
			// RunMeta has no end timestamp — runs STARTED since the visit is the
			// honest v1 proxy (long runs straddling the visit are missed)
			const t = Date.parse(r.started);
			if (Number.isFinite(t) && t > prev.ts) {
				if (r.status === 'completed') delta.runsCompleted++;
				if (r.status === 'error' || r.status === 'killed') delta.runsFailed++;
			}
		}
		// burn scan covers the last hour — only claim a spend delta inside it
		if (Date.now() - prev.ts <= 60 * 60 * 1000) {
			delta.spentUsdEst = burn.usdLastHour * Math.max(0, (Date.now() - prev.ts) / 3_600_000);
		}
	}
	if (markVisit) await writeVisit({ ts: Date.now(), sessionNames: nowNames });

	const dayAgo = Date.now() - 24 * 3600 * 1000;
	const runs24 = runs.filter((r) => Date.parse(r.started) > dayAgo);

	const recent = await scanRecents(new Set(ids));
	pushKpiSample({
		total: counts.total,
		needsYou: counts.needsYou,
		running: counts.running,
		burn: Math.round(burn.usdLastHour * 100) / 100
	});

	const search = [...(await buildStaticSearch())];
	// live sessions go in front, needs-you first (index order = rank order)
	search.unshift(
		...sessions.map((s) => ({
			kind: 'session' as const,
			label: s.name,
			sub: `${s.project} · ${s.state}`,
			href: null,
			sessionPid: s.pid
		}))
	);

	return {
		now: Date.now(),
		burnUsdPerHr: Math.round(burn.usdLastHour * 100) / 100,
		burnIsEst: true,
		sessions,
		recent,
		kpiHistory: [...kpiRing],
		counts,
		delta,
		tiles: {
			projects: gitRoll().projects,
			skills: search.filter((i) => i.kind === 'skill').length,
			efforts: search.filter((i) => i.kind === 'effort').length,
			runs24hOk: runs24.filter((r) => r.status === 'completed').length,
			runs24hFailed: runs24.filter((r) => r.status === 'error' || r.status === 'killed').length,
			totalRssKb: live.totalRssKb,
			gitDirty: gitRoll().dirty,
			gitUnpushed: gitRoll().unpushed
		},
		search,
		termUrl: process.env.TERM_URL || null,
		owner: process.env.OWNER_NAME || null,
		vitals: await hostVitals()
	};
}

function safeRuns() {
	try {
		return listRuns();
	} catch {
		return [];
	}
}

/** Cross-project git exposure: what's dirty / unpushed if the box died today.
 *  ~30 repos × a few git calls — cached like the search index. */
let gitRollCache: { at: number; projects: number; dirty: number; unpushed: number } | null = null;
function gitRoll(): { projects: number; dirty: number; unpushed: number } {
	if (gitRollCache && Date.now() - gitRollCache.at < SEARCH_TTL_MS) return gitRollCache;
	let projects = 0;
	let dirty = 0;
	let unpushed = 0;
	try {
		for (const g of getProjects()) {
			for (const p of g.projects) {
				projects++;
				if (p.git.dirty) dirty++;
				if ((p.git.aheadCount ?? 0) > 0) unpushed++;
			}
		}
	} catch {
		// leave zeros
	}
	gitRollCache = { at: Date.now(), projects, dirty, unpushed };
	return gitRollCache;
}
