#![no_std]
//! Sample "after" contract: a realistic bad upgrade of sample-v1.
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    Insufficient = 1, // was 2; NotOwner removed
    Paused = 3,
}

// `Owner` was renamed to `Admin`: data stored under the old key is orphaned.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Paused,
    Balance(Address),
    Fee(u32),
}

// A field was added and the type of `amount` changed: old stored values no longer decode.
#[contracttype]
#[derive(Clone)]
pub struct Position {
    pub owner: Address,
    pub fee: u32,
    pub amount: u128,
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn init(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
    }
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        let k = DataKey::Balance(from);
        let b: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        env.storage().persistent().set(&k, &(b + amount));
    }
    // signature changed: new `to` parameter, new return type
    pub fn withdraw(env: Env, from: Address, to: Address, amount: i128) -> i128 {
        from.require_auth();
        let _ = to;
        let k = DataKey::Balance(from);
        let b: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        env.storage().persistent().set(&k, &(b - amount));
        b - amount
    }
    pub fn balance(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&DataKey::Balance(who)).unwrap_or(0)
    }
    // `position` and `label` were removed. New admin function that changes fees:
    pub fn set_fee(env: Env, admin: Address, bps: u32) {
        admin.require_auth();
        env.storage().instance().set(&DataKey::Fee(0), &bps);
    }
}
