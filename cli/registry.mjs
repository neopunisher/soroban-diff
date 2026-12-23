// Publish and look up reports on the on-chain report-registry (testnet).
import {
  Keypair, rpc, TransactionBuilder, Networks, Operation, Address, BASE_FEE, xdr,
  nativeToScVal, scValToNative,
} from '@stellar/stellar-sdk';

const PASSPHRASE = Networks.TESTNET;
const server = () => new rpc.Server(process.env.RPC_URL ?? 'https://soroban-testnet.stellar.org');
const bytes32 = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
const u32 = (n) => nativeToScVal(n, { type: 'u32' });
const VERDICT = { compatible: 0, risky: 1, breaking: 2 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sendTx(kp, op) {
  const s = server();
  let tx = new TransactionBuilder(await s.getAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op).setTimeout(120).build();
  tx = await s.prepareTransaction(tx);
  tx.sign(kp);
  const res = await s.sendTransaction(tx);
  if (res.status === 'ERROR') throw new Error('send failed: ' + JSON.stringify(res.errorResult));
  for (let i = 0; i < 60; i++) {
    const r = await s.getTransaction(res.hash);
    if (r.status === 'SUCCESS') return { hash: res.hash, result: r };
    if (r.status === 'FAILED') throw new Error('tx failed on-chain: ' + res.hash);
    await sleep(1000);
  }
  throw new Error('timeout ' + res.hash);
}

export async function publishReport({ registry, secret, report, reportHash, oldHash, newHash, uri }) {
  if (!registry || !secret) throw new Error('--publish needs --registry C... and SECRET=S... in the environment');
  const kp = Keypair.fromSecret(secret);
  const { hash } = await sendTx(kp, Operation.invokeContractFunction({
    contract: registry, function: 'publish',
    args: [
      new Address(kp.publicKey()).toScVal(), bytes32(oldHash), bytes32(newHash),
      u32(VERDICT[report.verdict]), u32(report.counts.breaking), u32(report.counts.risky),
      bytes32(reportHash), nativeToScVal(uri, { type: 'string' }),
    ],
  }));
  return hash;
}

export async function lookupReports(registry, oldHash, newHash) {
  if (!registry) throw new Error('--registry C... required');
  const s = server();
  const kp = Keypair.random(); // read-only simulation needs a source account that exists
  await s.requestAirdrop(kp.publicKey());
  for (let i = 0; i < 20; i++) { try { await s.getAccount(kp.publicKey()); break; } catch { await sleep(1000); } }
  const tx = new TransactionBuilder(await s.getAccount(kp.publicKey()), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: registry, function: 'reports', args: [bytes32(oldHash), bytes32(newHash)] }))
    .setTimeout(60).build();
  const sim = await s.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval).map((r) => ({ ...r, report_hash: Buffer.from(r.report_hash).toString('hex') }));
}
