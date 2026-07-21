<script lang="ts">
	import '$lib/cockpit/tokens.css';
	import type { PageData } from './$types.js';

	let { data }: { data: PageData } = $props();

	const { groups, efforts } = data;

	// Index efforts by project name for quick lookup
	const effortsByProject = new Map<string, typeof efforts>();
	for (const e of efforts) {
		if (!effortsByProject.has(e.project)) effortsByProject.set(e.project, []);
		effortsByProject.get(e.project)!.push(e);
	}

	function relativeTime(isoDate: string | null): string {
		if (!isoDate) return '—';
		const d = new Date(isoDate);
		const diff = Date.now() - d.getTime();
		const days = Math.floor(diff / 86400000);
		if (days === 0) return 'today';
		if (days === 1) return '1d ago';
		if (days < 30) return `${days}d ago`;
		const months = Math.floor(days / 30);
		return `${months}mo ago`;
	}
</script>

<svelte:head>
	<title>Projects — Agentic OS</title>
</svelte:head>

<div class="min-h-dvh c-orbs c-grid-tex px-4 pb-16 pt-4" style="color: var(--c-ink-0);">
	<a href="/" class="text-xs no-underline" style="font-family: var(--c-mono); color: var(--c-ink-2);">← cockpit</a>
	<div class="mt-1 text-lg font-medium">Projects</div>
	<div class="text-[0.6rem] tracking-[0.25em]" style="color: var(--c-ink-2);">PROJECTS · THE ESTATE</div>
	<p class="mt-2 text-xs" style="color: var(--c-ink-1);">
		Live board from <code style="font-family: var(--c-mono); color: #6366f1;">~/projects/CLAUDE.md</code>
		— {groups.reduce((n, g) => n + g.projects.length, 0)} projects,
		{efforts.length} efforts
	</p>

	<!-- Domain groups -->
	{#each groups as group}
		<section class="mt-6">
			<h2 class="text-[0.65rem] font-semibold uppercase tracking-widest mb-2" style="color: #6366f1;">
				{group.domain}
			</h2>

			<div class="space-y-2">
				{#each group.projects as project}
					{@const projectEfforts = effortsByProject.get(project.name) ?? []}
					{@const statusColor = !project.exists
						? '#f87171'
						: !project.git.isGit
							? 'var(--c-ink-2)'
							: project.git.dirty
								? '#fbbf24'
								: 'var(--c-ok)'}
					<div class="c-glass px-4 py-3">
						<div class="flex items-start gap-3">
							<!-- Git status indicator -->
							<div
								class="mt-1.5 w-2 h-2 rounded-full shrink-0"
								style="background: {statusColor};"
								title={!project.exists ? 'directory missing' : !project.git.isGit ? 'not a git repo' : project.git.dirty ? 'dirty' : 'clean'}
							></div>

							<div class="flex-1 min-w-0">
								<!-- Name row -->
								<div class="flex items-center gap-2 flex-wrap">
									<span class="font-medium text-sm">{project.name}</span>

									{#if project.git.isGit && project.git.branch}
										<span
											class="text-xs px-1.5 py-0.5 rounded"
											style="font-family: var(--c-mono); background: rgba(99, 102, 241, 0.12); color: #6366f1;"
										>
											{project.git.branch}
										</span>
									{/if}

									{#if project.hasStateMd}
										<span
											class="text-xs px-1.5 py-0.5 rounded"
											style="background: var(--c-ok-dim); color: var(--c-ok);"
										>
											STATE
										</span>
									{/if}

									{#if !project.exists}
										<span
											class="text-xs px-1.5 py-0.5 rounded"
											style="background: rgba(248, 113, 113, 0.12); color: #f87171;"
										>
											missing
										</span>
									{/if}
								</div>

								<!-- Path + notes -->
								<div class="text-xs mt-0.5 truncate" style="font-family: var(--c-mono); color: var(--c-ink-2);">{project.path}</div>
								{#if project.notes}
									<div class="text-xs mt-1" style="color: var(--c-ink-1);">{project.notes.slice(0, 120)}{project.notes.length > 120 ? '…' : ''}</div>
								{/if}

								<!-- Last commit -->
								{#if project.git.lastCommitSubject}
									<div class="text-xs mt-1.5 flex items-center gap-1.5 flex-wrap">
										<span style="color: var(--c-ink-2);">last:</span>
										<span style="color: var(--c-ink-1);">{project.git.lastCommitSubject.slice(0, 80)}{project.git.lastCommitSubject.length > 80 ? '…' : ''}</span>
										<span style="color: var(--c-ink-2);">{relativeTime(project.git.lastCommitDate)}</span>
									</div>
								{/if}

								<!-- Effort chips -->
								{#if projectEfforts.length > 0}
									<div class="flex flex-wrap gap-1.5 mt-2">
										{#each projectEfforts as effort}
											<span
												class="text-xs px-2 py-0.5 rounded-full c-glass"
												style="font-family: var(--c-mono); color: #6366f1;"
												title={effort.goal ?? effort.slug}
											>
												{effort.slug.slice(0, 30)}
												{#if effort.phase}
													<span style="color: var(--c-ink-2);"> · {effort.phase.slice(0, 20)}</span>
												{/if}
											</span>
										{/each}
									</div>
								{/if}
							</div>

							<!-- Mtime -->
							<div class="text-xs shrink-0" style="font-family: var(--c-mono); color: var(--c-ink-2);">
								{relativeTime(project.mtime)}
							</div>
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/each}
</div>
