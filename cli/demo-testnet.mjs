// Deploy the report-registry to testnet, publish the sample v1 -> v2 report, read it back.
import fs from 'node:fs';
import { Keypair, Operation, Address, hash } from '@stellar/stellar-sdk';
import { compare, sha256 } from './diff.mjs';
import { sendTx, publishReport, lookupReports } from './registry.mjs';
import { rpc } from '@stellar/stellar-sdk';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const s = new rpc.Server(process.env.RPC_URL ?? 'https://soroban-testnet.stellar.org');
const kp = Keypair.random();
for (let t = 0; t < 5; t++) { try { await s.requestAirdrop(kp.publicKey()); break; } catch (e) { if (t === 4) throw e; await sleep(3000); } }
for (let i = 0; i < 20; i++) { try { await s.getAccount(kp.publicKey()); break; } catch { await sleep(1000); } }

const regWasm = fs.readFileSync(new URL('../samples/report_registry.wasm', import.meta.url));
await sendTx(kp, Operation.uploadContractWasm({ wasm: regWasm }));
const dep = await sendTx(kp, Operation.createCustomContract({
  address: new Address(kp.publicKey()), wasmHash: hash(regWasm),
  salt: Buffer.from(hash(Buffer.from(String(Date.now())))), constructorArgs: [],
}));
const registry = Address.fromScVal(dep.result.returnValue).toString();
console.log('registry contract', registry, '\ndeploy tx        ', dep.hash);

const a = fs.readFileSync(new URL('../samples/sample_v1.wasm', import.meta.url));
const b = fs.readFileSync(new URL('../samples/sample_v2.wasm', import.meta.url));
const report = compare(a, b);
console.log(`diff verdict      ${report.verdict} (${report.counts.breaking} breaking, ${report.counts.risky} risky)`);
const tx = await publishReport({
  registry, secret: kp.secret(), report, reportHash: sha256(Buffer.from(JSON.stringify(report))),
  oldHash: sha256(a), newHash: sha256(b), uri: 'samples/sample_v1.wasm -> samples/sample_v2.wasm',
});
console.log('publish tx       ', tx);

const back = await lookupReports(registry, sha256(a), sha256(b));
console.log('read back         verdict', back[0].verdict, 'breaking', back[0].breaking, 'risky', back[0].risky, 'reviewer', back[0].reviewer);
console.log('old wasm sha256  ', sha256(a).toString('hex'), '\nnew wasm sha256  ', sha256(b).toString('hex'));
