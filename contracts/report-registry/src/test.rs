#![cfg(test)]
use super::*;
use soroban_sdk::{testutils::Address as _, Address, BytesN, Env, String};

fn h(env: &Env, n: u8) -> BytesN<32> {
    BytesN::from_array(env, &[n; 32])
}

fn setup() -> (Env, ReportRegistryClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(ReportRegistry, ());
    (env.clone(), ReportRegistryClient::new(&env, &id))
}

#[test]
fn publish_and_read_back() {
    let (env, c) = setup();
    let who = Address::generate(&env);
    c.publish(&who, &h(&env, 1), &h(&env, 2), &2, &3, &1, &h(&env, 9), &String::from_str(&env, "ipfs://x"));
    let rs = c.reports(&h(&env, 1), &h(&env, 2));
    assert_eq!(rs.len(), 1);
    let r = rs.get(0).unwrap();
    assert_eq!((r.verdict, r.breaking, r.risky), (2, 3, 1));
    assert_eq!(c.worst_verdict(&h(&env, 1), &h(&env, 2)), Some(2));
}

#[test]
fn unreviewed_pair_is_none() {
    let (env, c) = setup();
    assert_eq!(c.worst_verdict(&h(&env, 1), &h(&env, 2)), None);
    assert_eq!(c.reports(&h(&env, 1), &h(&env, 2)).len(), 0);
}

#[test]
fn same_reviewer_replaces_own_report() {
    let (env, c) = setup();
    let who = Address::generate(&env);
    let u = String::from_str(&env, "a");
    c.publish(&who, &h(&env, 1), &h(&env, 2), &2, &1, &0, &h(&env, 9), &u);
    c.publish(&who, &h(&env, 1), &h(&env, 2), &0, &0, &0, &h(&env, 8), &u);
    assert_eq!(c.reports(&h(&env, 1), &h(&env, 2)).len(), 1);
    assert_eq!(c.worst_verdict(&h(&env, 1), &h(&env, 2)), Some(0));
}

#[test]
fn worst_verdict_across_reviewers() {
    let (env, c) = setup();
    let (a, b) = (Address::generate(&env), Address::generate(&env));
    let u = String::from_str(&env, "a");
    c.publish(&a, &h(&env, 1), &h(&env, 2), &0, &0, &0, &h(&env, 9), &u);
    c.publish(&b, &h(&env, 1), &h(&env, 2), &1, &0, &2, &h(&env, 9), &u);
    assert_eq!(c.reports(&h(&env, 1), &h(&env, 2)).len(), 2);
    assert_eq!(c.worst_verdict(&h(&env, 1), &h(&env, 2)), Some(1));
}

#[test]
fn rejects_bad_input() {
    let (env, c) = setup();
    let who = Address::generate(&env);
    let u = String::from_str(&env, "a");
    assert_eq!(c.try_publish(&who, &h(&env, 1), &h(&env, 2), &3, &0, &0, &h(&env, 9), &u), Err(Ok(Error::BadVerdict)));
    assert_eq!(c.try_publish(&who, &h(&env, 1), &h(&env, 1), &0, &0, &0, &h(&env, 9), &u), Err(Ok(Error::SameHash)));
}

#[test]
#[should_panic]
fn reviewer_must_authorize() {
    let env = Env::default();
    let id = env.register(ReportRegistry, ());
    let c = ReportRegistryClient::new(&env, &id);
    let who = Address::generate(&env);
    c.publish(&who, &h(&env, 1), &h(&env, 2), &0, &0, &0, &h(&env, 9), &String::from_str(&env, "a"));
}
