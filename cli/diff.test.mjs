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
