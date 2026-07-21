<script lang="ts">
	import { MOCK } from './mock-data';

	const needsAndRunning = MOCK.sessions.filter((s) => s.state !== 'idle').slice(0, 3);
</script>

<div class="min-h-full c-orbs px-4 pb-24 pt-3" style="color: var(--c-ink-0);">
	<!-- stat ribbon -->
	<div
		class="flex items-center justify-center gap-2 text-[0.7rem] whitespace-nowrap"
		style="font-family: var(--c-mono); color: var(--c-ink-1);"
	>
		<span>${MOCK.burnPerHr.toFixed(2)}/hr</span>
		<span style="color: var(--c-ink-2);">·</span>
		<span>{MOCK.sessionsTotal} sess</span>
		<span style="color: var(--c-ink-2);">·</span>
		<span>jobs {MOCK.tiles.jobsOk}<span style="color: var(--c-ok);">✓</span> <span style="color: var(--c-accent);">{MOCK.tiles.jobsFailed}✗</span></span>
		<span style="color: var(--c-ink-2);">·</span>
		<span style="color: var(--c-accent);">{MOCK.needsYou} needs you</span>
	</div>

	<!-- command-palette hero -->
	<div class="mt-10 mb-8">
		<div class="text-center text-[0.65rem] tracking-[0.3em]" style="color: var(--c-ink-2);">
			LAUNCH DECK · AGENTIC OS
		</div>
		<div
			class="c-glass mt-3 flex items-center gap-3 px-4 py-4"
			style="box-shadow: 0 18px 50px -12px rgba(0,0,0,0.75), 0 0 0 1px rgba(99,102,241,0.14), 0 0 42px rgba(99,102,241,0.10);"
		>
			<span style="color: var(--c-ink-2);">⌘</span>
			<span class="text-sm" style="color: var(--c-ink-1);">Jump to a session, project, job…</span>
			<span class="ml-auto h-4 w-[2px] animate-pulse" style="background: var(--c-ink-1);"></span>
		</div>
		<div class="mt-2 text-center text-[0.65rem]" style="color: var(--c-ink-2);">
			everything at your command — one tap from here
		</div>
	</div>

	<!-- top cards: needs-you first, large and tappable -->
	<div class="space-y-3">
		{#each needsAndRunning as s}
			<div class="c-glass px-5 py-4 {s.state === 'needs-you' ? 'c-need-card' : ''}">
				<div class="flex items-center gap-3">
					<span class="c-dot {s.state === 'needs-you' ? 'c-dot-need' : 'c-dot-run'}"></span>
					<div class="min-w-0">
						<div class="truncate text-base font-semibold" style="font-family: var(--c-mono);">{s.name}</div>
						<div class="truncate text-xs" style="color: var(--c-ink-1);">{s.project} — {s.why}</div>
					</div>
					<div class="ml-auto text-right">
						<div class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">{s.age}</div>
						<div class="text-xs" style="font-family: var(--c-mono); color: var(--c-ink-1);">{s.burn}</div>
					</div>
				</div>
				<div class="mt-3 flex gap-2">
					<button
						class="flex-1 rounded-lg py-2 text-xs font-semibold"
						style="background: {s.state === 'needs-you' ? 'var(--c-accent-dim)' : 'rgba(255,255,255,0.05)'};
						       color: {s.state === 'needs-you' ? 'var(--c-accent)' : 'var(--c-ink-0)'};
						       border: 1px solid {s.state === 'needs-you' ? 'rgba(255,176,32,0.4)' : 'var(--c-glass-border)'};"
					>
						{s.state === 'needs-you' ? 'Answer in Claude ↗' : 'Open in Claude ↗'}
					</button>
					<button
						class="rounded-lg px-3 py-2 text-xs"
						style="border: 1px solid var(--c-glass-border); color: var(--c-ink-1);"
					>
						⋯
					</button>
				</div>
			</div>
		{/each}
	</div>

	<div class="mt-8 text-center text-[0.65rem]" style="color: var(--c-ink-2);">estate ▾</div>

	<!-- compact estate bento below the fold -->
	<div class="mt-3 grid grid-cols-3 gap-2">
		<div class="c-glass px-3 py-2.5 text-center">
			<div class="text-lg font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.spendToday}</div>
			<div class="text-[0.6rem]" style="color: var(--c-ink-2);">TODAY</div>
		</div>
		<div class="c-glass px-3 py-2.5 text-center">
			<div class="text-lg font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.efforts}</div>
			<div class="text-[0.6rem]" style="color: var(--c-ink-2);">EFFORTS</div>
		</div>
		<div class="c-glass px-3 py-2.5 text-center">
			<div class="text-lg font-semibold" style="font-family: var(--c-mono);">{MOCK.tiles.skills}</div>
			<div class="text-[0.6rem]" style="color: var(--c-ink-2);">SKILLS</div>
		</div>
		<div class="c-glass col-span-3 px-4 py-2.5">
			<div class="flex items-center justify-between text-xs" style="font-family: var(--c-mono);">
				<span style="color: var(--c-ink-2);">SINCE {MOCK.lastOpened.toUpperCase()}</span>
				<span>
					{MOCK.delta.finished} finished · {MOCK.delta.spent} ·
					<span style="color: var(--c-accent);">{MOCK.delta.jobsFailed} failed</span>
				</span>
			</div>
		</div>
	</div>
</div>
