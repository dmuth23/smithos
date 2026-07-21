<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import type { PageData } from './$types.js';
	import type { SessionInfo } from '$lib/server/sessions.js';
	import type { LiveProcess, LiveSummary } from '$lib/server/live.js';

	let { data }: { data: PageData } = $props();

	const { summary } = data;

	// ── live sessions state ────────────────────────────────────────────────────

	let live = $state<LiveSummary>(data.live as LiveSummary);
	let liveError = $state<string | null>(null);
	let confirmKillPid = $state<number | null>(null);

	async function refreshLive() {
		try {
			const r = await fetch('/api/live');
			if (r.ok) {
				live = await r.json();
				liveError = null;
			} else {
				liveError = `HTTP ${r.status}`;
			}
		} catch (e) {
			liveError = String(e);
		}
	}

	async function killLive(pid: number) {
		if (confirmKillPid !== pid) {
			confirmKillPid = pid;
			return;
		}
		confirmKillPid = null;
		await fetch(`/api/live/${pid}/kill`, { method: 'POST' });
		await refreshLive();
	}

	function resumeCmd(p: LiveProcess): string {
		return p.sessionId ? `cd ${p.cwd} && claude --resume ${p.sessionId}` : `cd ${p.cwd} && claude`;
	}

	async function copyCmd(text: string) {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			/* clipboard unavailable — ignore */
		}
	}

	function fmtRss(kb: number): string {
		if (kb >= 1_048_576) return `${(kb / 1_048_576).toFixed(1)} GB`;
		if (kb >= 1024) return `${Math.round(kb / 1024)} MB`;
		return `${kb} KB`;
	}

	// ── session name state (custom/auto labels + inline rename) ───────────────

	let sessionNames = $state<Record<string, string | null>>(
		data.sessionNames as Record<string, string | null>
	);
	let renamingId = $state<string | null>(null);
	let renameValue = $state('');

	function startRename(sessionId: string) {
		renamingId = sessionId;
		renameValue = sessionNames[sessionId] ?? '';
	}

	async function saveRename(sessionId: string) {
		const r = await fetch(`/api/sessions/${sessionId}/name`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: renameValue })
		});
		if (r.ok) {
			sessionNames = { ...sessionNames, [sessionId]: renameValue.trim() || null };
		}
		renamingId = null;
	}

	/** Format token counts as compact human units: 1234567 → 1.2M, 12345 → 12k */
	function fmtTok(n: number): string {
		if (n >= 1_000_000) return `${(n / 1e6).toFixed(1)}M`;
		if (n >= 1_000) return `${Math.round(n / 1000)}k`;
		return String(n);
	}

	/** Format bytes compactly. */
	function fmtBytes(n: number): string {
		if (n >= 1_048_576) return `${(n / 1_048_576).toFixed(1)} MB`;
		if (n >= 1_024) return `${Math.round(n / 1_024)} KB`;
		return `${n} B`;
	}

	/** Age string from ISO date. */
	function relAge(iso: string): string {
		const diff = Date.now() - new Date(iso).getTime();
		const mins = Math.floor(diff / 60_000);
		if (mins < 60) return `${mins}m ago`;
		const hours = Math.floor(mins / 60);
		if (hours < 24) return `${hours}h ago`;
		const days = Math.floor(hours / 24);
		if (days < 30) return `${days}d ago`;
		return `${Math.floor(days / 30)}mo ago`;
	}

	/** Verdict color. */
	function verdictColor(v: SessionInfo['verdict']): string {
		if (v === 'TRIP') return '#f87171';
		if (v === 'WATCH') return '#fbbf24';
		return 'var(--c-ok)';
	}

	/** Verdict background. */
	function verdictBg(v: SessionInfo['verdict']): string {
		if (v === 'TRIP') return 'rgba(248, 113, 113, 0.12)';
		if (v === 'WATCH') return 'rgba(251, 191, 36, 0.12)';
		return 'var(--c-ok-dim)';
	}

	/** Truncate UUID to first 8 chars for display. */
	function shortId(id: string): string {
		return id.slice(0, 8);
	}

	/** Reconstruct an absolute cwd from a session's decoded project name (best-effort). */
	function sessionCwd(session: SessionInfo): string {
		return session.project === '(root)'
			? '~/projects'
			: `~/projects/${session.project}`;
	}

	const totalTok = summary.totalTokens;
</script>

