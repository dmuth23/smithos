// PLAUSIBLE FAKE DATA for the increment-1 landing mockups. Never wire this to
// real views — increment 2 replaces it with live endpoints.

export type MockSession = {
	name: string;
	project: string;
	state: 'needs-you' | 'running' | 'idle';
	why: string;
	age: string;
	burn: string;
};

export const MOCK = {
	burnPerHr: 4.27,
	sessionsTotal: 5,
	running: 2,
	needsYou: 1,
	lastOpened: '38 min ago',
	delta: { finished: 3, spent: '$2.14', jobsFailed: 1, skillsAdded: 1 },
	tiles: {
		spendToday: '$18.40',
		jobsOk: 6,
		jobsFailed: 1,
		skills: 34,
		efforts: 4,
		projects: 30
	},
	sessions: [
		{
			name: 'migrate-config',
			project: 'ha-thegrove',
			state: 'needs-you',
			why: 'permission: write configuration.yaml',
			age: '6m',
			burn: '$1.10/hr'
		},
		{
			name: 'mission-control-rethink',
			project: 'agentic-os',
			state: 'running',
			why: 'building increment 1',
			age: '2h 14m',
			burn: '$2.86/hr'
		},
		{
			name: 'backup-audit',
			project: 'homelab',
			state: 'running',
			why: 'scanning restic snapshots',
			age: '41m',
			burn: '$0.31/hr'
		},
		{
			name: 'fix-nfc-scan',
			project: 'spooltap2',
			state: 'idle',
			why: 'waiting since 09:12',
			age: '5h',
			burn: '—'
		},
		{
			name: 'orca-profile-sync',
			project: 'OrcaSlicer-bambulab',
			state: 'idle',
			why: 'complete, unreviewed',
			age: '1d',
			burn: '—'
		}
	] as MockSession[]
};

export function greetingFor(d: Date, name?: string | null): string {
	const who = name || 'operator';
	const h = d.getHours();
	if (h < 5) return `Up late, ${who}.`;
	if (h < 12) return `Good morning, ${who}.`;
	if (h < 18) return `Good afternoon, ${who}.`;
	return `Good evening, ${who}.`;
}
