//! No network, accounts or production secrets. RFC 9420 wire compatibility at
//! Takt's MLS boundary. The independent provider is only linked by this suite.
use mls_rs::group::mls_rules::{DefaultMlsRules, EncryptionOptions};
use mls_rs::{
    client_builder::MlsConfig,
    group::{ExportedTree, ReceivedMessage},
    identity::{
        basic::{BasicCredential, BasicIdentityProvider},
        SigningIdentity,
    },
    CipherSuite, CipherSuiteProvider, Client, CryptoProvider, MlsMessage, ProtocolVersion,
    WireFormat,
};
use mls_rs_codec::MlsEncode;
use mls_rs_crypto_openssl::OpensslCryptoProvider;
use takt_mls::{Authenticated, PersistentMlsClient};

const SUITE: CipherSuite = CipherSuite::CURVE25519_AES128;

fn other_device() -> (Client<impl MlsConfig>, Vec<u8>) {
    let provider = OpensslCryptoProvider::default();
    let suite = provider.cipher_suite_provider(SUITE).unwrap();
    let (secret, public) = suite.signature_key_generate().unwrap();
    let identity = public.as_bytes().to_vec();
    let basic = BasicCredential::new(vec![21; 32]).into_credential();
    let peer = Client::builder()
        .crypto_provider(provider)
        .identity_provider(BasicIdentityProvider)
        .mls_rules(
            DefaultMlsRules::new()
                .with_encryption_options(EncryptionOptions::new(true, Default::default())),
        )
        .signing_identity(SigningIdentity::new(basic, public), secret, SUITE)
        .build();
    (peer, identity)
}

fn exchange<C: MlsConfig>(
    owner: &[u8],
    peer_key: &[u8],
    takt: &mut PersistentMlsClient,
    peer: &mut mls_rs::Group<C>,
    takt_index: u32,
) {
    let id = peer.group_id().to_owned();
    let bytes = "Тест обмена сообщениями 🎿".as_bytes();
    let wire = takt.encrypt(&id, bytes).unwrap();
    let received = peer
        .process_incoming_message(MlsMessage::from_bytes(&wire).unwrap())
        .unwrap();
    let ReceivedMessage::ApplicationMessage(application) = received else {
        panic!("Unexpected MLS type")
    };
    assert_eq!(application.sender_index, takt_index);
    assert_eq!(application.data(), bytes);
    let response = peer
        .encrypt_application_message(b"independent reply", Vec::new())
        .unwrap();
    let content = takt
        .receive_room(&id, owner, &response.to_bytes().unwrap())
        .unwrap();
    assert_eq!(
        content,
        Authenticated::Message {
            author: peer_key.to_vec(),
            bytes: b"independent reply".to_vec()
        }
    );
}

#[test]
fn takt_creates_room_and_peer_joins_and_follows_owner_update() {
    let mut takt = PersistentMlsClient::new(&[71; 32]).unwrap();
    let owner = takt.identity_key().to_vec();
    let (other, peer_key) = other_device();
    let id = [19; 32];
    takt.create_group(&id).unwrap();
    let package = other
        .generate_key_package_message(Default::default(), Default::default(), None)
        .unwrap();
    let key = package
        .into_key_package()
        .unwrap()
        .mls_encode_to_vec()
        .unwrap();
    assert_eq!(takt.package_identity(&key).unwrap(), peer_key);
    let invitation = takt.add_member(&id, &key).unwrap();
    let welcome = MlsMessage::from_bytes(&invitation.welcome).unwrap();
    let tree = ExportedTree::from_bytes(&invitation.ratchet_tree).unwrap();
    let (mut room, _) = other.join_group(Some(tree), &welcome, None).unwrap();
    assert_eq!(room.group_id(), id);
    exchange(&owner, &peer_key, &mut takt, &mut room, 0);
    let state = takt.snapshot().unwrap();
    drop(takt);
    let mut takt = PersistentMlsClient::from_snapshot(&state).unwrap();
    let commit = MlsMessage::from_bytes(&takt.rotate(&id).unwrap()).unwrap();
    assert!(matches!(
        room.process_incoming_message(commit).unwrap(),
        ReceivedMessage::Commit(_)
    ));
    assert_eq!(takt.room_state(&id).unwrap().epoch, 2);
    exchange(&owner, &peer_key, &mut takt, &mut room, 0);
}

#[test]
fn independent_owner_creates_room_and_takt_joins() {
    let mut takt = PersistentMlsClient::new(&[61; 32]).unwrap();
    let (other, peer_key) = other_device();
    let id = vec![55; 32];
    let mut room = other
        .group_builder()
        .unwrap()
        .with_group_id(id.clone())
        .build()
        .unwrap();
    // Takt transports a KeyPackage body. mls-rs takes a full MLSMessage.
    let mut wrapped = ProtocolVersion::MLS_10.mls_encode_to_vec().unwrap();
    WireFormat::KeyPackage.mls_encode(&mut wrapped).unwrap();
    wrapped.extend(takt.generate_key_packages(1).unwrap().pop().unwrap());
    let package = MlsMessage::from_bytes(&wrapped).unwrap();
    let invite = room
        .commit_builder()
        .add_member(package)
        .unwrap()
        .build()
        .unwrap();
    room.apply_pending_commit().unwrap();
    let welcome = invite.welcome_messages[0].to_bytes().unwrap();
    let tree = room.export_tree().to_bytes().unwrap();
    assert_eq!(takt.join_group(&welcome, &tree).unwrap(), id);
    exchange(&peer_key, &peer_key, &mut takt, &mut room, 1);
    let updated = room.commit_builder().build().unwrap();
    room.apply_pending_commit().unwrap();
    let control = updated.commit_message.to_bytes().unwrap();
    assert_eq!(
        takt.receive_room(&id, &peer_key, &control).unwrap(),
        Authenticated::Epoch { removed: false }
    );
    exchange(&peer_key, &peer_key, &mut takt, &mut room, 1);
    let revoke = room
        .commit_builder()
        .remove_member(1)
        .unwrap()
        .build()
        .unwrap();
    room.apply_pending_commit().unwrap();
    let control = revoke.commit_message.to_bytes().unwrap();
    assert_eq!(
        takt.receive_room(&id, &peer_key, &control).unwrap(),
        Authenticated::Epoch { removed: true }
    );
    assert!(!takt.room_state(&id).unwrap().active);
}