<svelte:head>
	<title>Sessions — Agentic OS</title>
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<!-- Page header -->
	<div class="mb-5">
		<a href="/" class="text-xs no-underline" style="font-family: var(--c-mono); color: var(--c-ink-2);">← cockpit</a>
		<div class="mt-1 text-lg font-medium">Sessions & Spend</div>
		<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">SESSIONS · MANAGE</div>
		<p class="text-sm mt-2" style="color: var(--c-ink-1);">
			Recent Claude Code sessions from
			<code style="color: #6366f1;">~/.claude/projects/</code>
			— {summary.totalSessions} sessions scanned (≤5 per project)
		</p>
	</div>

	<!-- Live now -->
	<section class="mb-6">
		<div class="flex items-center gap-3 mb-2 flex-wrap">
			<h2 class="text-xs font-semibold uppercase tracking-widest" style="color: #6366f1;">
				Live now — {live.processes.length} running, {fmtRss(live.totalRssKb)} RSS
			</h2>
			<button
				onclick={refreshLive}
				class="text-xs px-2 py-0.5 rounded"
				style="background: var(--c-glass); color: var(--c-ink-1); border: 1px solid var(--c-glass-border); cursor: pointer;"
			>
				refresh
			</button>
			{#if liveError}
				<span class="text-xs" style="color: #f87171;">{liveError}</span>
			{/if}
		</div>
		<p class="text-xs mb-3" style="color: var(--c-ink-2);">
			Idle sessions cost RAM, not tokens — matching to a transcript is a heuristic (see confidence badge).
		</p>

		{#if live.processes.length === 0}
			<div class="c-glass px-4 py-3 text-sm" style="color: var(--c-ink-2);">
				No live <code>claude</code> processes found.
			</div>
		{:else}
			<div class="space-y-2">
				{#each live.processes as p (p.pid)}
					<div class="c-glass px-4 py-3 flex items-center gap-3 flex-wrap">
						<span class="text-sm" style="font-family: var(--c-mono); color: var(--c-ink-0);">{p.project}</span>
						<span class="text-xs" style="color: var(--c-ink-1);">
							{p.sessionId ? (sessionNames[p.sessionId] ?? shortId(p.sessionId)) : '(no transcript match)'}
						</span>
						{#if p.confidence === 'ambiguous'}
							<span class="text-xs px-1.5 py-0.5 rounded" style="background: rgba(251, 191, 36, 0.12); color: #fbbf24;">ambiguous match</span>
						{/if}
						<span class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">pid {p.pid}</span>
						<span class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">{fmtRss(p.rssKb)}</span>
						<span class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">up {p.uptime}</span>
						<button
							onclick={() => copyCmd(resumeCmd(p))}
							class="ml-auto text-xs px-2 py-0.5 rounded"
							style="background: rgba(99, 102, 241, 0.12); color: #6366f1; border: 1px solid var(--c-glass-border); cursor: pointer;"
							title={resumeCmd(p)}
						>
							copy resume cmd
						</button>
						<button
							onclick={() => killLive(p.pid)}
							class="text-xs px-2 py-0.5 rounded"
							style="background: {confirmKillPid === p.pid ? '#f87171' : 'rgba(248, 113, 113, 0.12)'}; color: {confirmKillPid === p.pid ? '#0a0b0e' : '#f87171'}; border: 1px solid rgba(248, 113, 113, 0.3); cursor: pointer;"
						>
							{confirmKillPid === p.pid ? 'confirm close?' : 'close'}
						</button>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<!-- Summary strip -->
	{#if summary.totalSessions > 0}
		<div class="c-glass px-4 py-3 mb-6 flex flex-wrap gap-6">
			<div>
				<div class="text-xs uppercase tracking-widest mb-1" style="color: var(--c-ink-2);">Total turns</div>
				<div class="text-lg font-semibold" style="font-family: var(--c-mono); color: var(--c-ink-0);">
					{totalTok.turns.toLocaleString()}
				</div>
			</div>
			<div>
				<div class="text-xs uppercase tracking-widest mb-1" style="color: var(--c-ink-2);">Cache read</div>
				<div class="text-lg font-semibold" style="font-family: var(--c-mono); color: var(--c-ok);">
					{fmtTok(totalTok.cacheRead)}
				</div>
			</div>
			<div>
				<div class="text-xs uppercase tracking-widest mb-1" style="color: var(--c-ink-2);">Cache write</div>
				<div class="text-lg font-semibold" style="font-family: var(--c-mono); color: #6366f1;">
					{fmtTok(totalTok.cacheWrite)}
				</div>
			</div>
			<div>
				<div class="text-xs uppercase tracking-widest mb-1" style="color: var(--c-ink-2);">Output</div>
				<div class="text-lg font-semibold" style="font-family: var(--c-mono); color: #f87171;">
					{fmtTok(totalTok.output)}
				</div>
			</div>
			<div>
				<div class="text-xs uppercase tracking-widest mb-1" style="color: var(--c-ink-2);">Uncached input</div>
				<div class="text-lg font-semibold" style="font-family: var(--c-mono); color: var(--c-ink-1);">
					{fmtTok(totalTok.input)}
				</div>
			</div>
		</div>
	{:else}
		<div class="c-glass px-4 py-3 text-sm" style="color: var(--c-ink-2);">
			No session transcripts found in <code>~/.claude/projects/</code>.
		</div>
	{/if}

	<!-- Project groups -->
	{#each summary.projectGroups as group}
		<section class="mb-8">
			<h2 class="text-xs font-semibold uppercase tracking-widest mb-3" style="color: #6366f1;">
				{group.project}
			</h2>

			<div class="space-y-2">
				{#each group.sessions as session}
					<div class="c-glass px-4 py-3">
						<!-- Top row: name + id + verdict + age -->
						<div class="flex items-center gap-3 flex-wrap">
							{#if renamingId === session.sessionId}
								<input
									bind:value={renameValue}
									onkeydown={(e) => { if (e.key === 'Enter') saveRename(session.sessionId); if (e.key === 'Escape') renamingId = null; }}
									class="text-sm rounded px-2 py-0.5"
									style="background: var(--c-bg-1); border: 1px solid var(--c-glass-border); color: var(--c-ink-0); outline: none;"
									placeholder="session name…"
								/>
								<button
									onclick={() => saveRename(session.sessionId)}
									class="text-xs px-2 py-0.5 rounded"
									style="background: var(--c-ok-dim); color: var(--c-ok); border: 1px solid var(--c-ok-dim); cursor: pointer;"
								>
									save
								</button>
							{:else}
								<span class="text-sm" style="color: var(--c-ink-0);">
									{sessionNames[session.sessionId] ?? '(unnamed)'}
								</span>
								<button
									onclick={() => startRename(session.sessionId)}
									class="text-xs"
									style="color: var(--c-ink-2); cursor: pointer; background: none; border: none;"
									title="rename"
								>
									✎
								</button>
							{/if}
							<span class="text-sm" style="font-family: var(--c-mono); color: var(--c-ink-0);">{shortId(session.sessionId)}</span>
							<span class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">…{session.sessionId.slice(-4)}</span>

							<!-- Verdict badge -->
							<span
								class="text-xs px-2 py-0.5 rounded font-semibold"
								style="background: {verdictBg(session.verdict)}; color: {verdictColor(session.verdict)};"
							>
								{session.verdict}
							</span>

							<button
								onclick={() => copyCmd(`cd ${sessionCwd(session)} && claude --resume ${session.sessionId}`)}
								class="text-xs px-2 py-0.5 rounded"
								style="background: rgba(99, 102, 241, 0.12); color: #6366f1; border: 1px solid var(--c-glass-border); cursor: pointer;"
							>
								copy resume cmd
							</button>

							<span class="ml-auto text-xs" style="color: var(--c-ink-2);">
								{relAge(session.lastModified)}
							</span>
						</div>

						<!-- Second row: stats -->
						<div class="flex flex-wrap gap-4 mt-2 text-xs" style="color: var(--c-ink-1);">
							<span title="File size">{fmtBytes(session.fileSizeBytes)}</span>
							<span title="User + assistant messages">{session.messageCount} msgs</span>
							<span title="Billed assistant turns">{session.tokens.turns} turns</span>
						</div>

						<!-- Token split row -->
						{#if session.tokens.turns > 0}
							<div class="flex flex-wrap gap-3 mt-2 text-xs" style="font-family: var(--c-mono);">
								<span title="Cache read tokens">
									<span style="color: var(--c-ink-2);">cr </span>
									<span style="color: var(--c-ok);">{fmtTok(session.tokens.cacheRead)}</span>
								</span>
								<span title="Cache write (creation) tokens">
									<span style="color: var(--c-ink-2);">cw </span>
									<span style="color: #6366f1;">{fmtTok(session.tokens.cacheWrite)}</span>
								</span>
								<span title="Output tokens">
									<span style="color: var(--c-ink-2);">out </span>
									<span style="color: #f87171;">{fmtTok(session.tokens.output)}</span>
								</span>
								<span title="Uncached input tokens">
									<span style="color: var(--c-ink-2);">in </span>
									<span style="color: var(--c-ink-1);">{fmtTok(session.tokens.input)}</span>
								</span>
							</div>

							<!-- Cost-share bar -->
							<div class="mt-2 h-1.5 rounded overflow-hidden flex" style="background: rgba(255,255,255,0.06);">
								<div
									style="width: {(session.costShare.read * 100).toFixed(1)}%; background: var(--c-ok);"
									title="Cache-read cost share {(session.costShare.read * 100).toFixed(1)}%"
								></div>
								<div
									style="width: {(session.costShare.write * 100).toFixed(1)}%; background: #6366f1;"
									title="Cache-write cost share {(session.costShare.write * 100).toFixed(1)}%"
								></div>
								<div
									style="width: {(session.costShare.output * 100).toFixed(1)}%; background: #f87171;"
									title="Output cost share {(session.costShare.output * 100).toFixed(1)}%"
								></div>
								<div
									style="width: {(session.costShare.uncached * 100).toFixed(1)}%; background: var(--c-ink-2);"
									title="Uncached input cost share {(session.costShare.uncached * 100).toFixed(1)}%"
								></div>
							</div>
							<div class="flex flex-wrap gap-3 mt-1 text-xs" style="color: var(--c-ink-2);">
								<span>
									<span style="color: var(--c-ok);">■</span> cr {(session.costShare.read * 100).toFixed(0)}%
								</span>
								<span>
									<span style="color: #6366f1;">■</span> cw {(session.costShare.write * 100).toFixed(0)}%
								</span>
								<span>
									<span style="color: #f87171;">■</span> out {(session.costShare.output * 100).toFixed(0)}%
								</span>
								<span>
									<span style="color: var(--c-ink-1);">■</span> in {(session.costShare.uncached * 100).toFixed(0)}%
								</span>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</section>
	{/each}
</div>
