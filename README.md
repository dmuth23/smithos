# SmithOS

> The best thing about being Smith: there are so many of me.

Mission control for your [Claude Code](https://claude.com/claude-code) agent
estate — a self-hosted web cockpit that watches every session, agent, skill,
and scheduled run on your box, live.

SmithOS reads the state Claude Code already writes to disk (`~/.claude/`) plus
the live process table. No cloud, no telemetry, no database — it renders what
is actually happening on your machine.

## What you get

- **Cockpit** (`/`) — live view of every running Claude session: context
  fill, burn rate, subagents, recent "Done" sessions, usage-cap strip
  (5h block / weekly windows, straight from your subscription limits).
- **Sessions** (`/sessions`) — every transcript on disk, per-project, with
  token/cost breakdowns (cache read/write/output) and cold-resume re-warm cost.
- **Projects** (`/projects`) — your project checkouts with git state (branch,
  dirty, unpushed), last commit, session-state presence.
- **Skills** (`/skills`) — installed skill library with real usage counts
  mined from transcripts, plus per-project memory files.
- **Usage** (`/usage`) — which project ate the cap window: share per project
  inside the active 5h block and week.
- **Dispatch** (`/dispatch`, opt-in) — fire headless `claude` runs from the
  browser and watch results land.

## Requirements

- Linux (tested on Ubuntu; macOS mostly works — process-table features are
  Linux-first)
- Node.js 20+
- Claude Code installed and in use — the app renders *your* existing estate;
  a fresh install with no sessions will look empty

## Install

```bash
git clone https://github.com/dmuth23/smithos.git
cd smithos
npm install
npm run build
node build          # serves on http://localhost:4173
```

Dev mode: `npm run dev` (port 5173).

### Configuration (env vars, all optional)

| Var | Default | What |
|---|---|---|
| `PORT` / `HOST` | `4173` / all | Listen address |
| `PROJECTS_ROOT` | `~/projects` | Root of your project checkouts; session slugs and the project board derive from it |
| `DISPATCH_ENABLED` | off | `1` arms the dispatch console (spawns headless `claude` runs from the browser). Read the security note first |
| `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` | off | Verify Cloudflare Access JWTs on every request — only if you front the app with a Cloudflare tunnel + Access |

Project board: if `<PROJECTS_ROOT>/CLAUDE.md` contains an
`## Active projects` markdown table (Project / Path / Notes columns, grouped
by `###` domain headings), it is used; otherwise every directory under
`PROJECTS_ROOT` is listed.

### Run as a service (systemd, survives reboot)

```bash
# edit WorkingDirectory in deploy/smithos.service to your clone path, then:
cp deploy/smithos.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now smithos
loginctl enable-linger $USER
```

## Security

SmithOS is built for a **trusted LAN**. It exposes your session transcripts,
project paths, and usage data to anyone who can reach the port — and with
`DISPATCH_ENABLED=1` it will launch `claude` processes on request.

- Default posture: bind LAN, no auth. Do not port-forward it to the internet.
- Public exposure is supported only behind an authenticating proxy; built-in
  support exists for Cloudflare Access (`CF_ACCESS_*` vars — requests without
  a signature-valid Access JWT for this app are rejected; LAN stays trusted).
- Keep `DISPATCH_ENABLED` off unless every network path to the app is
  authenticated.

## How it works

Server-side SvelteKit (Node adapter) reading:

- `~/.claude/projects/**/*.jsonl` — session transcripts (tokens, cost, names)
- `~/.claude/sessions/` — the CLI's live-session registry
- `~/.claude/skills/` — installed skills (symlink-aware)
- `~/.claude/.credentials.json` — only to query your own usage-limit windows;
  degrades gracefully if absent
- the process table — live `claude` processes, RSS, uptime

Nothing is written outside the repo's `var/` directory (dispatch run logs).
Nothing leaves your machine.

## Stack

SvelteKit 2 + Svelte 5, TypeScript, Tailwind 4, Node adapter. No database.

## For Kai

This is your last chance. After this, there is no turning back.

You take the **blue pill** — you close the tab, wake up in your terminal,
and believe whatever `htop` tells you.

You take the **red pill** — you `git clone`, and SmithOS shows you how deep
the agent hole goes.

Welcome to the desert of the real. — Doug (and Smith)

---

*Mr. Anderson runs the agents. Smith watches Smith.*
