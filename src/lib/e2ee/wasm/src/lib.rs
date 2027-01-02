//! The end-to-end encryption core of the browser: OpenMLS (RFC 9420), ciphersuite 0x004F
//! (MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519), compiled to wasm.
//!
//! The module keeps no state of its own between calls except what is in `Mls`; the state is one blob
//! (`export_state`) that the TypeScript side encrypts and stores. Byte lists cross the boundary as
//! frames: a u32 big-endian length, then that many bytes, repeated.

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::RwLock;

use openmls::prelude::{tls_codec::*, *};
use openmls_basic_credential::SignatureKeyPair;
use openmls_libcrux_crypto::Provider;
use openmls_traits::types::SignatureScheme;
use openmls_traits::OpenMlsProvider;
use wasm_bindgen::prelude::*;

#[cfg(feature = "vectors")]
mod vectors;

/// The hybrid key agreement of ML-KEM-768 and X25519, with the AEAD, hash and signature of suite 0x0001. Key packages,
/// commits and welcomes all carry it, so every group this module makes is post-quantum.
const SUITE: Ciphersuite = Ciphersuite::MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519;
const SCHEME: SignatureScheme = SignatureScheme::ED25519;
const MAGIC: &[u8; 4] = b"TCM1";
const MAX_PAST_EPOCHS: usize = 8;
/// A key package is good for 80 days (the server takes at most 90).
const KEY_PACKAGE_SECONDS: u64 = 80 * 24 * 3600;

fn err<E: Display>(e: E) -> JsError {
    JsError::new(&e.to_string())
}

fn put_frame(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

fn frames(buf: &[u8]) -> Result<Vec<&[u8]>, JsError> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at < buf.len() {
        if buf.len() - at < 4 {
            return Err(JsError::new("bad frames"));
        }
        let n = u32::from_be_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]]) as usize;
        at += 4;
        if buf.len() - at < n {
            return Err(JsError::new("bad frames"));
        }
        out.push(&buf[at..at + n]);
        at += n;
    }
    Ok(out)
}

fn group_config() -> MlsGroupCreateConfig {
    MlsGroupCreateConfig::builder()
        .ciphersuite(SUITE)
        .use_ratchet_tree_extension(true)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .padding_size(64)
        .build()
}

fn join_config() -> MlsGroupJoinConfig {
    MlsGroupJoinConfig::builder()
        .use_ratchet_tree_extension(true)
        .max_past_epochs(MAX_PAST_EPOCHS)
        .padding_size(64)
        .build()
}

fn identity_of(credential: &Credential) -> Result<Vec<u8>, JsError> {
    let basic = BasicCredential::try_from(credential.clone()).map_err(err)?;
    Ok(basic.identity().to_vec())
}

/// What `process` found in a message. The first byte of its answer.
const KIND_APPLICATION: u8 = 0;
const KIND_COMMIT: u8 = 1;
const KIND_REMOVED: u8 = 2;
const KIND_PROPOSAL: u8 = 3;
const KIND_OWN: u8 = 4;

/// A leaf of the tree: who its credential says it is, and the key it signs with. Two frames.
fn put_leaf(out: &mut Vec<u8>, credential: &Credential, key: &[u8]) -> Result<(), JsError> {
    put_frame(out, &identity_of(credential)?);
    put_frame(out, key);
    Ok(())
}

fn leaf_at(group: &MlsGroup, index: LeafNodeIndex) -> Result<Member, JsError> {
    group.members().find(|m| m.index == index).ok_or_else(|| JsError::new("a leaf that is not in the group"))
}

/// The storage of the provider: everything a group is.
type Values = HashMap<Vec<u8>, Vec<u8>>;

/// A commit `process` read and has not applied. The storage is left as it was before the commit was read; `after` is what
/// reading it made of it, and takes its place only when the commit is merged.
struct Staged {
    group: MlsGroup,
    commit: Box<StagedCommit>,
    before: Values,
    after: Values,
}

#[wasm_bindgen]
pub struct Mls {
    provider: Provider,
    identity: Vec<u8>,
    signer: Option<SignatureKeyPair>,
    staged: Option<Staged>,
}

impl Mls {
    fn signer(&self) -> Result<&SignatureKeyPair, JsError> {
        self.signer.as_ref().ok_or_else(|| JsError::new("no identity"))
    }

    fn credential_with_key(&self) -> Result<CredentialWithKey, JsError> {
        let signer = self.signer()?;
        Ok(CredentialWithKey {
            credential: BasicCredential::new(self.identity.clone()).into(),
            signature_key: signer.to_public_vec().into(),
        })
    }

