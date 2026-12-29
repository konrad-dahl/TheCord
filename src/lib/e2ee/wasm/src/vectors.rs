//! Runs the RFC 9420 passive-client test vectors (mlswg/mls-implementations, test-vectors/) against this
//! build. Compiled only with the `vectors` feature: the build that ships to people does not carry it.
//!
//! A passive client gets a key package injected, joins from the welcome, then takes in every proposal and
//! commit; after each step its epoch authenticator has to equal the vector's.
//!
//! This build also holds what the tests need of a hostile member and the shipped build must not be able to do.

use openmls::prelude::{tls_codec::*, *};
use openmls::schedule::PreSharedKeyId;
use openmls::treesync::test_utils::write_keys_from_key_store;
use openmls_traits::types::HpkeKeyPair;
use openmls_traits::storage::StorageProvider;
use openmls_basic_credential::SignatureKeyPair;
use openmls_traits::OpenMlsProvider;
use serde::Deserialize;
use wasm_bindgen::prelude::*;

use crate::{err, put_frame, Mls, Provider};

#[wasm_bindgen]
impl Mls {
    /// A commit by this device that renames its own leaf to `identity`, keeping its key. Answer: one frame, the commit.
    pub fn commit_renamed(&mut self, group_id: &[u8], identity: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut group = self.load(group_id)?;
        let signer: &SignatureKeyPair = self.signer()?;
        let renamed = CredentialWithKey { credential: BasicCredential::new(identity.to_vec()).into(), signature_key: signer.to_public_vec().into() };
        let leaf = LeafNodeParameters::builder().with_credential_with_key(renamed).build();
        let (commit, _, _) = group.self_update(&self.provider, signer, leaf).map_err(err)?.into_contents();
        let mut out = Vec::new();
        put_frame(&mut out, &commit.tls_serialize_detached().map_err(err)?);
        Ok(out)
    }
}

#[derive(Deserialize)]
struct ExternalPsk {
    #[serde(with = "hex::serde")]
    psk_id: Vec<u8>,
    #[serde(with = "hex::serde")]
    psk: Vec<u8>,
}

#[derive(Deserialize)]
struct Epoch {
    #[serde(with = "hex_list")]
    proposals: Vec<Vec<u8>>,
    #[serde(with = "hex::serde")]
    commit: Vec<u8>,
    #[serde(with = "hex::serde")]
    epoch_authenticator: Vec<u8>,
}

#[derive(Deserialize)]
struct Vector {
    cipher_suite: u16,
    #[serde(default)]
    external_psks: Vec<ExternalPsk>,
    #[serde(with = "hex::serde")]
    key_package: Vec<u8>,
    #[serde(with = "hex::serde")]
    encryption_priv: Vec<u8>,
    #[serde(with = "hex::serde")]
    init_priv: Vec<u8>,
    #[serde(with = "hex::serde")]
    welcome: Vec<u8>,
    #[serde(default)]
    ratchet_tree: Option<String>,
    #[serde(with = "hex::serde")]
    initial_epoch_authenticator: Vec<u8>,
    epochs: Vec<Epoch>,
}

mod hex_list {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Vec<u8>>, D::Error> {
        let items = Vec::<String>::deserialize(d)?;
        items.into_iter().map(|s| hex::decode(s).map_err(serde::de::Error::custom)).collect()
    }
}

/// An MLS variable-length vector: the length is a varint (the top two bits of the first byte say how many bytes it takes).
fn strip_prefix(encoded: &[u8]) -> Vec<u8> {
    let n = 1usize << (encoded[0] >> 6);
    encoded[n..].to_vec()
}

