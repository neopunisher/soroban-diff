#!/usr/bin/env node
// soroban-diff old.wasm new.wasm [--json] [--fail-on breaking|risky]
//   [--publish --registry C... --uri <where the full report lives>]   (needs SECRET=S...)
// soroban-diff lookup old.wasm new.wasm --registry C...
import fs from 'node:fs';
import { compare, render, sha256, VERDICT_CODE } from './diff.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && !['--registry', '--uri', '--fail-on'].includes(args[i - 1]));

const lookup = pos[0] === 'lookup';
const [oldPath, newPath] = lookup ? pos.slice(1) : pos;
if (!oldPath || !newPath) {
  console.error('usage: soroban-diff <old.wasm> <new.wasm> [--json] [--fail-on breaking|risky] [--publish --registry C... --uri URL]\n       soroban-diff lookup <old.wasm> <new.wasm> --registry C...');
  process.exit(64);
}
const failEarly = opt('--fail-on');
if (failEarly !== undefined && !['breaking', 'risky'].includes(failEarly)) { console.error(`--fail-on must be 'breaking' or 'risky', got '${failEarly}'`); process.exit(64); }
let oldWasm, newWasm;
try { oldWasm = fs.readFileSync(oldPath); newWasm = fs.readFileSync(newPath); } catch (e) { console.error(`cannot read input: ${e.message}`); process.exit(66); }

if (lookup) {
  const { lookupReports } = await import('./registry.mjs');
  const rs = await lookupReports(opt('--registry'), sha256(oldWasm), sha256(newWasm));
  console.log(rs.length ? JSON.stringify(rs, (k, v) => (typeof v === 'bigint' ? String(v) : v), 2) : 'no reports published for this old -> new pair');
  process.exit(0);
}

let report;
try { report = compare(oldWasm, newWasm); } catch (e) { console.error(`cannot analyse these files: ${e.message}`); process.exit(65); }
console.log(flag('--json') ? JSON.stringify(report, null, 2) : render(report));

if (flag('--publish')) {
  const { publishReport } = await import('./registry.mjs');
  const json = JSON.stringify(report);
  const tx = await publishReport({
    registry: opt('--registry'), secret: process.env.SECRET, report, reportHash: sha256(Buffer.from(json)),
    oldHash: sha256(oldWasm), newHash: sha256(newWasm), uri: opt('--uri') ?? '',
  });
  console.log(`\npublished to registry, tx ${tx}`);
}

const failOn = opt('--fail-on') ?? 'breaking';
if (!(failOn in VERDICT_CODE) || failOn === 'compatible') { console.error(`--fail-on must be 'breaking' or 'risky', got '${failOn}'`); process.exit(64); }
process.exit(VERDICT_CODE[report.verdict] >= VERDICT_CODE[failOn] ? VERDICT_CODE[report.verdict] : 0);
