import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compare, readSpec, readMeta, diffSpecs, verdictOf, typeStr } from './diff.mjs';

const w = (n) => fs.readFileSync(new URL(`../samples/${n}.wasm`, import.meta.url));

test('identical builds are compatible with no findings', () => {
  const r = compare(w('sample_v1'), w('sample_v1'));
  assert.equal(r.verdict, 'compatible');
  assert.equal(r.findings.length, 0);
});

test('sample v1 -> v2 is breaking and finds the planted problems', () => {
  const r = compare(w('sample_v1'), w('sample_v2'));
  assert.equal(r.verdict, 'breaking');
  const msgs = r.findings.map((f) => f.message).join('\n');
  for (const m of ['removed `position`', 'removed `label`', 'signature of `withdraw` changed', '`Position.amount` changed i128 -> u128',
    '`Position.fee` added', '`DataKey::Owner` removed', '`Error::NotOwner` (=1) removed', 'renumbered 2 -> 1', 'new privileged-looking entry point `set_fee`']) {
    assert.ok(msgs.includes(m), `missing finding: ${m}`);
  }
});

test('downgrade direction: v2 -> v1 flags what the reverse change breaks', () => {
  const r = compare(w('sample_v2'), w('sample_v1'));
  assert.equal(r.verdict, 'breaking');
  assert.ok(r.findings.some((f) => f.message.includes('`DataKey::Admin` removed')));
});

test('adding a function and a union case is only a note', () => {
  const a = { functions: {}, structs: {}, unions: { K: { A: '' } }, enums: {}, errors: {}, events: {} };
  const b = { functions: { ping: { inputs: [], outputs: [] } }, structs: {}, unions: { K: { A: '', B: 'u32' } }, enums: {}, errors: {}, events: {} };
  const f = diffSpecs(a, b);
  assert.deepEqual(f.map((x) => x.severity), ['note', 'note']);
  assert.equal(verdictOf(f), 'compatible');
});

test('union case order does not matter, parameter rename is a note', () => {
  const a = { functions: { f: { inputs: [{ name: 'x', type: 'u32' }], outputs: [] } }, structs: {}, unions: { K: { A: '', B: '' } }, enums: {}, errors: {}, events: {} };
  const b = { functions: { f: { inputs: [{ name: 'y', type: 'u32' }], outputs: [] } }, structs: {}, unions: { K: { B: '', A: '' } }, enums: {}, errors: {}, events: {} };
  const f = diffSpecs(a, b);
  assert.equal(f.length, 1);
  assert.equal(f[0].severity, 'note');
});

test('event removal is risky, not breaking', () => {
  const a = { functions: {}, structs: {}, unions: {}, enums: {}, errors: {}, events: { Transfer: { topics: 't', params: [] } } };
  const b = { functions: {}, structs: {}, unions: {}, enums: {}, errors: {}, events: {} };
  assert.equal(verdictOf(diffSpecs(a, b)), 'risky');
});

test('readSpec hides SDK-injected helper types and readMeta finds the sdk version', () => {
  const s = readSpec(w('sample_v1'));
  assert.deepEqual(Object.keys(s.functions).sort(), ['balance', 'deposit', 'init', 'label', 'position', 'withdraw']);
  assert.ok(!Object.keys(s.unions).some((n) => n.includes('Context')));
  assert.match(readMeta(w('sample_v1')).rssdkver ?? '', /30/);
});

test('typeStr renders nested types', () => {
  assert.equal(typeStr({ vec: { element_type: 'address' } }), 'vec<address>');
  assert.equal(typeStr({ udt: { name: '::a::B' } }), 'B');
  assert.equal(typeStr({ bytes_n: { n: 32 } }), 'bytes32');
});

test('rejects non-wasm input', () => {
  assert.throws(() => compare(Buffer.from('nope nope nope'), w('sample_v1')), /not a wasm/);
});

const empty = () => ({ functions: {}, structs: {}, unions: {}, enums: {}, errors: {}, events: {} });

test('struct: added Option field is a note, added required field breaks, removed field is risky', () => {
  const a = { ...empty(), structs: { P: { owner: 'address', amount: 'i128' } } };
  const opt = { ...empty(), structs: { P: { owner: 'address', amount: 'i128', note: 'option<u32>' } } };
  const req = { ...empty(), structs: { P: { owner: 'address', amount: 'i128', fee: 'u32' } } };
  const gone = { ...empty(), structs: { P: { amount: 'i128' } } };
  assert.equal(verdictOf(diffSpecs(a, opt)), 'compatible');
  assert.equal(verdictOf(diffSpecs(a, req)), 'breaking');
  assert.equal(verdictOf(diffSpecs(a, gone)), 'risky');
});

test('a type that changes kind under the same name is breaking', () => {
  const a = { ...empty(), structs: { T: { x: 'u32' } } };
  const b = { ...empty(), unions: { T: { A: '' } } };
  const f = diffSpecs(a, b);
  assert.equal(verdictOf(f), 'breaking');
  assert.ok(f.some((x) => x.message.includes('changed kind')));
});

test('event data format change is risky', () => {
  const ev = (fmt) => ({ ...empty(), events: { E: { topics: 't', data_format: fmt, params: [] } } });
  assert.equal(verdictOf(diffSpecs(ev('map'), ev('vec'))), 'risky');
});

test('constructor changes are only a note', () => {
  const fn = (t) => ({ ...empty(), functions: { __constructor: { inputs: [{ name: 'a', type: t }], outputs: [] } } });
  assert.equal(verdictOf(diffSpecs(fn('u32'), fn('u64'))), 'compatible');
});

test('CLI rejects an invalid --fail-on value and a missing file', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = new URL('./soroban-diff.mjs', import.meta.url).pathname;
  const a = new URL('../samples/sample_v1.wasm', import.meta.url).pathname;
  const b = new URL('../samples/sample_v2.wasm', import.meta.url).pathname;
  assert.equal(spawnSync('node', [cli, a, b, '--fail-on', 'warning']).status, 64);
  assert.equal(spawnSync('node', [cli, a, '/nonexistent.wasm']).status, 66);
  assert.equal(spawnSync('node', [cli, a, b]).status, 2);
  assert.equal(spawnSync('node', [cli, a, a]).status, 0);
});

test('reordering same-named parameters is risky, a pure rename stays a note', () => {
  const fn = (names) => ({ functions: { transfer: { inputs: names.map((n) => ({ name: n, type: 'address' })), outputs: [] } }, structs: {}, unions: {}, enums: {}, errors: {}, events: {} });
  const swapped = diffSpecs(fn(['from', 'to']), fn(['to', 'from']));
  assert.deepEqual(swapped.map((x) => x.severity), ['risky']);
  assert.equal(verdictOf(swapped), 'risky');
  const renamed = diffSpecs(fn(['from', 'to']), fn(['src', 'dst']));
  assert.deepEqual(renamed.map((x) => x.severity), ['note']);
});
