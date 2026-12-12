# services-toml — belt → APL service-discovery sync

`scripts/services-toml.mjs` (zero-dep Node ESM) generates the APL umbrella's
shared service-discovery file from the belt registry.

## Sync direction: the belt is the source of truth

```
Live4Ever tools/*.tool.json  --(services-toml.mjs)-->  swarm/services.toml  --(read-only)-->  APL components
```

- The APL components (prompt-enhancer, round-robin, development) only **read**
  `services.toml` at startup/on demand; they never update it (their
  `lab/onboarding.py` only seeds it on a fresh machine and refuses to
  overwrite).
- Ports therefore live in exactly one editable place on this machine: the belt
  manifests (`run.port` in `tools/prompt-enhancer.tool.json`,
  `tools/round-robin.tool.json`, `tools/apl-development.tool.json`).
- Change a port in the manifest → run `--write` → the APL siblings pick it up
  on their next read (development caches `[models]` per process; `[services]`
  is re-read on demand).

## Target path — the `%APPDATA%` gotcha

APL's README and docstrings say `%APPDATA%\swarm\services.toml`. **They lie.**
The parsers compute the path with `platformdirs.user_config_dir("swarm",
appauthor=False)` (see `services_path()` in each component's `discovery.py`,
charter §2.5), which on Windows is:

```
%LOCALAPPDATA%\swarm\services.toml      (e.g. C:\Users\<you>\AppData\Local\swarm\services.toml)
```

On Linux/macOS: `$XDG_CONFIG_HOME/swarm/services.toml` (default `~/.config/...`).
The script mirrors that resolution exactly. Override with `--out <path>` or the
`SWARM_SERVICES_TOML` env var.

## Schema (the APL parsers are the contract)

```toml
[services]                       # flat map: snake_case peer name -> base URL string
development     = "http://127.0.0.1:8767"
prompt_enhancer = "http://127.0.0.1:8765"
round_robin     = "http://127.0.0.1:8766"

[models]                         # optional string pins, NOT generated from the belt
development = "qwen3.5-4b-super-coder"
# round_robin_review = ""
```

Table headers may carry trailing comments (`[models] # operator pins`, with or
without a space before `#`) and are still recognized — a commented `[models]`
header's pins are preserved by `--write` like any other.

Hard limits imposed by the parser code (`get_peer_url` / `get_all_peers`):

- Values must be **strings**; anything else is ignored (and unknown keys under
  `[services]` become phantom peers), so belt `kind`/`capabilities` have **no
  representation** and are deliberately not emitted — they stay in the
  manifests.
- Peer names are **snake_case** (`round_robin`, not `round-robin`); kebab-case
  will not match the loaders' lookup table.
- Trailing slashes are stripped on read; a malformed file makes the loaders
  silently fall back to baked-in DEFAULTS.

Belt id → peer name mapping (hardcoded in the script):

| belt tool id      | APL peer name     |
|-------------------|-------------------|
| `prompt-enhancer` | `prompt_enhancer` |
| `round-robin`     | `round_robin`     |
| `apl-development` | `development`     |

`[models]` is not derivable from the belt (it pins which LLM each APL role
runs). On `--write` the `[models]` table is **preserved verbatim** from the
existing file, together with the doc-comment block directly above its header;
a fresh file gets the commented template from APL's `lab/onboarding.py`.

## Usage

```bash
node scripts/services-toml.mjs            # dry run — print TOML to stdout (default)
node scripts/services-toml.mjs --check    # diff generated vs existing; exit 1 on drift
node scripts/services-toml.mjs --write    # back up, then write
node scripts/services-toml.mjs --out PATH # override target (testing)
```

- `--write` first copies any existing file to `services.toml.bak-<timestamp>-<pid>`
  next to it (e.g. `services.toml.bak-20261210113934-18204`), then writes
  atomically (pid-suffixed tmp file + rename, same trick as `lab/onboarding.py`).
  It prints a warning listing hand-written lines it cannot regenerate.
- `--check` compares the `[services]` map semantically (missing /
  changed / extra keys) and flags anything `--write` would silently drop:
  unparsable or comment lines inside `[services]`, a preamble that differs
  from the generated header, and tables other than `[services]`/`[models]`.
  Exit 0 = in sync, 1 = drift, 2 = usage error.
- Suggested cadence: run `--check` in a morning routine or before booting the
  APL umbrella (`python lab/launch.py` in `C:\Dev\Claude\Projects\APL`).

## Adding a service

1. Register it in the belt (`tools/<id>.tool.json` with `run.port`) and, if it
   is a new APL peer, add its APL-side name to `SWARM_KEYS` in
   `scripts/services-toml.mjs`.
2. `node scripts/services-toml.mjs --write`.
