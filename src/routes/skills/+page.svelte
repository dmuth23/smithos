<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import type { PageData } from './$types.js';

	let { data }: { data: PageData } = $props();
	const { summary } = data;

	/** Badge colors by memory type. */
	function typeColor(type: string): string {
		if (type === 'user') return '#6366f1';
		if (type === 'feedback') return '#fbbf24';
		if (type === 'project') return 'var(--c-ok)';
		if (type === 'reference') return 'var(--c-ink-2)';
		return 'var(--c-ink-1)';
	}

	function typeBg(type: string): string {
		if (type === 'user') return 'rgba(99, 102, 241, 0.14)';
		if (type === 'feedback') return 'rgba(251, 191, 36, 0.14)';
		if (type === 'project') return 'var(--c-ok-dim)';
		if (type === 'reference') return 'rgba(255, 255, 255, 0.07)';
		return 'rgba(255, 255, 255, 0.05)';
	}

	/** Shorten a symlink target for display: /home/<user>/ → ~/  */
	function shortTarget(t: string): string {
		return t.replace(/^\/(?:home|Users)\/[^/]+\//, '~/');
	}

	/** Expandable memory entries — track by `projectSlug/fileName`. */
	let expanded = $state(new Set<string>());

	function toggle(key: string) {
		const next = new Set(expanded);
		if (next.has(key)) next.delete(key);
		else next.add(key);
		expanded = next;
	}

	const totalMemoryEntries = summary.memory.reduce((n, s) => n + s.entries.length, 0);
</script>

<svelte:head>
	<title>Skills — Agentic OS</title>
	<meta name="theme-color" content="#0a0b0e" />
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<!-- Page header -->
	<div class="flex items-baseline justify-between">
		<div>
			<a href="/" class="text-xs no-underline" style="font-family: var(--c-mono); color: var(--c-ink-2);">← cockpit</a>
			<div class="mt-1 text-lg font-medium">Skills & Memory</div>
			<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">SKILLS · THE LIBRARY</div>
		</div>
	</div>

	<p class="mt-3 text-sm" style="color: var(--c-ink-1);">
		{summary.skills.length} installed skills from
		<code style="color: #6366f1;">~/.claude/skills/</code>
		—
		{#if summary.usageCapped}
			usage counts from recent sessions ({summary.scannedFiles} files scanned, capped per project)
		{:else}
			{summary.scannedFiles} session files scanned for usage counts
		{/if}
		· {totalMemoryEntries} memory entries across {summary.memory.length} project scopes
	</p>

	<!-- ─── Skills section ──────────────────────────────────────────────── -->
	<section class="mt-8">
		<h2 class="text-xs font-semibold uppercase tracking-widest mb-3" style="color: #6366f1;">
			Skills
		</h2>

		<div class="c-glass overflow-x-auto">
			<table class="w-full text-sm border-collapse">
				<thead>
					<tr style="background: rgba(255, 255, 255, 0.03);">
						<th class="text-left px-4 py-2.5 font-medium text-xs uppercase tracking-wide" style="color: var(--c-ink-2);">Name</th>
						<th class="text-left px-4 py-2.5 font-medium text-xs uppercase tracking-wide" style="color: var(--c-ink-2);">Description</th>
						<th class="text-right px-4 py-2.5 font-medium text-xs uppercase tracking-wide" style="color: var(--c-ink-2);">Uses</th>
						<th class="text-left px-4 py-2.5 font-medium text-xs uppercase tracking-wide hidden lg:table-cell" style="color: var(--c-ink-2);">Source</th>
					</tr>
				</thead>
				<tbody>
					{#each summary.skills as skill}
						<tr style="border-top: 1px solid rgba(255, 255, 255, 0.07);">
							<td class="px-4 py-3 align-top">
								<div class="flex items-center gap-2 flex-wrap">
									<span class="font-mono text-sm" style="color: var(--c-ink-0);">{skill.name}</span>
									{#if skill.stale}
										<span class="text-xs px-1.5 py-0.5 rounded" style="background: rgba(255, 255, 255, 0.08); color: var(--c-ink-1);">stale</span>
									{/if}
								</div>
							</td>
							<td class="px-4 py-3 align-top text-sm" style="color: var(--c-ink-1); max-width: 26rem;">
								{skill.description || '—'}
							</td>
							<td class="px-4 py-3 align-top text-right font-mono">
								{#if skill.totalCount > 0}
									<span style="color: var(--c-ok);">{skill.totalCount}</span>
									{#if skill.recentCount > 0 && skill.recentCount < skill.totalCount}
										<div class="text-xs mt-0.5" style="color: var(--c-ink-2);">{skill.recentCount} recent</div>
									{:else if skill.recentCount === skill.totalCount && skill.totalCount > 0}
										<div class="text-xs mt-0.5" style="color: var(--c-ink-2);">all recent</div>
									{/if}
								{:else}
									<span style="color: var(--c-ink-2);">0</span>
								{/if}
							</td>
							<td class="px-4 py-3 align-top hidden lg:table-cell">
								{#if skill.symlink && skill.symlinkTarget}
									<span class="text-xs font-mono" style="color: var(--c-ink-2);" title={skill.symlinkTarget}>
										→ {shortTarget(skill.symlinkTarget)}
									</span>
								{:else if skill.symlink}
									<span class="text-xs" style="color: var(--c-ink-2);">→ (symlink)</span>
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</section>

	<!-- ─── Memory section ──────────────────────────────────────────────── -->
	<section class="mt-8">
		<h2 class="text-xs font-semibold uppercase tracking-widest mb-3" style="color: #6366f1;">
			Memory
		</h2>

		{#if summary.memory.length === 0}
			<div class="c-glass px-4 py-3 text-sm" style="color: var(--c-ink-1);">
				No memory files found in <code>~/.claude/projects/*/memory/</code>.
			</div>
		{:else}
			{#each summary.memory as scope}
				<div class="mb-6">
					<h3 class="text-xs font-semibold uppercase tracking-widest mb-2" style="color: var(--c-ink-2);">
						{scope.project}
						<span class="normal-case ml-1" style="color: var(--c-ink-2);">({scope.entries.length})</span>
					</h3>

					<div class="space-y-1.5">
						{#each scope.entries as entry}
							{@const key = `${scope.projectSlug}/${entry.fileName}`}
							<div class="c-glass overflow-hidden">
								<button
									type="button"
									class="w-full flex items-start gap-3 px-4 py-3 text-left"
									onclick={() => toggle(key)}
									style="cursor: pointer; background: none; border: none; display: flex;"
								>
									<!-- Type badge -->
									<span
										class="shrink-0 text-xs px-1.5 py-0.5 rounded font-mono mt-0.5"
										style="background: {typeBg(entry.type)}; color: {typeColor(entry.type)};"
									>{entry.type}</span>

									<!-- Name + description -->
									<div class="flex-1 min-w-0">
										<div class="font-mono text-sm" style="color: var(--c-ink-0);">{entry.name}</div>
										{#if entry.description}
											<div class="text-xs mt-0.5 leading-relaxed" style="color: var(--c-ink-1);">{entry.description}</div>
										{/if}
									</div>

									<!-- Expand chevron -->
									<span class="shrink-0 text-xs mt-1" style="color: var(--c-ink-2);">
										{expanded.has(key) ? '▲' : '▼'}
									</span>
								</button>

								{#if expanded.has(key) && entry.body}
									<div
										class="px-4 pb-4 pt-1 text-xs border-t"
										style="border-color: rgba(255, 255, 255, 0.07); color: var(--c-ink-1); white-space: pre-wrap; font-family: var(--c-mono); line-height: 1.5;"
									>{entry.body}</div>
								{/if}
							</div>
						{/each}
					</div>
				</div>
			{/each}
		{/if}
	</section>
</div>
