# Powerlaw Core

Powerlaw uses local metadata to summarize AI collaboration, help practice reusable moves, and identify evidence-backed cleanup candidates. It runs offline and keeps source prompts, code, filenames, and paths out of reports.

## Quick start

```sh
powerlaw scan
powerlaw scan --window 14 --scope work --html report.html
powerlaw scan --schema-v1
powerlaw schema --v1.1
powerlaw mission --start attachment_turn
powerlaw mission --playbook
powerlaw activity --sample
powerlaw tuneup --list
powerlaw mcp
```

The default snapshot follows [v1.1](schema/snapshot.v1.1.json). The [v1 fallback](schema/snapshot.v1.json) uses numeric zero for coverage values its schema cannot represent as unknown. The HTML report works from a local file. Its buttons copy prompts and terminal commands. Run the commands locally and regenerate the report to refresh verified progress.

## Sources and privacy

Powerlaw reads Codex rollouts, Claude Code project transcripts, Cursor chat metadata, and structured local records from supported Antigravity and desktop assistant directories. Cursor's SQLite reader uses the system `sqlite3` command. Unsupported formats are unobserved. Activity sampling on macOS uses the foreground application name and bundle identifier. Regular samples, such as one per minute, enable duration measurements. Other platforms report the sample as unobserved.

State lives in `~/.powerlaw`. Setting `POWERLAW_HOME` also isolates ordinary adapter discovery under its `sources/` subdirectory. In `config.json` you can set `workDirs`, `personalDirs`, `sourceScopes`, and the existing `privacy.whitelistDirs` and `privacy.blacklistKeywords` filters. The work and personal views include events with the corresponding classification.

For Tune-up, Powerlaw discovers supported local skill, rule and automation files. Additional inventory can be declared in `tuneup/inventory.json` with an `entries` array, each entry identifying a `root`, relative `file`, `kind` and optional local `identity`. Tune-up usage metadata may be read from `tuneup/usage/`. A `usage_coverage` record with an `area` of `skills`, `tools` or `wishlist`, an observed timestamp and verified flag represents a day of evidence for that area. File age alone cannot establish inactivity. Archive with `powerlaw tuneup --archive <id> --confirm` and restore with `powerlaw tuneup --restore <archive-id>`.

## Browser setup

Load the packaged `extension/` directory as an unpacked extension in Chromium. Use its extension ID to register the local Native Messaging host on macOS or Linux.

```sh
powerlaw bridge --install <extension-id> --browser chrome
powerlaw probe
```

Open a supported chat and send one turn before running the probe. The first received turn earns one Drive point. Subsequent turns in a chat marked **用当前会话练** can verify a Move. For an explicit local session binding, use `powerlaw mission --start <move-id> --session <token>`.

## Verification

`npm run ci` runs the repository guardrails and the isolation, scoring, mission, rollback, command and report tests.

Powerlaw Core is licensed under [Apache License 2.0](LICENSE).