    /// Reads a key package somebody else made and checks it: its signatures, its lifetime, its ciphersuite, and that a secret can be
    /// sealed to both its keys. The signatures say nothing of the keys, and every later commit of a group seals to the one in the
    /// leaf: a device let in with one nobody can seal to would stop them all.
    fn read_key_package(&self, raw: &[u8]) -> Result<KeyPackage, JsError> {
        let crypto = self.provider.crypto();
        let kp = KeyPackageIn::tls_deserialize_exact_bytes(raw).map_err(err)?;
        let kp = kp.validate(crypto, ProtocolVersion::Mls10).map_err(err)?;
        if kp.ciphersuite() != SUITE {
            return Err(JsError::new("a key package of another ciphersuite"));
        }
        // OpenMLS gives the leaf's key only in its encoding, which is that of a list of bytes
        let leaf_key = kp.leaf_node().encryption_key().tls_serialize_detached().map_err(err)?;
        let leaf_key = VLBytes::tls_deserialize_exact_bytes(&leaf_key).map_err(err)?;
        for key in [kp.hpke_init_key().as_slice(), leaf_key.as_slice()] {
            crypto
                .hpke_seal(SUITE.hpke_config(), key, &[], &[], &[])
                .map_err(|_| JsError::new("a key package with a key that nothing can be sealed to"))?;
        }
        Ok(kp)
    }

    fn load(&self, group_id: &[u8]) -> Result<MlsGroup, JsError> {
        MlsGroup::load(self.provider.storage(), &GroupId::from_slice(group_id))
            .map_err(err)?
            .ok_or_else(|| JsError::new("unknown group"))
    }

    fn values(&self) -> Result<Values, JsError> {
        Ok(self.provider.storage().values.read().map_err(|_| JsError::new("lock"))?.clone())
    }

    /// Puts `values` in the storage and answers what was there.
    fn swap_values(&self, values: Values) -> Result<Values, JsError> {
        let mut held = self.provider.storage().values.write().map_err(|_| JsError::new("lock"))?;
        Ok(std::mem::replace(&mut *held, values))
    }

    /// Who made a commit and what it does to the tree, as three frames of leaves (see `put_leaf`): the committer's, the added
    /// and the removed. A commit that does anything else is refused: this client makes none.
    fn describe(group: &MlsGroup, sender: &Sender, commit: &StagedCommit) -> Result<Vec<u8>, JsError> {
        let index = match sender {
            Sender::Member(index) => *index,
            _ => return Err(JsError::new("a change made from outside the group")),
        };
        if commit.queued_proposals().any(|p| !matches!(p.proposal(), Proposal::Add(_) | Proposal::Remove(_))) {
            return Err(JsError::new("a kind of change this client does not take"));
        }
        let committer = leaf_at(group, index)?;
        // The committer renews its own leaf; it does not get to become somebody else by doing so
        if let Some(leaf) = commit.update_path_leaf_node() {
            if identity_of(leaf.credential())? != identity_of(&committer.credential)? || leaf.signature_key().as_slice() != committer.signature_key.as_slice() {
                return Err(JsError::new("a change that renames the device that made it"));
            }
        }
        let mut by = Vec::new();
        put_leaf(&mut by, &committer.credential, &committer.signature_key)?;
        let mut added = Vec::new();
        for p in commit.add_proposals() {
            let leaf = p.add_proposal().key_package().leaf_node();
            put_leaf(&mut added, leaf.credential(), leaf.signature_key().as_slice())?;
        }
        let mut removed = Vec::new();
        for p in commit.remove_proposals() {
            let member = leaf_at(group, p.remove_proposal().removed())?;
            put_leaf(&mut removed, &member.credential, &member.signature_key)?;
        }
        let mut out = Vec::new();
        put_frame(&mut out, &by);
        put_frame(&mut out, &added);
        put_frame(&mut out, &removed);
        Ok(out)
    }
}

#[wasm_bindgen]
impl Mls {
    /// A new, empty module, or one restored from `export_state`.
    #[wasm_bindgen(constructor)]
    pub fn new(state: Option<Vec<u8>>) -> Result<Mls, JsError> {
        let mut mls = Mls { provider: Provider::new().map_err(err)?, identity: Vec::new(), signer: None, staged: None };
        if let Some(state) = state {
            mls.restore(&state)?;
        }
        Ok(mls)
    }

