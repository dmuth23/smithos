<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import type { PageData } from './$types.js';

	let { data }: { data: PageData } = $props();

	const { enabled, projects } = data;

	// ── types ──────────────────────────────────────────────────────────────────

	interface RunUsage {
		inputTokens: number;
		outputTokens: number;
		cacheReadInputTokens: number;
		cacheCreationInputTokens: number;
		totalCostUsd: number;
	}

	interface RunMeta {
		runid: string;
		prompt: string;
		project: string;
		model: string;
		maxTurns?: number;
		permMode?: string;
		resumeOf?: string | null;
		sessionId?: string | null;
		started: string;
		ended?: string | null;
		pid: number | null;
		status: 'running' | 'completed' | 'error' | 'killed' | 'unknown';
		exitCode: number | null;
		result: string | null;
		usage: RunUsage | null;
	}

	interface DisplayEvent {
		kind: 'text' | 'tool' | 'result' | 'system-error';
		text: string;
		toolName?: string;
		isError?: boolean;
	}

	// ── launch form state ──────────────────────────────────────────────────────

	let prompt = $state('');
	let selectedProject = $state(projects[0]?.path ?? '');
	let model = $state('claude-haiku-4-5-20251001');
	let maxTurns = $state(30);
	let fullPerms = $state(false);
	let resumeSessionId = $state<string | null>(null);
	let launching = $state(false);
	let launchError = $state<string | null>(null);

	// Done-card "continue" arrives as ?resume=<sessionId>&cwd=<path>
	$effect(() => {
		const q = new URLSearchParams(window.location.search);
		const res = q.get('resume');
		const cwd = q.get('cwd');
		if (res) resumeSessionId = res;
		if (cwd) selectedProject = cwd;
	});

	// ── runs list state ────────────────────────────────────────────────────────

	let runs = $state<RunMeta[]>(data.runs as RunMeta[]);
	let runsError = $state<string | null>(null);

	// ── selected run state ─────────────────────────────────────────────────────

	let selectedRunId = $state<string | null>(null);
	let selectedRunEvents = $state<DisplayEvent[]>([]);
	let selectedRunNextByte = $state(0);
	let selectedRunMeta = $state<RunMeta | null>(null);
	let eventPolling = $state(false);

	// ── helpers ────────────────────────────────────────────────────────────────

	function relAge(iso: string): string {
		const diff = Date.now() - new Date(iso).getTime();
		const secs = Math.floor(diff / 1000);
		if (secs < 60) return `${secs}s ago`;
		const mins = Math.floor(secs / 60);
		if (mins < 60) return `${mins}m ago`;
		const hours = Math.floor(mins / 60);
		if (hours < 24) return `${hours}h ago`;
		return `${Math.floor(hours / 24)}d ago`;
	}

	function duration(m: RunMeta): string | null {
		if (!m.ended) return null;
		const s = Math.round((new Date(m.ended).getTime() - new Date(m.started).getTime()) / 1000);
		if (s < 60) return `${s}s`;
		return `${Math.floor(s / 60)}m ${s % 60}s`;
	}

	function fmtTok(n: number): string {
		if (n >= 1_000_000) return `${(n / 1e6).toFixed(1)}M`;
		if (n >= 1_000) return `${Math.round(n / 1000)}k`;
		return String(n);
	}

	// status colors: ok-green, structural indigo, danger red — amber stays
	// reserved for needs-you (nothing here blocks on Doug)
	function statusColor(s: RunMeta['status']): string {
		if (s === 'running') return '#6366f1';
		if (s === 'completed') return 'var(--c-ok)';
		if (s === 'error') return '#f87171';
		if (s === 'killed') return '#f87171';
		return 'var(--c-ink-2)'; // unknown
	}

	function shortPath(p: string): string {
		return p.replace(/^\/home\/[^/]+\//, '~/');
	}

	function shortModel(m: string): string {
		return m.replace('claude-', '').replace('-20251001', '');
	}

	// ── parse raw JSONL event objects into display events ──────────────────────

	function parseDisplayEvents(rawEvents: unknown[]): DisplayEvent[] {
		const out: DisplayEvent[] = [];
		for (const evt of rawEvents) {
			const e = evt as Record<string, unknown>;
			if (e.type === 'assistant') {
				const msg = e.message as Record<string, unknown> | undefined;
				const content = msg?.content as unknown[] | undefined;
				if (!Array.isArray(content)) continue;
				for (const item of content) {
					const c = item as Record<string, unknown>;
					if (c.type === 'text' && typeof c.text === 'string') {
						out.push({ kind: 'text', text: c.text });
					} else if (c.type === 'tool_use') {
						const inputStr = JSON.stringify(c.input ?? {}).slice(0, 120);
						out.push({ kind: 'tool', text: inputStr, toolName: String(c.name ?? '?') });
					}
				}
			} else if (e.type === 'result') {
				out.push({
					kind: 'result',
					text: typeof e.result === 'string' ? e.result : '(no text result)',
					isError: Boolean(e.is_error)
				});
			}
		}
		return out;
	}

	// ── run list polling (every 4s when page is active) ───────────────────────

	let runsInterval: ReturnType<typeof setInterval> | null = null;

	async function refreshRuns() {
		try {
			const r = await fetch('/api/dispatch/runs');
			if (r.ok) {
				runs = await r.json();
				runsError = null;
			} else {
				runsError = `HTTP ${r.status}`;
			}
		} catch (e) {
			runsError = String(e);
		}
	}

	$effect(() => {
		if (!enabled) return;
		runsInterval = setInterval(refreshRuns, 4000);
		return () => {
			if (runsInterval) clearInterval(runsInterval);
		};
	});

	// ── event polling for selected run ─────────────────────────────────────────

	let eventsInterval: ReturnType<typeof setInterval> | null = null;

	async function pollEvents() {
		if (!selectedRunId) return;
		try {
			const r = await fetch(
				`/api/dispatch/runs/${selectedRunId}/events?from=${selectedRunNextByte}`
			);
			if (!r.ok) return;
			const data = await r.json();
			const { events, nextByte, status } = data as {
				events: unknown[];
				nextByte: number;
				status: string;
			};
			if (events.length > 0) {
				const newDisplayEvents = parseDisplayEvents(events);
				selectedRunEvents = [...selectedRunEvents, ...newDisplayEvents];
				selectedRunNextByte = nextByte;
			} else {
				selectedRunNextByte = nextByte;
			}
			if (selectedRunMeta && selectedRunMeta.status !== status) {
				const metaR = await fetch(`/api/dispatch/runs/${selectedRunId}`);
				if (metaR.ok) selectedRunMeta = await metaR.json();
			}
			if (status !== 'running' && eventsInterval) {
				clearInterval(eventsInterval);
				eventsInterval = null;
				eventPolling = false;
				const metaR = await fetch(`/api/dispatch/runs/${selectedRunId}`);
				if (metaR.ok) selectedRunMeta = await metaR.json();
				await refreshRuns();
			}
		} catch { /* ignore network errors */ }
	}

	async function selectRun(runid: string) {
		if (eventsInterval) { clearInterval(eventsInterval); eventsInterval = null; }
		selectedRunId = runid;
		selectedRunEvents = [];
		selectedRunNextByte = 0;
		selectedRunMeta = null;
		eventPolling = false;

		const metaR = await fetch(`/api/dispatch/runs/${runid}`);
		if (metaR.ok) selectedRunMeta = await metaR.json();

		const evR = await fetch(`/api/dispatch/runs/${runid}/events?from=0`);
		if (evR.ok) {
			const d = await evR.json();
			selectedRunEvents = parseDisplayEvents(d.events);
			selectedRunNextByte = d.nextByte;
			if (d.status === 'running') {
				eventPolling = true;
				eventsInterval = setInterval(pollEvents, 1000);
			} else if (selectedRunMeta?.status !== d.status) {
				const metaR2 = await fetch(`/api/dispatch/runs/${runid}`);
				if (metaR2.ok) selectedRunMeta = await metaR2.json();
			}
		}
	}

	$effect(() => {
		return () => {
			if (eventsInterval) clearInterval(eventsInterval);
		};
	});

	// ── launch a run ──────────────────────────────────────────────────────────

	async function launch() {
		if (!prompt.trim()) { launchError = 'Prompt is required.'; return; }
		launching = true;
		launchError = null;
		try {
			const r = await fetch('/api/dispatch/runs', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					prompt: prompt.trim(),
					project: selectedProject,
					model,
					maxTurns,
					fullPerms,
					resumeSessionId
				})
			});
			if (!r.ok) {
				const txt = await r.text();
				launchError = `HTTP ${r.status}: ${txt}`;
				return;
			}
			const meta: RunMeta = await r.json();
			await refreshRuns();
			await selectRun(meta.runid);
			prompt = '';
			resumeSessionId = null;
			fullPerms = false;
		} catch (e) {
			launchError = String(e);
		} finally {
			launching = false;
		}
	}

	// ── kill a run ────────────────────────────────────────────────────────────

	async function killRun(runid: string) {
		const r = await fetch(`/api/dispatch/runs/${runid}/kill`, { method: 'POST' });
		if (r.ok) {
			await refreshRuns();
			if (selectedRunId === runid && selectedRunMeta) {
				selectedRunMeta = { ...selectedRunMeta, status: 'killed' };
			}
		}
	}

	const inputStyle =
		'background: rgba(255,255,255,0.03); border: 1px solid var(--c-glass-border); color: var(--c-ink-0); outline: none;';
