<script lang="ts">
	import { MOCK } from './mock-data';

	// mockup-only: tap the verdict to preview both states
	let needsYou = $state(true);

	const waiting = MOCK.sessions.filter((s) => s.state === 'needs-you');
</script>

<div class="min-h-full c-grid-tex px-4 pb-24 pt-4" style="background: var(--c-bg-0); color: var(--c-ink-0);">
	<div class="text-center text-[0.65rem] tracking-[0.3em]" style="color: var(--c-ink-2);">
		SITUATION BOARD · AGENTIC OS
	</div>

	<!-- the verdict — one glanceable question, answered -->
	<button
		class="mx-auto mt-10 mb-2 block w-full text-center"
		onclick={() => (needsYou = !needsYou)}
		aria-label="toggle mockup verdict state"
	>
		{#if needsYou}
			<div class="text-4xl font-bold tracking-tight" style="color: var(--c-accent);">
				<span class="c-dot c-dot-need mr-3 inline-block h-3 w-3 align-middle"></span>NEEDS YOU
			</div>
			<div class="mt-2 text-sm" style="color: var(--c-ink-1);">
				1 session waiting on a permission · rest of the estate nominal
			</div>
		{:else}
			<div class="text-4xl font-bold tracking-tight" style="color: var(--c-ok);">ALL NOMINAL</div>
			<div class="mt-2 text-sm" style="color: var(--c-ink-1);">
				{MOCK.running} running quietly · nothing waiting on you
			</div>
		{/if}
		<div class="mt-3 text-[0.6rem]" style="color: var(--c-ink-2);">(mockup: tap verdict to preview both states)</div>
	</button>

	<!-- needs-you expansion -->
	{#if needsYou}
		<div class="mx-auto mt-4 max-w-md space-y-2.5">
			{#each waiting as s}
				<div class="c-glass c-need-card px-4 py-3">
					<div class="flex items-center gap-2.5">
						<span class="c-dot c-dot-need"></span>
						<span class="text-sm font-medium" style="font-family: var(--c-mono);">{s.name}</span>
						<span class="ml-auto text-xs" style="font-family: var(--c-mono); color: var(--c-ink-2);">{s.age}</span>
					</div>
					<div class="mt-1 pl-[1.15rem] text-xs" style="color: var(--c-ink-1);">{s.project} — {s.why}</div>
					<button
						class="mt-2.5 ml-[1.15rem] rounded-lg px-3 py-1.5 text-xs font-semibold"
						style="background: var(--c-accent-dim); color: var(--c-accent); border: 1px solid rgba(255,176,32,0.4);"
					>
						Answer in Claude ↗
					</button>
				</div>
			{/each}
		</div>
	{/if}

	<!-- compact live bento -->
	<div class="mx-auto mt-8 grid max-w-md grid-cols-2 gap-2.5">
		<div class="c-glass px-4 py-3">
			<div class="text-[0.6rem] tracking-[0.2em]" style="color: var(--c-ink-2);">SESSIONS</div>
			<div class="mt-1 flex items-baseline gap-2">
				<span class="text-xl font-semibold" style="font-family: var(--c-mono);">{MOCK.sessionsTotal}</span>
				<span class="c-dot c-dot-run"></span>
				<span class="text-xs" style="color: var(--c-ink-1);">{MOCK.running} active</span>
			</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.6rem] tracking-[0.2em]" style="color: var(--c-ink-2);">BURN</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">
				${MOCK.burnPerHr.toFixed(2)}<span class="text-xs" style="color: var(--c-ink-1);">/hr</span>
			</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.6rem] tracking-[0.2em]" style="color: var(--c-ink-2);">JOBS 24H</div>
			<div class="mt-1 text-xl font-semibold" style="font-family: var(--c-mono);">
				{MOCK.tiles.jobsOk}<span style="color: var(--c-ok);">✓</span>
				<span class="text-sm" style="color: var(--c-accent);">{MOCK.tiles.jobsFailed}✗</span>
			</div>
		</div>
		<div class="c-glass px-4 py-3">
			<div class="text-[0.6rem] tracking-[0.2em]" style="color: var(--c-ink-2);">SINCE LAST OPEN</div>
			<div class="mt-1 text-sm" style="font-family: var(--c-mono);">
				{MOCK.delta.finished} done · {MOCK.delta.spent}
			</div>
		</div>
	</div>

	<div class="mx-auto mt-6 max-w-md text-center text-xs" style="color: var(--c-ink-2);">
		full estate list one tap below — the board answers "can I relax?" without a scroll
	</div>
</div>