    fn restore(&mut self, state: &[u8]) -> Result<(), JsError> {
        if state.len() < 4 || &state[..4] != MAGIC {
            return Err(JsError::new("not a state of this module"));
        }
        let parts = frames(&state[4..])?;
        if parts.len() < 2 {
            return Err(JsError::new("state is cut short"));
        }
        let identity = parts[0].to_vec();
        let public = parts[1].to_vec();
        let mut map = HashMap::new();
        let mut rest = parts[2..].iter();
        while let (Some(k), Some(v)) = (rest.next(), rest.next()) {
            map.insert(k.to_vec(), v.to_vec());
        }
        *self.provider.storage().values.write().map_err(|_| JsError::new("lock"))? = map;
        if !public.is_empty() {
            let signer = SignatureKeyPair::read(self.provider.storage(), &public, SCHEME)
                .ok_or_else(|| JsError::new("the signing key is missing from the state"))?;
            self.signer = Some(signer);
            self.identity = identity;
        }
        Ok(())
    }

    /// The whole state as one blob. The caller encrypts it before it is kept anywhere.
    pub fn export_state(&self) -> Result<Vec<u8>, JsError> {
        let mut out = MAGIC.to_vec();
        put_frame(&mut out, &self.identity);
        match &self.signer {
            Some(s) => put_frame(&mut out, &s.to_public_vec()),
            None => put_frame(&mut out, &[]),
        }
        let values: &RwLock<HashMap<Vec<u8>, Vec<u8>>> = &self.provider.storage().values;
        let values = values.read().map_err(|_| JsError::new("lock"))?;
        let mut keys: Vec<&Vec<u8>> = values.keys().collect();
        keys.sort();
        for k in keys {
            put_frame(&mut out, k);
            put_frame(&mut out, &values[k]);
        }
        Ok(out)
    }

    pub fn has_identity(&self) -> bool {
        self.signer.is_some()
    }

    /// Makes the device's signing key and credential, once. `identity` is the device id, as bytes.
    /// Returns the certificate: the identity and the public signing key, as two frames.
    pub fn init_identity(&mut self, identity: &[u8]) -> Result<Vec<u8>, JsError> {
        if self.signer.is_some() {
            return Err(JsError::new("the identity is already made"));
        }
        let signer = SignatureKeyPair::new(SCHEME).map_err(err)?;
        signer.store(self.provider.storage()).map_err(err)?;
        self.identity = identity.to_vec();
        self.signer = Some(signer);
        self.certificate()
    }

    pub fn certificate(&self) -> Result<Vec<u8>, JsError> {
        let signer = self.signer()?;
        let mut out = Vec::new();
        put_frame(&mut out, &self.identity);
        put_frame(&mut out, &signer.to_public_vec());
        Ok(out)
    }

    /// `count` new key packages, each as two frames: its reference (the hash) and the key package.
    pub fn key_packages(&self, count: u32, last_resort: bool) -> Result<Vec<u8>, JsError> {
        let signer = self.signer()?;
        let mut out = Vec::new();
        for _ in 0..count {
            let mut builder = KeyPackage::builder()
                .key_package_lifetime(Lifetime::new(KEY_PACKAGE_SECONDS));
            if last_resort {
                builder = builder.mark_as_last_resort();
            }
            let bundle = builder
                .build(SUITE, &self.provider, signer, self.credential_with_key()?)
                .map_err(err)?;
            let kp = bundle.key_package();
            let hash_ref = kp.hash_ref(self.provider.crypto()).map_err(err)?;
            put_frame(&mut out, hash_ref.as_slice());
            put_frame(&mut out, &kp.tls_serialize_detached().map_err(err)?);
        }
        Ok(out)
    }

    /// Checks a key package (see `read_key_package`) and says whose it is. Answer: two
    /// frames, the identity in its credential and its public signing key, so the caller can compare them with the
    /// device's certificate.
    pub fn inspect_key_package(&self, key_package: &[u8]) -> Result<Vec<u8>, JsError> {
        let kp = self.read_key_package(key_package)?;
        let leaf = kp.leaf_node();
        let mut out = Vec::new();
        put_frame(&mut out, &identity_of(leaf.credential())?);
        put_frame(&mut out, leaf.signature_key().as_slice());
        Ok(out)
    }

    pub fn create_group(&mut self, group_id: &[u8]) -> Result<(), JsError> {
        let signer = self.signer()?;
        MlsGroup::new_with_group_id(
            &self.provider,
            signer,
            &group_config(),
            GroupId::from_slice(group_id),
            self.credential_with_key()?,
        )
        .map_err(err)?;
        Ok(())
    }

