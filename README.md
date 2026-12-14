# ReFlow

[简体中文](README.zh-CN.md) · English

ReFlow is a local-first personal RSS reader for macOS, Windows, iPad, and the web. It combines a quiet three-pane reading workflow with a Go service that owns feed fetching, SQLite storage, scheduling, synchronization, AI tasks, and a versioned REST API.

![ReFlow icon](web/assets/brand/reflow-product-icon.png)

## Highlights

- Folo-inspired flat information architecture with resizable library, timeline, and reader panes
- Responsive iPad PWA and mobile REST interface using the same library as the desktop app
- RSS, Atom, JSON Feed, feed discovery, RSSHub URLs, OPML, full-text extraction, and FTS5 search
- Conditional HTTP refresh with ETag/Last-Modified validators, configurable polling policies, exponential failure backoff, and multi-key article deduplication
- Folders, tags, saved filters, automation rules, read later, starred items, and configurable shortcuts
- OpenAI-compatible and Ollama BYOK profiles with title translation, article summaries, key points, and article chat
- Optional bilingual foreign-title display and automatic article translation when opened
- FreshRSS, Google Reader compatible services, Miniflux, Fever, Feedbin, and Nextcloud News adapters
- Concurrent WebDAV and iCloud Drive library synchronization with conflict detection and explicit recovery choices
- `reflow` command-line interface for AI agents: working papers, tags, quick tasks, Dida365 and Apple Reminders task synchronization, literature identification from subscribed entries, and a machine-readable command catalog. Only open quick tasks participate in external task sync; completed tasks stay in ReFlow.
- Research workspace: working papers, submissions, publications, and a first-level deadline calendar with task range bars; quick tasks carry tags, notes, dates, and layered long-task threads; push/pull them to a Dida365 list, or merge them with Apple Reminders on macOS from the task page

Apple Reminders sync is local and opt-in: ReFlow uses a dedicated `Reflow` list (configurable with `REFLOW_REMINDERS_LIST`), stores its mapping in `~/Library/Application Support/reflow/reminders-sync.json`, and needs one-time macOS Automation permission. Titles, notes and due dates flow both ways only while the linked quick task is open on both sides. Once either side completes it, completion, edits and reopening no longer propagate; completed tasks stay in ReFlow. Start dates, tags and paper links stay in ReFlow. Apple’s scripting API cannot clear an existing due date, so clearing it in ReFlow leaves the reminder date in place and reports a warning instead of pulling it back.
- One-click handoff from a paper's next action to a linked quick task; the same tasks appear on the timeline, the research calendar, and the unscheduled list
- Chinese and English interfaces, light and dark themes, and five timeline views

## Screenshots

![ReFlow reader](docs/images/reflow-reader-en.png)

![Automatic translation settings](docs/images/reflow-settings-en.png)

## Install

Download the latest installer from [GitHub Releases](https://github.com/Zijinn/ReFlow/releases):

- `ReFlow-<version>-macos-universal.dmg` for Apple silicon and Intel Macs
- `ReFlow-<version>-windows-x64-setup.exe` for Windows 10/11

Each release contains only the DMG and EXE. GitHub automatically provides the matching source ZIP and TAR archives. Native installers are built by GitHub Actions; local packaging is intentionally not required.

## Sync

Reader service accounts synchronize subscriptions and read/starred state through their native APIs. WebDAV and iCloud Drive synchronize a portable ReFlow library snapshot containing feeds, articles, organization, reading state, and preferences.

WebDAV and iCloud targets are independent and may be enabled together. ReFlow records a fingerprint for each target: one-sided changes synchronize automatically, while independent changes on both sides stop with a conflict instead of silently overwriting data. The settings page then offers explicit upload-local and restore-from-cloud actions.

iCloud Drive synchronization uses the system's local iCloud folder. On macOS the default file is `iCloud Drive/ReFlow/reflow-library.json`; Windows can use the equivalent local iCloud Drive folder when iCloud for Windows is installed.

For a new device, connect the same WebDAV directory or sign in to the same Apple ID with iCloud Drive enabled, add the matching cloud target in ReFlow, and choose **Restore library from cloud**. Use **Replace cloud with local library** on the first device to establish the initial snapshot. iPad PWA clients do not read iCloud Drive directly; they connect to a computer running the ReFlow server.

## AI And Privacy

AI is optional. Provider keys are encrypted with the installation master key and never returned by the REST API. Remote endpoints require explicit approval before article content is transmitted; local Ollama endpoints stay on the device. Title translation sends only the title, while summaries, full translation, key points, and chat use the selected article content.

## Development

Requirements: Go 1.26+, Node.js 22+, and pnpm 11.

```bash
pnpm install
pnpm --dir web install
pnpm dev
```

The web client runs at `http://127.0.0.1:4173` and proxies the API at `http://127.0.0.1:7381`.

Run the full local verification suite:

```bash
make check
bash scripts/check-release-config.sh
```

Build only the web assets or run the desktop adapter without creating an installer:

```bash
pnpm --dir web build
pnpm desktop:dev
```

Desktop release assets use the Wails-compatible classic-script build:

```bash
pnpm --dir web build:desktop
```

The `reflow` CLI lets an AI agent or a script drive the same REST API. It is Go-only, so it builds without the web bundle:

```bash
make cli
./bin/reflow describe
```

[docs/cli.md](docs/cli.md) is its agent contract: the JSON envelope, exit codes, field rules, and the literature-identification thresholds. The REST contract itself is in [api/openapi.yaml](api/openapi.yaml), architecture and security decisions are in [docs](docs), and the interaction research behind the reader is in [research_rss_reader_references](research_rss_reader_references).

## Data And Security

SQLite is authoritative. Library data lives in the operating-system configuration directory named `ReFlow`. The rename is complete and no legacy data directory is read, so an existing library must be restored from a full local backup or re-synced from the cloud. The database and owner-only `master.key` must be kept together when restoring a full local backup.

Portable backups contain library content, research data, and tasks, but deliberately exclude device pairings, queued jobs, sync-account credentials, and AI provider profiles. Re-pair devices, re-authenticate sync accounts, and re-create AI profiles after a restore; this keeps a backup from minting credentials, scheduling remote work, or redirecting article content to a new endpoint.

ReFlow binds to loopback by default. LAN access must be enabled explicitly and uses one-time device pairing, hashed bearer tokens, and scoped origins. Non-loopback LAN listeners require TLS; when a trusted reverse proxy terminates TLS, set `REFLOW_ALLOW_INSECURE_LAN=true` explicitly. Reverse proxies must be listed by exact IP or CIDR in `REFLOW_TRUSTED_PROXIES`; only the immediate peer is classified, forwarded-address headers are ignored for authorization, and protected APIs still require a paired device token. Feed, synchronization, WebDAV, and AI HTTP endpoints share redirect validation, response limits, and SSRF protections; remote synchronization and AI endpoints require HTTPS unless private-network access is enabled, and private network access requires an account-level opt-in.

Portable JSON export and restore share a 500 MiB limit. This version accepts v2.5.0 and v2.5.1 backups and cloud snapshots. Reopening the web app offline offers read-only access to article bodies cached on this device within the last seven days.

## License

ReFlow is licensed under GPL-3.0-only. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The backend design builds on MrRSS; Folo is used as an information-architecture and interaction reference, and Fluent Reader informs synchronization and shortcut behavior.
