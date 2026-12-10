# ClawDesk

[Русская версия](README.md)

ClawDesk is a control panel for [OpenClaw](https://github.com/openclaw/openclaw) that you install on your own server.
OpenClaw runs AI agents but is configured through a terminal and files. ClawDesk gives you the same in a browser:
the owner creates a main agent, connects Telegram and their services, and then adds junior agents: a nutritionist,
a coach, an accountant, or a whole project team.

## What it does

- **Two modes, switchable in settings.** Personal assistant: a main agent plus helpers for your own life.
  Company: a team of agents with roles, shared documents, requests to the owner, and a Telegram group.
- **Agents from templates.** Nutritionist, Coach, Finance, Accountant, YouTube, Social media, or your own. Any agent
  can be edited in the panel and saved as your own template.
- **Any model.** Claude, OpenAI, DeepSeek, Qwen, Kimi, GLM, MiniMax, local models, or a subscription. Each owner
  connects their own key; the panel offers only the models the key can actually use.
- **Telegram.** Talk to the agents from Telegram, one bot per agent if you want; the owner approves sensitive
  actions with buttons.
- **Background work.** The main agent hands tasks to junior agents and answers you right away; juniors can ask the
  main agent questions.
- **My Chrome.** Agents can work in the owner's signed-in Chrome through the OpenClaw extension.
- **Schedules, documents, Google and GitHub connections, MCP servers.**
- **Alerts.** When an agent's run fails or the Gateway goes down, the owner gets a message in Telegram.
- **Safe updates and backups.** An update that does not come up healthy is rolled back; nightly backups, restore
  with one command.
- **Desktop app** (Windows, Linux): installs ClawDesk on a server over SSH or runs it in Docker Desktop.
- **Interface languages:** Russian, English, Tajik.

## How it works

```
browser / desktop ──HTTP──▶ panel (Fastify BFF + Vue) ──WS loopback──▶ OpenClaw Gateway ──▶ models, Telegram, services
```

The browser talks only to the panel's backend. The backend is the Gateway's only client; tokens and secrets stay on
the server. OpenClaw is a dependency, not a fork: its version is pinned in `deploy/openclaw.version`, and every new
version is checked against a live Gateway before it is offered.

Details, in Russian: [docs/operations.md](docs/operations.md), [docs/architecture.md](docs/architecture.md).

## Server requirements

Ubuntu 22.04 / 24.04 or Debian 12, x86-64, ports 80 and 443 open.

| | Minimum | Recommended |
|---|---|---|
| CPU | 2 cores | 4 cores |
| Memory | 4 GB and a 4 GB swap file | 8 GB and a 4 GB swap file |
| Disk | 20 GB | 40 GB SSD |
| Enough for | the main agent and one or two juniors | a team of agents, schedules, the browser, building images on the server |

Most of the memory goes to the OpenClaw
Gateway, and it grows with the number of agents; the panel and Caddy together take under 300 MB. Local memory search for agents (turned on in the panel) holds about 2 GB more; on a 4 GB server choose
"Keywords only" search. Models run at the
provider, so no GPU is needed. You need a key or a subscription for at least one model provider.

## Install

```bash
git clone https://github.com/khusravkhon/clawdesk.git
sudo bash clawdesk/deploy/install.sh --domain panel.example.com
```

A domain is optional: without one the panel gets an address like `<ip>.sslip.io`. The installer sets up Docker,
builds the images, starts the Gateway, the panel and Caddy (Let's Encrypt certificate), and prints a link
`https://<domain>/setup?code=…` where you set the owner's password.

Running the same `install.sh` again updates the code and restarts the stack. Data (`/var/lib/clawdesk`) and
`deploy/.env` are kept. Run only one installer at a time.

## Development

Needs Node ≥ 22.19 (24 LTS is better), pnpm 10, Docker.

```bash
pnpm install
bash deploy/scripts/init.sh --dev        # Gateway in Docker on 127.0.0.1:18789, creates apps/bff/.env
pnpm dev:bff                             # backend on :8787
pnpm dev:web                             # panel on :5173 (proxies /api to the backend)
```

Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and the contract test against a live Gateway
`bash deploy/scripts/contract.sh`.

## License

MIT. OpenClaw is distributed under its own MIT license.