</script>

<svelte:head>
	<title>Dispatch · Agentic OS</title>
	<meta name="theme-color" content="#0a0b0e" />
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<div class="flex items-baseline justify-between">
		<div>
			<a href="/" class="text-xs no-underline" style="font-family: var(--c-mono); color: var(--c-ink-2);">← cockpit</a>
			<div class="mt-1 text-lg font-medium">Dispatch</div>
			<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">HEADLESS RUNS · FIRE AND FORGET</div>
		</div>
		{#if !enabled}
			<span class="rounded px-2 py-0.5 text-xs" style="font-family: var(--c-mono); color: #f87171; background: rgba(248,113,113,0.12);">disabled</span>
		{/if}
	</div>

	{#if !enabled}
		<div class="c-glass mt-4 px-4 py-4 text-sm" style="color: var(--c-ink-1);">
			Set <code style="font-family: var(--c-mono); color: #6366f1;">DISPATCH_ENABLED=1</code> on the service to arm the console.
			Per spec D2 this executes commands on the host and must stay behind the identity gate.
		</div>
	{:else}
		<!-- launch form -->
		<div class="c-glass mt-4 px-4 py-3.5">
			<div class="text-[0.65rem] tracking-[0.25em]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
				{resumeSessionId ? 'CONTINUE SESSION' : 'NEW RUN'}
			</div>

			{#if resumeSessionId}
				<!-- resume banner: the run continues an existing session's context -->
				<div class="mt-2 flex items-center gap-2 rounded-lg px-3 py-2 text-xs" style="background: rgba(99,102,241,0.08); border: 1px solid rgba(99,102,241,0.3);">
					<span style="font-family: var(--c-mono); color: #6366f1;">⚡ resuming</span>
					<span class="truncate" style="font-family: var(--c-mono); color: var(--c-ink-1);">{resumeSessionId}</span>
					<button onclick={() => (resumeSessionId = null)} class="ml-auto text-xs" style="color: var(--c-ink-2);">✕</button>
				</div>
			{/if}

			<textarea
				bind:value={prompt}
				rows="3"
				placeholder={resumeSessionId ? 'What should it do next?' : 'What should Claude do?'}
				class="mt-2 w-full resize-y rounded-lg p-2.5 text-sm"
				style="font-family: var(--c-mono); {inputStyle}"
			></textarea>

			<div class="mt-2 grid grid-cols-2 gap-2">
				<select bind:value={selectedProject} class="rounded-lg p-2 text-xs" style={inputStyle}>
					{#each projects as proj}
						<option value={proj.path}>{proj.name}</option>
					{/each}
					{#if resumeSessionId && !projects.some((p: any) => p.path === selectedProject)}
						<option value={selectedProject}>{shortPath(selectedProject)}</option>
					{/if}
				</select>
				<select bind:value={model} class="rounded-lg p-2 text-xs" style={inputStyle}>
					<option value="claude-haiku-4-5-20251001">haiku (chores)</option>
					<option value="sonnet">sonnet</option>
					<option value="opus">opus</option>
					<option value="claude-fable-5">fable (heavy)</option>
				</select>
			</div>

			<div class="mt-2 flex items-center gap-3">
				<label class="flex items-center gap-1.5 text-xs" style="color: var(--c-ink-1);">
					<span style="font-family: var(--c-mono); color: var(--c-ink-2);">max turns</span>
					<input type="number" bind:value={maxTurns} min="1" max="100" class="w-16 rounded-lg p-1.5 text-xs" style={inputStyle} />
				</label>
				<label class="ml-auto flex items-center gap-1.5 text-xs" style="color: {fullPerms ? '#f87171' : 'var(--c-ink-1)'};">
					<input type="checkbox" bind:checked={fullPerms} />
					full permissions
				</label>
			</div>
			{#if fullPerms}
				<div class="mt-1.5 text-[0.6rem]" style="color: #f87171;">
					⚠ this run may execute anything you can — default is edits-only
				</div>
			{/if}

			{#if launchError}
				<div class="mt-2 rounded-lg px-3 py-2 text-xs" style="color: #f87171; background: rgba(248,113,113,0.1);">{launchError}</div>
			{/if}

			<button
				onclick={launch}
				disabled={launching || !prompt.trim()}
				class="mt-3 w-full rounded-lg py-2 text-sm font-semibold"
				style="background: {launching || !prompt.trim() ? 'rgba(255,255,255,0.05)' : '#6366f1'}; color: {launching || !prompt.trim() ? 'var(--c-ink-2)' : '#fff'}; border: none;"
			>
				{launching ? 'Launching…' : resumeSessionId ? '⚡ Continue session' : '⚡ Launch'}
			</button>
		</div>

		<!-- runs list -->
		<div class="mt-5 flex items-baseline gap-2">
			<div class="text-[0.65rem] tracking-[0.25em]" style="color: var(--c-ink-2);">RUNS ({runs.length})</div>
			{#if runsError}<span class="text-xs" style="color: #f87171;">{runsError}</span>{/if}
		</div>
		{#if runs.length === 0}
			<div class="c-glass mt-2 px-4 py-4 text-sm" style="color: var(--c-ink-1);">No runs yet.</div>
		{:else}
			<div class="mt-2 space-y-2">
				{#each runs as run (run.runid)}
					<div
						role="button"
						tabindex="0"
						onclick={() => selectRun(run.runid)}
						onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') selectRun(run.runid); }}
						class="c-glass w-full cursor-pointer px-4 py-2.5 text-left"
						style={selectedRunId === run.runid ? 'outline: 1px solid rgba(99,102,241,0.4);' : ''}
					>
						<div class="flex items-center gap-2">
							<span class="shrink-0 text-[0.6rem] font-semibold" style="font-family: var(--c-mono); color: {statusColor(run.status)};">
								{run.status === 'running' ? '● running' : run.status === 'completed' ? '✓ done' : `✗ ${run.status}`}
							</span>
							<span class="min-w-0 flex-1 truncate text-xs">{run.prompt}</span>
							<span class="shrink-0 text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">{relAge(run.started)}</span>
							{#if run.status === 'running'}
								<button
									onclick={(e) => { e.stopPropagation(); killRun(run.runid); }}
									class="shrink-0 rounded px-1.5 py-0.5 text-[0.6rem]"
									style="font-family: var(--c-mono); color: #f87171; border: 1px solid rgba(248,113,113,0.35);"
								>
									kill
								</button>
							{/if}
						</div>
						<div class="mt-0.5 flex flex-wrap gap-x-3 text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
							<span>{shortPath(run.project)}</span>
							<span>{shortModel(run.model)}</span>
							{#if run.resumeOf}<span style="color: #6366f1;">⚡ continuation</span>{/if}
							{#if duration(run)}<span>{duration(run)}</span>{/if}
							{#if run.usage}<span>out {fmtTok(run.usage.outputTokens)}</span>{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}

		<!-- run detail / live tail -->
		{#if selectedRunId}
			<div class="c-glass mt-4 px-4 py-3.5">
				<div class="flex items-center gap-2.5">
					<span class="text-[0.65rem] tracking-[0.25em]" style="font-family: var(--c-mono); color: var(--c-ink-2);">RUN DETAIL</span>
					{#if selectedRunMeta}
						<span class="text-[0.65rem] font-semibold" style="font-family: var(--c-mono); color: {statusColor(selectedRunMeta.status)};">{selectedRunMeta.status}</span>
					{/if}
					{#if eventPolling}<span class="text-[0.65rem]" style="font-family: var(--c-mono); color: #6366f1;">● live</span>{/if}
				</div>
				{#if selectedRunMeta}
					<div class="mt-1.5 flex flex-wrap gap-x-3 text-[0.6rem]" style="font-family: var(--c-mono); color: var(--c-ink-2);">
						<span>{shortModel(selectedRunMeta.model)}</span>
						<span>{selectedRunMeta.permMode ?? 'default'}</span>
						{#if selectedRunMeta.maxTurns}<span>≤{selectedRunMeta.maxTurns} turns</span>{/if}
						{#if duration(selectedRunMeta)}<span>{duration(selectedRunMeta)}</span>{/if}
						{#if selectedRunMeta.usage}
							<span>in {fmtTok(selectedRunMeta.usage.inputTokens)} · cr {fmtTok(selectedRunMeta.usage.cacheReadInputTokens)} · out {fmtTok(selectedRunMeta.usage.outputTokens)}</span>
						{/if}
					</div>
				{/if}

				<div class="mt-3 max-h-[420px] min-h-[60px] space-y-2 overflow-y-auto text-xs" style="font-family: var(--c-mono);">
					{#if selectedRunEvents.length === 0}
						<div style="color: var(--c-ink-2);">{eventPolling ? 'waiting for events…' : 'no displayable events'}</div>
					{/if}
					{#each selectedRunEvents as ev}
						{#if ev.kind === 'tool'}
							<div class="flex gap-2">
								<span class="shrink-0 rounded px-1.5 py-0.5 text-[0.6rem]" style="background: rgba(99,102,241,0.12); color: #6366f1;">{ev.toolName}</span>
								<span style="color: var(--c-ink-2); word-break: break-all;">{ev.text}</span>
							</div>
						{:else if ev.kind === 'text'}
							<div style="color: var(--c-ink-1); white-space: pre-wrap; word-break: break-word;">{ev.text}</div>
						{:else if ev.kind === 'result'}
							<div class="rounded-lg p-3" style="background: {ev.isError ? 'rgba(248,113,113,0.08)' : 'var(--c-ok-dim)'}; border: 1px solid {ev.isError ? 'rgba(248,113,113,0.3)' : 'rgba(34,197,94,0.25)'};">
								<div class="mb-1 text-[0.6rem] font-semibold" style="color: {ev.isError ? '#f87171' : 'var(--c-ok)'};">
									{ev.isError ? '✗ result (error)' : '✓ result'}
								</div>
								<div style="color: var(--c-ink-0); white-space: pre-wrap; word-break: break-word;">{ev.text}</div>
							</div>
						{/if}
					{/each}
				</div>
			</div>
		{/if}
	{/if}
</div>