    pub fn has_group(&self, group_id: &[u8]) -> bool {
        matches!(MlsGroup::load(self.provider.storage(), &GroupId::from_slice(group_id)), Ok(Some(_)))
    }

    pub fn epoch(&self, group_id: &[u8]) -> Result<u64, JsError> {
        Ok(self.load(group_id)?.epoch().as_u64())
    }

    /// The MLS exporter (RFC 9420, section 8.5): `length` secret bytes of the epoch the group is in, bound to `label` and
    /// `context`. Every member of that epoch gets the same bytes. A commit that is only staged does not move the epoch, and a
    /// device that was taken out of the group gets an error.
    pub fn export_secret(&self, group_id: &[u8], label: &str, context: &[u8], length: u32) -> Result<Vec<u8>, JsError> {
        let group = self.load(group_id)?;
        group.export_secret(self.provider.crypto(), label, context, length as usize).map_err(err)
    }

    /// The identities (device ids) in the group, one frame each.
    pub fn members(&self, group_id: &[u8]) -> Result<Vec<u8>, JsError> {
        let group = self.load(group_id)?;
        let mut out = Vec::new();
        for m in group.members() {
            put_frame(&mut out, &identity_of(&m.credential)?);
        }
        Ok(out)
    }

    /// The leaves of the group's tree (two frames each, see `put_leaf`): the device a leaf's credential names is only a name, and
    /// the key says whether it is that device.
    pub fn leaves(&self, group_id: &[u8]) -> Result<Vec<u8>, JsError> {
        let group = self.load(group_id)?;
        let mut out = Vec::new();
        for m in group.members() {
            put_leaf(&mut out, &m.credential, &m.signature_key)?;
        }
        Ok(out)
    }

    /// Stages a commit that adds the given key packages (frames). Answer: two frames, the commit and the
    /// welcome. The group is not in the new epoch until `merge_pending`; if the server turned the commit
    /// down, `discard_pending`.
    pub fn add_members(&mut self, group_id: &[u8], key_packages: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut group = self.load(group_id)?;
        let mut kps = Vec::new();
        for raw in frames(key_packages)? {
            kps.push(self.read_key_package(raw)?);
        }
        let signer = self.signer()?;
        let (commit, welcome, _) = group.add_members(&self.provider, signer, &kps).map_err(err)?;
        let mut out = Vec::new();
        put_frame(&mut out, &commit.tls_serialize_detached().map_err(err)?);
        put_frame(&mut out, &welcome.tls_serialize_detached().map_err(err)?);
        Ok(out)
    }

    /// Stages a commit that removes the devices with these identities (frames). Answer: one frame, the commit.
    pub fn remove_members(&mut self, group_id: &[u8], identities: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut group = self.load(group_id)?;
        let wanted = frames(identities)?;
        let mut indexes = Vec::new();
        for m in group.members() {
            let id = identity_of(&m.credential)?;
            if wanted.iter().any(|w| *w == id.as_slice()) {
                indexes.push(m.index);
            }
        }
        if indexes.len() != wanted.len() {
            return Err(JsError::new("a device to remove is not in the group"));
        }
        let signer = self.signer()?;
        let (commit, _, _) = group.remove_members(&self.provider, signer, &indexes).map_err(err)?;
        let mut out = Vec::new();
        put_frame(&mut out, &commit.tls_serialize_detached().map_err(err)?);
        Ok(out)
    }

    /// Stages a commit that only renews the sender's keys. Answer: one frame, the commit.
    pub fn commit(&mut self, group_id: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut group = self.load(group_id)?;
        let signer = self.signer()?;
        let bundle = group
            .self_update(&self.provider, signer, LeafNodeParameters::default())
            .map_err(err)?;
        let (commit, _, _) = bundle.into_contents();
        let mut out = Vec::new();
        put_frame(&mut out, &commit.tls_serialize_detached().map_err(err)?);
        Ok(out)
    }

    pub fn has_pending(&self, group_id: &[u8]) -> Result<bool, JsError> {
        Ok(self.load(group_id)?.pending_commit().is_some())
    }

    pub fn merge_pending(&mut self, group_id: &[u8]) -> Result<u64, JsError> {
        let mut group = self.load(group_id)?;
        group.merge_pending_commit(&self.provider).map_err(err)?;
        Ok(group.epoch().as_u64())
    }

