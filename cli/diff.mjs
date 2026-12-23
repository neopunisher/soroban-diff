// Core of soroban-diff: read a Soroban wasm's interface and compare two builds.
import { createHash } from 'node:crypto';
import { contract } from '@stellar/stellar-sdk';

export const sha256 = (buf) => createHash('sha256').update(buf).digest();

/** Severity order: breaking > risky > note. */
export const SEV = { breaking: 2, risky: 1, note: 0 };

// ---------- wasm sections ----------
function leb(buf, pos) {
  let result = 0, shift = 0, b;
  do { b = buf[pos++]; result |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
  return [result >>> 0, pos];
}

export function customSections(wasm) {
  if (wasm.length < 8 || wasm.readUInt32BE(0) !== 0x0061736d) throw new Error('not a wasm file');
  const out = {};
  let pos = 8;
  while (pos < wasm.length) {
    const id = wasm[pos++];
    let size; [size, pos] = leb(wasm, pos);
    const end = pos + size;
    if (id === 0) {
      let nlen, p = pos; [nlen, p] = leb(wasm, p);
      const name = wasm.subarray(p, p + nlen).toString('utf8');
      (out[name] ??= []).push(wasm.subarray(p + nlen, end));
    }
    pos = end;
  }
  return out;
}

// XDR: ScMetaEntry = u32 kind(0) + string key + string val (4-byte padded)
function xdrStrings(buf) {
  const res = []; let p = 0;
  const str = () => { const n = buf.readUInt32BE(p); p += 4; const s = buf.subarray(p, p + n).toString('utf8'); p += (n + 3) & ~3; return s; };
  while (p + 4 <= buf.length) { p += 4; const k = str(); const v = str(); res.push([k, v]); }
  return res;
}

export function readMeta(wasm) {
  const secs = customSections(wasm);
  const meta = {};
  for (const b of secs.contractmetav0 ?? []) for (const [k, v] of xdrStrings(b)) meta[k] = v;
  const env = (secs.contractenvmetav0 ?? [])[0];
  if (env && env.length >= 12) meta['env.protocol'] = String(env.readUInt32BE(4));
  return meta;
}

// ---------- spec ----------
const short = (n) => String(n).split('::').pop();

export function typeStr(t) {
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map(typeStr).join(', ');
  const [k, inner] = Object.entries(t)[0];
  if (k === 'udt') return short(inner.name);
  if (k === 'bytes_n') return `bytes${inner.n}`;
  const parts = Object.values(inner).map(typeStr);
  return `${k}<${parts.join(', ')}>`;
}

// The SDK's XDR objects serialize to plain snake_case JSON; work on that.
const plain = (e) => JSON.parse(JSON.stringify(e, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
const rawEntryBody = (e) => Object.values(plain(e))[0];

export function readSpec(wasm) {
  const spec = contract.Spec.fromWasm(wasm);
  const s = { functions: {}, structs: {}, unions: {}, enums: {}, errors: {}, events: {} };
  for (const e of spec.entries) {
    const b = rawEntryBody(e);
    if (String(b.name).startsWith('::soroban_sdk::')) continue; // SDK-injected helper types
    const kind = e.type;
    if (/FunctionV0$/.test(kind)) {
      s.functions[b.name] = {
        inputs: b.inputs.map((i) => ({ name: i.name, type: typeStr(i.type) })),
        outputs: b.outputs.map(typeStr),
      };
    } else if (/UdtStructV0$/.test(kind)) {
      s.structs[short(b.name)] = Object.fromEntries(b.fields.map((f) => [f.name, typeStr(f.type)]));
    } else if (/UdtUnionV0$/.test(kind)) {
      s.unions[short(b.name)] = Object.fromEntries(b.cases.map((c) => {
        const v = Object.values(c)[0];
        return [v.name, (v.type ?? []).map(typeStr).join(', ')];
      }));
    } else if (/UdtEnumV0$/.test(kind)) {
      s.enums[short(b.name)] = Object.fromEntries(b.cases.map((c) => [c.name, Number(c.value)]));
    } else if (/UdtErrorEnumV0$/.test(kind)) {
      s.errors[short(b.name)] = Object.fromEntries(b.cases.map((c) => [c.name, Number(c.value)]));
    } else if (/EventV0$/.test(kind)) {
      s.events[b.name] = {
        topics: (b.prefix_topics ?? []).join('/'),
        data_format: String(b.data_format ?? ''),
        params: b.params.map((p) => `${p.name}:${typeStr(p.type)}${String(p.location).includes('topic') ? '(topic)' : ''}`),
      };
    }
  }
  return s;
}

// ---------- diff ----------
const PRIVILEGED = /(upgrade|admin|owner|operator|mint|burn|pause|freeze|set_|update|migrate|sweep|rescue|clawback|fee)/i;
const sig = (f) => `(${f.inputs.map((i) => `${i.name}: ${i.type}`).join(', ')})${f.outputs.length ? ' -> ' + f.outputs.join(', ') : ''}`;
const isKeyType = (n) => /key$/i.test(n);

export function diffSpecs(a, b) {
  const f = [];
  const add = (severity, area, message, detail) => f.push({ severity, area, message, ...(detail ? { detail } : {}) });

  // a type name that changed kind (struct <-> union <-> enum) no longer decodes old values
  const kindOf = (spec, n) => ['structs', 'unions', 'enums', 'errors'].find((k) => n in spec[k]);
  for (const k of ['structs', 'unions', 'enums', 'errors']) {
    for (const n of Object.keys(a[k])) {
      const nk = kindOf(b, n);
      if (nk && nk !== k) add('breaking', 'type', `\`${n}\` changed kind (${k.slice(0, -1)} -> ${nk.slice(0, -1)})`, 'values of this type will fail to decode');
    }
  }

  // functions
  for (const n of Object.keys(a.functions)) {
    if (!(n in b.functions)) { add('breaking', 'function', `removed \`${n}\``, `callers of ${n}${sig(a.functions[n])} will fail`); continue; }
    const x = a.functions[n], y = b.functions[n];
    if (n === '__constructor') {
      if (JSON.stringify(x) !== JSON.stringify(y)) add('note', 'function', 'constructor changed', 'the constructor only runs at deploy time, not on upgrade');
      continue;
    }
    const typesX = x.inputs.map((i) => i.type).join(','), typesY = y.inputs.map((i) => i.type).join(',');
    if (typesX !== typesY || x.outputs.join(',') !== y.outputs.join(',')) {
      add('breaking', 'function', `signature of \`${n}\` changed`, `${sig(x)}  =>  ${sig(y)}`);
    } else if (x.inputs.map((i) => i.name).join(',') !== y.inputs.map((i) => i.name).join(',')) {
      const nx = x.inputs.map((i) => i.name), ny = y.inputs.map((i) => i.name);
      const reordered = nx.length === ny.length && [...nx].sort().join(',') === [...ny].sort().join(',');
      if (reordered) {
        // same names, new order: the types still line up, so old callers compile and run but pass values to the wrong parameters
        add('risky', 'function', `parameters of \`${n}\` were reordered`, `${sig(x)}  =>  ${sig(y)}; callers passing positional arguments may now swap values`);
        continue;
      }
      add('note', 'function', `parameter names of \`${n}\` changed`, `${sig(x)}  =>  ${sig(y)}`);
    }
  }
  for (const n of Object.keys(b.functions)) {
    if (n in a.functions) continue;
    const takesAddr = b.functions[n].inputs.some((i) => i.type === 'address');
    if (PRIVILEGED.test(n) && takesAddr) add('risky', 'function', `new privileged-looking entry point \`${n}\``, sig(b.functions[n]));
    else add('note', 'function', `added \`${n}\``, sig(b.functions[n]));
  }

  // structs are stored as maps keyed by field name: retyping a field or adding a required one breaks old values
  for (const n of Object.keys(a.structs)) {
    if (!(n in b.structs)) { if (kindOf(b, n)) continue; add('risky', 'type', `struct \`${n}\` removed`, 'old stored values of this type can no longer be read'); continue; }
    const x = a.structs[n], y = b.structs[n];
    for (const k of Object.keys(x)) {
      if (!(k in y)) add('risky', 'type', `\`${n}.${k}\` removed`, 'old stored values still decode (the extra field is ignored), but the data is dropped the next time the value is written');
      else if (x[k] !== y[k]) add('breaking', 'type', `\`${n}.${k}\` changed ${x[k]} -> ${y[k]}`, 'values stored with the old shape will fail to decode');
    }
    for (const k of Object.keys(y)) {
      if (k in x) continue;
      if (/^option</.test(y[k])) add('note', 'type', `\`${n}.${k}\` added (${y[k]})`, 'optional fields decode from old values as none');
      else add('breaking', 'type', `\`${n}.${k}\` added (${y[k]})`, 'old stored values lack this required field and will fail to decode');
    }
  }
  for (const n of Object.keys(b.structs)) if (!(n in a.structs)) add('note', 'type', `struct \`${n}\` added`);

  // unions (tagged by case name, so order does not matter)
  for (const n of Object.keys(a.unions)) {
    if (!(n in b.unions)) { if (kindOf(b, n)) continue; add('risky', 'type', `union \`${n}\` removed`); continue; }
    const x = a.unions[n], y = b.unions[n];
    for (const k of Object.keys(x)) {
      if (!(k in y)) add('breaking', 'type', `\`${n}::${k}\` removed`, isKeyType(n) ? 'storage keys written under this case become unreachable' : 'values using this case will fail to decode');
      else if (x[k] !== y[k]) add('breaking', 'type', `\`${n}::${k}\` payload changed (${x[k] || 'none'}) -> (${y[k] || 'none'})`);
    }
    for (const k of Object.keys(y)) if (!(k in x)) add('note', 'type', `\`${n}::${k}\` added`);
  }
  for (const n of Object.keys(b.unions)) if (!(n in a.unions)) add('note', 'type', `union \`${n}\` added`);

  // integer enums and error enums are identified by number
  for (const [label, A, B] of [['enum', a.enums, b.enums], ['error', a.errors, b.errors]]) {
    for (const n of Object.keys(A)) {
      if (!(n in B)) { if (kindOf(b, n)) continue; add('risky', 'type', `${label} \`${n}\` removed`); continue; }
      for (const [k, v] of Object.entries(A[n])) {
        if (!(k in B[n])) {
          const hit = Object.entries(B[n]).find(([, v2]) => v2 === v);
          add('breaking', 'type', `${label} \`${n}::${k}\` (=${v}) removed`, hit ? `code ${v} now means \`${hit[0]}\`` : undefined);
        } else if (B[n][k] !== v) add('breaking', 'type', `${label} \`${n}::${k}\` renumbered ${v} -> ${B[n][k]}`, label === 'error' ? 'clients matching on error codes will misread failures' : undefined);
      }
      for (const k of Object.keys(B[n])) if (!(k in A[n])) add('note', 'type', `${label} \`${n}::${k}\` added (=${B[n][k]})`);
    }
  }

  // events
  for (const n of Object.keys(a.events)) {
    if (!(n in b.events)) add('risky', 'event', `event \`${n}\` removed`, 'indexers listening for it will go quiet');
    else if (JSON.stringify(a.events[n]) !== JSON.stringify(b.events[n])) add('risky', 'event', `event \`${n}\` shape changed`, `${JSON.stringify(a.events[n])} => ${JSON.stringify(b.events[n])}`);
  }
  for (const n of Object.keys(b.events)) if (!(n in a.events)) add('note', 'event', `event \`${n}\` added`);

  return f;
}

export function diffMeta(a, b) {
  const f = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (a[k] !== b[k]) f.push({ severity: 'note', area: 'meta', message: `${k}: ${a[k] ?? '(none)'} -> ${b[k] ?? '(none)'}` });
  }
  return f;
}

export function verdictOf(findings) {
  const worst = Math.max(-1, ...findings.map((x) => SEV[x.severity]));
  return worst === 2 ? 'breaking' : worst === 1 ? 'risky' : 'compatible';
}
export const VERDICT_CODE = { compatible: 0, risky: 1, breaking: 2 };

export function compare(oldWasm, newWasm) {
  customSections(oldWasm); customSections(newWasm); // validates the wasm header
  const specA = readSpec(oldWasm), specB = readSpec(newWasm);
  const nTypes = (sp) => ['structs', 'unions', 'enums', 'errors'].reduce((t, k) => t + Object.keys(sp[k]).length, 0);
  const coverage = [];
  if (nTypes(specA) === 0 || nTypes(specB) === 0) {
    coverage.push({ severity: 'note', area: 'coverage', message: 'one of the builds lists no user-defined types', detail: 'SDK 28+ strips types that no function, event or error references (this includes storage-key enums and stored structs), so changes to them cannot be seen from the wasm alone' });
  }
  const findings = [
    ...coverage,
    ...diffSpecs(specA, specB),
    ...diffMeta(readMeta(oldWasm), readMeta(newWasm)),
  ];
  findings.sort((x, y) => SEV[y.severity] - SEV[x.severity]);
  const count = (s) => findings.filter((x) => x.severity === s).length;
  return {
    old: { sha256: sha256(oldWasm).toString('hex'), bytes: oldWasm.length },
    new: { sha256: sha256(newWasm).toString('hex'), bytes: newWasm.length },
    verdict: verdictOf(findings),
    counts: { breaking: count('breaking'), risky: count('risky'), note: count('note') },
    findings,
  };
}

export function render(r) {
  const L = [];
  L.push(`old ${r.old.sha256.slice(0, 16)}…  ${r.old.bytes} bytes`);
  L.push(`new ${r.new.sha256.slice(0, 16)}…  ${r.new.bytes} bytes`);
  L.push(`VERDICT: ${r.verdict.toUpperCase()}  (${r.counts.breaking} breaking, ${r.counts.risky} risky, ${r.counts.note} notes)\n`);
  for (const f of r.findings) {
    L.push(`${f.severity.toUpperCase().padEnd(8)} [${f.area}] ${f.message}`);
    if (f.detail) L.push(`           ${f.detail}`);
  }
  return L.join('\n');
}