fn run_one(v: Vector) -> Result<(), String> {
    let provider = Provider::default();
    for psk in &v.external_psks {
        PreSharedKeyId::external(psk.psk_id.clone(), vec![])
            .store(&provider, &psk.psk)
            .map_err(|e| format!("psk: {e:?}"))?;
    }
    let config = MlsGroupJoinConfig::builder()
        .use_ratchet_tree_extension(true)
        .wire_format_policy(MIXED_PLAINTEXT_WIRE_FORMAT_POLICY)
        .number_of_resumption_psks(16)
        .build();

    let message = MlsMessageIn::tls_deserialize_exact_bytes(&v.key_package).map_err(|e| e.to_string())?;
    let key_package: KeyPackage = match message.extract() {
        MlsMessageBodyIn::KeyPackage(kp) => kp.into(),
        _ => return Err("not a key package".into()),
    };
    let bundle = KeyPackageBundle::new(
        key_package.clone(),
        v.init_priv.clone().into(),
        v.encryption_priv.clone().into(),
    );
    let hash_ref = key_package.hash_ref(provider.crypto()).map_err(|e| e.to_string())?;
    provider.storage().write_key_package(&hash_ref, &bundle).map_err(|e| format!("{e:?}"))?;
    write_keys_from_key_store(
        &provider,
        HpkeKeyPair {
            private: v.encryption_priv.clone().into(),
            public: strip_prefix(&key_package.leaf_node().encryption_key().tls_serialize_detached().map_err(|e| e.to_string())?),
        },
    );

    let tree = match &v.ratchet_tree {
        Some(h) => {
            let raw = hex::decode(h).map_err(|e| e.to_string())?;
            Some(RatchetTreeIn::tls_deserialize_exact_bytes(&raw).map_err(|e| e.to_string())?)
        }
        None => None,
    };
    let welcome = MlsMessageIn::tls_deserialize_exact_bytes(&v.welcome)
        .map_err(|e| e.to_string())?
        .into_welcome()
        .ok_or("not a welcome")?;
    let mut group = StagedWelcome::new_from_welcome(&provider, &config, welcome, tree)
        .map_err(|e| format!("welcome: {e}"))?
        .into_group(&provider)
        .map_err(|e| format!("join: {e}"))?;
    if group.epoch_authenticator().as_slice() != v.initial_epoch_authenticator.as_slice() {
        return Err("initial epoch authenticator differs".into());
    }

    for (i, epoch) in v.epochs.into_iter().enumerate() {
        let mut inputs = epoch.proposals;
        inputs.push(epoch.commit);
        for raw in inputs {
            let m = MlsMessageIn::tls_deserialize_exact_bytes(&raw).map_err(|e| e.to_string())?;
            let protocol = m.try_into_protocol_message().map_err(|e| e.to_string())?;
            let processed = group
                .process_message(&provider, protocol)
                .map_err(|e| format!("epoch {i}: process: {e}"))?;
            match processed.into_content() {
                ProcessedMessageContent::ProposalMessage(p) => group
                    .store_pending_proposal(provider.storage(), *p)
                    .map_err(|e| format!("{e:?}"))?,
                ProcessedMessageContent::StagedCommitMessage(c) => group
                    .merge_staged_commit(&provider, *c)
                    .map_err(|e| format!("epoch {i}: merge: {e}"))?,
                _ => return Err("an unexpected kind of message".into()),
            }
        }
        if group.epoch_authenticator().as_slice() != epoch.epoch_authenticator.as_slice() {
            return Err(format!("epoch {i}: epoch authenticator differs"));
        }
    }
    Ok(())
}

/// Runs every vector of the file that is for ciphersuite 1. Answer: JSON
/// `{ "ran": n, "passed": n, "failed": [ { "index": i, "error": "..." } ] }`.
#[wasm_bindgen]
pub fn run_passive_client_vectors(json: &str) -> Result<String, JsError> {
    let all: Vec<Vector> = serde_json::from_str(json).map_err(|e| JsError::new(&e.to_string()))?;
    let (mut ran, mut passed) = (0usize, 0usize);
    let mut failed = Vec::new();
    for (index, v) in all.into_iter().enumerate() {
        if v.cipher_suite != 1 {
            continue;
        }
        ran += 1;
        match run_one(v) {
            Ok(()) => passed += 1,
            Err(error) => failed.push(format!("{{\"index\":{index},\"error\":{}}}", serde_json::to_string(&error).unwrap())),
        }
    }
    Ok(format!("{{\"ran\":{ran},\"passed\":{passed},\"failed\":[{}]}}", failed.join(",")))
}