    pub fn discard_pending(&mut self, group_id: &[u8]) -> Result<(), JsError> {
        let mut group = self.load(group_id)?;
        group.clear_pending_commit(self.provider.storage()).map_err(err)?;
        Ok(())
    }

    /// Joins the group a welcome is for. Answer: the group id. `again` names a group this device still holds from before it was
    /// taken out of it: a welcome to that group replaces what is held. A welcome to any other group that is held is refused.
    pub fn join(&mut self, welcome: &[u8], again: Option<Vec<u8>>) -> Result<Vec<u8>, JsError> {
        let message = MlsMessageIn::tls_deserialize_exact_bytes(welcome).map_err(err)?;
        let welcome = match message.extract() {
            MlsMessageBodyIn::Welcome(w) => w,
            _ => return Err(JsError::new("not a welcome")),
        };
        let mut builder = StagedWelcome::build_from_welcome(&self.provider, &join_config(), welcome).map_err(err)?;
        if again.as_deref() == Some(builder.processed_welcome().unverified_group_info().group_id().as_slice()) {
            builder = builder.replace_old_group();
        }
        let group = builder.build().map_err(err)?.into_group(&self.provider).map_err(err)?;
        Ok(group.group_id().as_slice().to_vec())
    }

    /// Seals one message for the group.
    pub fn encrypt(&mut self, group_id: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, JsError> {
        let mut group = self.load(group_id)?;
        let signer = self.signer()?;
        let out = group.create_message(&self.provider, signer, plaintext).map_err(err)?;
        out.tls_serialize_detached().map_err(err)
    }

    /// Reads a message of the group. Answer: a kind byte, then what the kind carries. 0 application: the plaintext. 1 commit,
    /// 2 commit that takes this device out of the group: three frames of leaves (the committer's, the added, the removed; each
    /// leaf is two frames, identity and signature key). 3 proposal, which is not kept. 4 this device's own message.
    ///
    /// A commit is only staged: the group and `export_state` are as before until `merge_staged`, and `discard_staged` (or the
    /// next `process`) forgets it.
    pub fn process(&mut self, group_id: &[u8], message: &[u8]) -> Result<Vec<u8>, JsError> {
        self.staged = None;
        let mut group = self.load(group_id)?;
        let message = MlsMessageIn::tls_deserialize_exact_bytes(message).map_err(err)?;
        let protocol = message.try_into_protocol_message().map_err(err)?;
        // Reading a commit writes to the storage (the key that opened it is spent): it is put back until the commit is merged
        let before = if protocol.content_type() == ContentType::Commit { Some(self.values()?) } else { None };
        let processed = group.process_message(&self.provider, protocol);
        let after = match &before {
            Some(before) => Some(self.swap_values(before.clone())?),
            None => None,
        };
        let processed = processed.map_err(err)?;
        let sender = processed.sender().clone();
        match processed.into_content() {
            ProcessedMessageContent::ApplicationMessage(app) => {
                let mut out = vec![KIND_APPLICATION];
                out.extend_from_slice(&app.into_bytes());
                Ok(out)
            }
            ProcessedMessageContent::StagedCommitMessage(commit) => {
                let (Some(before), Some(after)) = (before, after) else {
                    return Err(JsError::new("a commit that did not say it was one"));
                };
                let mut out = vec![if commit.self_removed() { KIND_REMOVED } else { KIND_COMMIT }];
                out.extend(Self::describe(&group, &sender, &commit)?);
                self.staged = Some(Staged { group, commit, before, after });
                Ok(out)
            }
            ProcessedMessageContent::ProposalMessage(_) => Ok(vec![KIND_PROPOSAL]),
            ProcessedMessageContent::OwnPrivateMessage => Ok(vec![KIND_OWN]),
            _ => Err(JsError::new("a kind of message this client does not take")),
        }
    }

    /// Applies the commit `process` staged and answers the epoch the group is in then.
    pub fn merge_staged(&mut self) -> Result<u64, JsError> {
        let Staged { mut group, commit, before, after } = self.staged.take().ok_or_else(|| JsError::new("no change is staged"))?;
        if self.values()? != before {
            return Err(JsError::new("the group moved after the change was read"));
        }
        self.swap_values(after)?;
        group.merge_staged_commit(&self.provider, *commit).map_err(err)?;
        Ok(group.epoch().as_u64())
    }

    /// Forgets the commit `process` staged, if there is one.
    pub fn discard_staged(&mut self) {
        self.staged = None;
    }
}
