//! Strict room policy for the native client. The caller applies a complete
//! operation in an isolated snapshot before making any state/output durable.
use super::*;
use openmls::prelude::{LeafNodeParameters, Sender, SenderRatchetConfiguration};

pub(super) fn ratchets() -> SenderRatchetConfiguration {
    SenderRatchetConfiguration::new(128, 512)
}

pub struct RoomState {
    pub epoch: u64,
    pub members: Vec<Vec<u8>>,
    pub active: bool,
    // Dedicated, human-comparable MLS exporter. Never return epoch secrets.
    pub comparison: Vec<u8>,
}

#[derive(Debug, PartialEq)]
pub enum Authenticated {
    Message { author: Vec<u8>, bytes: Vec<u8> },
    Epoch { removed: bool },
}

impl PersistentMlsClient {
    fn room(&self, id: &[u8]) -> Result<MlsGroup, String> {
        let group = MlsGroup::load(self.provider.storage(), &GroupId::from_slice(id))
            .map_err(|_| "Cannot read MLS room")?
            .ok_or("Unknown MLS room")?;
        if group.ciphersuite() != CIPHERSUITE {
            return Err("Unsupported room cipher suite".into());
        }
        Ok(group)
    }

    pub fn package_identity(&self, bytes: &[u8]) -> Result<Vec<u8>, String> {
        if bytes.is_empty() || bytes.len() > 65536 {
            return Err("Invalid device package length".into());
        }
        let package = KeyPackageIn::tls_deserialize_exact(bytes)
            .map_err(|_| "Invalid device package")?
            .validate(self.provider.crypto(), ProtocolVersion::Mls10)
            .map_err(|_| "Invalid or expired device package")?;
        if package.ciphersuite() != CIPHERSUITE {
            return Err("Unsupported device package cipher suite".into());
        }
        Ok(package.leaf_node().signature_key().as_slice().to_vec())
    }

    pub fn room_state(&self, id: &[u8]) -> Result<RoomState, String> {
        let group = self.room(id)?;
        let mut members: Vec<_> = group.members().map(|m| m.signature_key).collect();
        members.sort_unstable();
        if members.windows(2).any(|w| w[0] == w[1]) {
            return Err("Duplicate MLS device".into());
        }
        let comparison = if group.is_active() {
            group
                .export_secret(self.provider.crypto(), "Takt room comparison v1", id, 16)
                .map_err(|_| "Cannot verify MLS room")?
        } else {
            vec![]
        };
        Ok(RoomState {
            epoch: group.epoch().as_u64(),
            members,
            active: group.is_active(),
            comparison,
        })
    }

    pub fn revoke(&mut self, id: &[u8], member: &[u8]) -> Result<Vec<u8>, String> {
        if member == self.identity_key() {
            return Err("Cannot revoke the owner".into());
        }
        let mut group = self.room(id)?;
        let index = group
            .members()
            .find(|m| m.signature_key == member)
            .ok_or("Unknown device")?
            .index;
        let (commit, _, _) = group
            .remove_members(&self.provider, &self.signer()?, &[index])
            .map_err(|_| "Cannot revoke MLS member")?;
        group
            .merge_pending_commit(&self.provider)
            .map_err(|_| "Cannot commit revocation")?;
        commit
            .tls_serialize_detached()
            .map_err(|_| "Cannot serialize revocation".into())
    }

    pub fn rotate(&mut self, id: &[u8]) -> Result<Vec<u8>, String> {
        let mut group = self.room(id)?;
        let commit = group
            .self_update(
                &self.provider,
                &self.signer()?,
                LeafNodeParameters::default(),
            )
            .map_err(|_| "Cannot update room epoch")?
            .into_commit();
        group
            .merge_pending_commit(&self.provider)
            .map_err(|_| "Cannot commit update")?;
        commit
            .tls_serialize_detached()
            .map_err(|_| "Cannot serialize update".into())
    }

