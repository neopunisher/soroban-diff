#![no_std]
//! report-registry: an on-chain notebook for upgrade reports.
//!
//! Anyone who runs `soroban-diff` on two builds can publish the verdict here,
//! keyed by the two wasm hashes. Before upgrading a contract, a team (or a
//! multisig signer) can look up what independent reviewers concluded about
//! exactly that old -> new pair.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    String, Vec,
};

/// 0 = compatible, 1 = risky, 2 = breaking
pub const MAX_VERDICT: u32 = 2;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    BadVerdict = 1,
    SameHash = 2,
    UriTooLong = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Report {
    pub reviewer: Address,
    pub verdict: u32,
    pub breaking: u32,
    pub risky: u32,
    /// sha256 of the full JSON report the reviewer produced.
    pub report_hash: BytesN<32>,
    /// Where the full report lives (URL, IPFS id, repo path).
    pub uri: String,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Reports(BytesN<32>, BytesN<32>),
}

#[contractevent]
pub struct Published {
    #[topic]
    pub old_hash: BytesN<32>,
    #[topic]
    pub new_hash: BytesN<32>,
    pub reviewer: Address,
    pub verdict: u32,
}

#[contract]
pub struct ReportRegistry;

#[contractimpl]
impl ReportRegistry {
    /// Publish (or replace your own previous) report for an old -> new pair.
    pub fn publish(
        env: Env,
        reviewer: Address,
        old_hash: BytesN<32>,
        new_hash: BytesN<32>,
        verdict: u32,
        breaking: u32,
        risky: u32,
        report_hash: BytesN<32>,
        uri: String,
    ) -> Result<(), Error> {
        reviewer.require_auth();
        if verdict > MAX_VERDICT {
            return Err(Error::BadVerdict);
        }
        if old_hash == new_hash {
            return Err(Error::SameHash);
        }
        if uri.len() > 200 {
            return Err(Error::UriTooLong);
        }
        let key = Key::Reports(old_hash.clone(), new_hash.clone());
        let mut list: Vec<Report> = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| Vec::new(&env));
        let report = Report {
            reviewer: reviewer.clone(),
            verdict,
            breaking,
            risky,
            report_hash,
            uri,
            ledger: env.ledger().sequence(),
        };
        // one report per reviewer per pair: replace theirs if present
        let mut replaced = false;
        for i in 0..list.len() {
            if list.get(i).unwrap().reviewer == reviewer {
                list.set(i, report.clone());
                replaced = true;
                break;
            }
        }
        if !replaced {
            list.push_back(report);
        }
        env.storage().persistent().set(&key, &list);
        Published { old_hash, new_hash, reviewer, verdict }.publish(&env);
        Ok(())
    }

    /// All reviewers' reports for an old -> new pair.
    pub fn reports(env: Env, old_hash: BytesN<32>, new_hash: BytesN<32>) -> Vec<Report> {
        env.storage()
            .persistent()
            .get(&Key::Reports(old_hash, new_hash))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// The worst verdict anyone published for the pair, or None if unreviewed.
    pub fn worst_verdict(env: Env, old_hash: BytesN<32>, new_hash: BytesN<32>) -> Option<u32> {
        let list = Self::reports(env, old_hash, new_hash);
        let mut worst: Option<u32> = None;
        for r in list.iter() {
            worst = Some(match worst {
                Some(w) if w >= r.verdict => w,
                _ => r.verdict,
            });
        }
        worst
    }
}

#[cfg(test)]
mod test;
