<p align="center"><img src=".github/banner.png" alt="soroban-diff" width="100%"></p>

# soroban-diff: will this upgrade break my contract?

`soroban-diff old.wasm new.wasm` reads the interface that every Soroban contract embeds in its wasm and tells you what an upgrade changes, classified as **breaking**, **risky** or a **note**. It exits non-zero on breaking changes, so it works as a CI gate. Reviewers can then publish their verdict on-chain, keyed by the two wasm hashes, so a team can look up what others concluded about exactly that old → new pair before it calls `update_current_contract_wasm`.

Built for Stellar Hacks: Full Orbit (developer tooling).

**Why Stellar:** Soroban embeds each contract's interface in its wasm, so an upgrade can be checked from the two wasm files alone, and the verdict can be published to a contract on testnet.

## Who it is for

Soroban teams that upgrade live contracts, multisig signers who approve upgrades, and auditors reviewing a release.

## What it checks

| Area | Examples | Severity |
| --- | --- | --- |
| Functions | removed; parameter types or return type changed | breaking |
| Functions | same parameter names in a new order (positional callers may swap values) | risky |
| Functions | new entry point that looks privileged (`set_*`, `admin`, `mint`, `pause`, `upgrade`, `fee`… taking an address) | risky |
| Structs | field retyped, or a required field added (old stored values fail to decode) | breaking |
| Structs | field removed (old values still decode but the data is dropped on the next write) | risky |
| Structs | optional (`Option`) field added | note |
| Any type | same name changes kind (struct ↔ union ↔ enum) | breaking |
| Unions / storage keys | case removed or payload changed (keys become unreachable). Order is ignored, because cases are tagged by name | breaking |
| Enums / error enums | case removed or renumbered (including "code 1 now means X") | breaking |
| Events | removed, topics or data format changed | risky |
| Meta | Rust / SDK / protocol version changes, parameter renames, added items | note |

Example, on the included samples (`samples/sample_v1.wasm` → `sample_v2.wasm`):

```
VERDICT: BREAKING  (8 breaking, 1 risky, 4 notes)

BREAKING [function] removed `position`
BREAKING [function] signature of `withdraw` changed
           (from: address, amount: i128) -> result<void, Error>  =>  (from: address, to: address, amount: i128) -> i128
BREAKING [type] `Position.amount` changed i128 -> u128
BREAKING [type] `DataKey::Owner` removed
           storage keys written under this case become unreachable
BREAKING [type] error `Error::NotOwner` (=1) removed
           code 1 now means `Insufficient`
RISKY    [function] new privileged-looking entry point `set_fee`
...
```

## On-chain proof (testnet, run of 2026-12-21)

| Item | Value |
| --- | --- |
| report-registry contract | `CB53XUVVU76O5MMNQLSQEFBGPNHRP3UK65SLBTRL7GH4HZ4JVKZ5AQJT` |
| Deploy tx | `2b4765bcad56722ab66c621687d040905eda7684ef2eae8657c65806717d7ac9` |
| Publish tx (sample v1 → v2, verdict breaking: 8 breaking, 1 risky) | `db31686812429240d6f437230e4bebf8d78b4e0a9884c0f354ab75873292af21` |
| old wasm sha256 | `20dd2e15d32d08a03cc5fd5f4c6600c99b5c88b861b1bd3e9c6c1a9c87c5f9aa` |
| new wasm sha256 | `d99f778b5447aeebae669f347e3e7acd5d59e1b943355948973380794123dc3a` |

Read it back without trusting this README: `node soroban-diff.mjs lookup ../samples/sample_v1.wasm ../samples/sample_v2.wasm --registry CB53XUVVU76O5MMNQLSQEFBGPNHRP3UK65SLBTRL7GH4HZ4JVKZ5AQJT`

## How to run

**One command:** `make demo` (builds, installs dependencies and runs the demo; needs Rust and Node 22.12+; `make test` runs the unit tests only). The step-by-step version is below.

Requirements: Node 22.12+; Rust with `wasm32v1-none` only if you want to rebuild the contracts.

```sh
cd cli && npm install
npm test                                                     # 15 tests for the diff engine and CLI exit codes
node soroban-diff.mjs ../samples/sample_v1.wasm ../samples/sample_v2.wasm
node soroban-diff.mjs old.wasm new.wasm --json               # machine-readable
node soroban-diff.mjs old.wasm new.wasm --fail-on risky      # stricter CI gate

# publish / look up on testnet (SECRET is a funded testnet secret key)
SECRET=S... node soroban-diff.mjs old.wasm new.wasm --publish --registry C... --uri <where the full report lives>
node soroban-diff.mjs lookup old.wasm new.wasm --registry C...

# end-to-end testnet demo: deploys a registry, publishes the sample report, reads it back
node demo-testnet.mjs
```

Contract side (the registry has 6 unit tests):

```sh
rustup target add wasm32v1-none
export STELLAR_CLI_VERSION=30.0.1   # soroban-sdk 30 needs this outside the stellar CLI
cargo test
cargo build --release --target wasm32v1-none
```

CI example:

```yaml
- run: node cli/soroban-diff.mjs build/prev.wasm target/wasm32v1-none/release/mycontract.wasm
```

No secrets or environment variables are required except `SECRET` for `--publish`. If Node's fetch needs a proxy in your environment, set `NODE_USE_ENV_PROXY=1`.

## If testnet is reset

Testnet is occasionally reset, which would make the transaction hashes above unresolvable. `node demo-testnet.mjs` recreates everything end to end (new contract, new publish, read back).

## Honest limits

- **Only types the contract's spec lists can be compared.** Since SDK 28, `stellar contract build` strips spec entries that no function, event or error references. That usually removes storage-key enums and stored-only structs, so on contracts built that way their changes are invisible. The included samples keep those types because they were built with plain `cargo build`. When a build lists no user-defined types, the tool adds a "coverage" note saying so.
- It compares **interfaces**, not behavior. A same-signature change that alters logic is invisible to it.
- It cannot tell which types are actually stored. Retyping a struct field is reported as breaking because it *would* be if the type is stored or passed between versions.
- Renaming a type or an enum/error case without changing its wire shape is reported as a change (a false positive).
- The "privileged-looking function" check is a name heuristic that needs an address parameter; it will have false positives and misses (for example `upgrade(hash)` is only a note).
- Contracts built without the SDK's spec section cannot be analysed (the tool exits with code 65).
- The registry stores verdicts that **anyone** can publish. It is a notebook of opinions, not an audit. `worst_verdict` is simply the highest verdict among reviewers.
- The registry keeps one list per old → new pair, so a pair that attracts very many reviewers (on the order of 150) would eventually stop accepting reports. Registry entries have no TTL extension. `lookup` funds a throwaway friendbot account for each read.
- Exit codes: 0 compatible, 1 risky, 2 breaking (per `--fail-on`), 64 bad usage, 65 unreadable wasm, 66 missing file.
- Unaudited. Testnet only.