    /// Never trust author fields from an application payload. No external
    /// proposals, arbitrary extension changes, public frames or implicit joins.
    pub fn receive_room(
        &mut self,
        id: &[u8],
        owner: &[u8],
        wire: &[u8],
    ) -> Result<Authenticated, String> {
        if wire.is_empty() || wire.len() > 1_048_576 {
            return Err("Invalid packet length".into());
        }
        let mut group = self.room(id)?;
        let incoming =
            MlsMessageIn::tls_deserialize_exact(wire).map_err(|_| "Invalid MLS message")?;
        let MlsMessageBodyIn::PrivateMessage(frame) = incoming.extract() else {
            return Err("Expected a private MLS message".into());
        };
        let event = group
            .process_message(&self.provider, frame)
            .map_err(|_| "Cannot process this room epoch or sender")?;
        let Sender::Member(index) = event.sender() else {
            return Err("Expected a member".into());
        };
        if event.epoch() != group.epoch() {
            return Err("Unexpected room epoch".into());
        }
        let author = group.member_at(*index).ok_or("Unknown sender")?;
        if event.credential() != &author.credential {
            return Err("Sender credential mismatch".into());
        }
        match event.into_content() {
            ProcessedMessageContent::ApplicationMessage(m) => Ok(Authenticated::Message {
                author: author.signature_key,
                bytes: m.into_bytes(),
            }),
            ProcessedMessageContent::StagedCommitMessage(commit)
                if author.signature_key == owner =>
            {
                let changes = commit.add_proposals().count() + commit.remove_proposals().count();
                if changes > 1
                    || changes != commit.queued_proposals().count()
                    || commit
                        .queued_proposals()
                        .any(|p| p.sender() != &Sender::Member(author.index))
                {
                    return Err("Unexpected room membership change".into());
                }
                let removed = commit.self_removed();
                group
                    .merge_staged_commit(&self.provider, *commit)
                    .map_err(|_| "Cannot apply room membership change")?;
                if !removed && !group.members().any(|m| m.signature_key == owner) {
                    return Err("Room owner changed".into());
                }
                Ok(Authenticated::Epoch { removed })
            }
            _ => Err("Only the verified room owner can change membership".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GROUP: &[u8] = b"one test room id with enough bytes";
    fn new(label: u8) -> PersistentMlsClient {
        PersistentMlsClient::new(&[label; 32]).unwrap()
    }
    fn copy(client: &PersistentMlsClient) -> PersistentMlsClient {
        PersistentMlsClient::from_snapshot(&client.snapshot().unwrap()).unwrap()
    }

    #[test]
    fn device_lifecycle_reorder_replay_restart_and_eviction() {
        let (mut a, mut b, mut c) = (new(0), new(1), new(2));
        let owner = a.identity_key().to_vec();
        let package = b.generate_key_packages(1).unwrap().pop().unwrap();
        assert_eq!(a.package_identity(&package).unwrap(), b.identity_key());
        a.create_group(GROUP).unwrap();
        let invitation = a.add_member(GROUP, &package).unwrap();
        assert_eq!(
            b.join_group(&invitation.welcome, &invitation.ratchet_tree)
                .unwrap(),
            GROUP
        );
        assert!(copy(&b)
            .join_group(&invitation.welcome, &invitation.ratchet_tree)
            .is_err());
        let frames: Vec<_> = (0..24).map(|n| a.encrypt(GROUP, &[n]).unwrap()).collect();
        b = copy(&b);
        for n in (0..24).rev() {
            assert_eq!(
                b.receive_room(GROUP, &owner, &frames[n]).unwrap(),
                Authenticated::Message {
                    author: owner.clone(),
                    bytes: vec![n as u8]
                }
            );
        }
        assert!(copy(&b).receive_room(GROUP, &owner, &frames[4]).is_err());
        let invitation = a
            .add_member(GROUP, &c.generate_key_packages(1).unwrap()[0])
            .unwrap();
        assert_eq!(
            b.receive_room(GROUP, &owner, &invitation.commit).unwrap(),
            Authenticated::Epoch { removed: false }
        );
        c.join_group(&invitation.welcome, &invitation.ratchet_tree)
            .unwrap();
        assert_eq!(
            c.room_state(GROUP).unwrap().comparison,
            b.room_state(GROUP).unwrap().comparison
        );
        assert!(copy(&c).receive_room(GROUP, &owner, &frames[0]).is_err());
        // Ownership is authenticated by MLS. A group member cannot unilaterally rotate the epoch.
        let rogue = copy(&b).rotate(GROUP).unwrap();
        assert!(copy(&c).receive_room(GROUP, &owner, &rogue).is_err());
        let mut fork = copy(&a);
        let branch = fork.rotate(GROUP).unwrap();
        let commit = a.rotate(GROUP).unwrap();
        let future = a.encrypt(GROUP, b"after rotation").unwrap();
        assert!(copy(&c).receive_room(GROUP, &owner, &future).is_err());
        for peer in [&mut b, &mut c] {
            peer.receive_room(GROUP, &owner, &commit).unwrap();
            assert!(copy(peer).receive_room(GROUP, &owner, &branch).is_err());
            peer.receive_room(GROUP, &owner, &future).unwrap();
        }
        let removal = copy(&a).revoke(GROUP, c.identity_key()).unwrap();
        let mut unnotified = copy(&c);
        let mut remaining = copy(&b);
        assert_eq!(
            c.receive_room(GROUP, &owner, &removal).unwrap(),
            Authenticated::Epoch { removed: true }
        );
        assert!(c.encrypt(GROUP, b"evicted").is_err());
        let removal = a.revoke(GROUP, c.identity_key()).unwrap();
        remaining.receive_room(GROUP, &owner, &removal).unwrap();
        let after = a.encrypt(GROUP, b"new").unwrap();
        assert!(unnotified.receive_room(GROUP, &owner, &after).is_err());
        assert!(remaining.receive_room(GROUP, &owner, &after).is_ok());
        assert_eq!(
            a.room_state(GROUP).unwrap().comparison,
            remaining.room_state(GROUP).unwrap().comparison
        );
    }
}
