#![no_std]
//! Sample "before" contract for the diff demo.
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env, Symbol};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotOwner = 1,
    Insufficient = 2,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Balance(Address),
    Paused,
}

#[contracttype]
#[derive(Clone)]
pub struct Position {
    pub owner: Address,
    pub amount: i128,
}

#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn init(env: Env, owner: Address) {
        env.storage().instance().set(&DataKey::Owner, &owner);
    }
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        let k = DataKey::Balance(from);
        let b: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        env.storage().persistent().set(&k, &(b + amount));
    }
    pub fn withdraw(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        let k = DataKey::Balance(from);
        let b: i128 = env.storage().persistent().get(&k).unwrap_or(0);
        if b < amount {
            return Err(Error::Insufficient);
        }
        env.storage().persistent().set(&k, &(b - amount));
        Ok(())
    }
    pub fn balance(env: Env, who: Address) -> i128 {
        env.storage().persistent().get(&DataKey::Balance(who)).unwrap_or(0)
    }
    pub fn position(env: Env, who: Address) -> Position {
        let amount = Self::balance(env.clone(), who.clone());
        Position { owner: who, amount }
    }
    pub fn label(_env: Env) -> Symbol {
        Symbol::new(&_env, "vault")
    }
}
