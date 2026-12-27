use super::*;
use std::cell::{Cell, RefCell};
use std::path::PathBuf;

const PASSWORD: &str = "test only high entropy passphrase";
const SENTINEL: &str = "не передавать как открытый текст 9345";

#[derive(Default)]
struct BoxData {
    read: String,
    write: String,
    frames: Vec<(u64, Envelope)>,
}
#[derive(Default)]
pub(super) struct Server {
    inboxes: RefCell<BTreeMap<String, BoxData>>,
    next: Cell<u64>,
    lost_upload: Cell<bool>,
    full: Cell<bool>,
    offline: Cell<bool>,
    lost_erase: Cell<bool>,
    uploads: RefCell<Vec<Envelope>>,
}
impl Relay for Server {
    fn register(&self) -> Result<Mailbox> {
        if self.offline.get() {
            return Err(Error::Offline);
        }
        let id = bytes(&random::<32>()?);
        let read = bytes(&random::<32>()?);
        let write = bytes(&random::<32>()?);
        self.inboxes.borrow_mut().insert(
            id.clone(),
            BoxData {
                read: read.clone(),
                write: write.clone(),
                frames: vec![],
            },
        );
        Ok(Mailbox { id, read, write })
    }
    fn upload(&self, mailbox: &str, write: &str, frame: &Envelope) -> Result<()> {
        if self.offline.get() {
            return Err(Error::Offline);
        }
        let mut boxes = self.inboxes.borrow_mut();
        let b = boxes.get_mut(mailbox).ok_or(Error::Missing)?;
        if b.write != write {
            return Err(Error::Denied);
        }
        if self.full.get() {
            return Err(Error::Busy);
        }
        self.uploads.borrow_mut().push(frame.clone());
        if let Some((_, previous)) = b.frames.iter().find(|(_, f)| f.id == frame.id) {
            assert_eq!(previous, frame);
        } else {
            self.next.set(self.next.get() + 1);
            b.frames.push((self.next.get(), frame.clone()));
        }
        if self.lost_upload.replace(false) {
            return Err(Error::Offline);
        }
        Ok(())
    }
    fn page(&self, mailbox: &str, read: &str, after: u64) -> Result<Vec<(u64, Envelope)>> {
        if self.offline.get() {
            return Err(Error::Offline);
        }
        let boxes = self.inboxes.borrow();
        let b = boxes.get(mailbox).ok_or(Error::Missing)?;
        if b.read != read {
            return Err(Error::Denied);
        }
        Ok(b.frames
            .iter()
            .filter(|(n, _)| *n > after)
            .take(4)
            .cloned()
            .collect())
    }
    fn erase(&self, mailbox: &str, read: &str, id: &str) -> Result<()> {
        if self.lost_erase.replace(false) {
            return Err(Error::Offline);
        }
        let mut boxes = self.inboxes.borrow_mut();
        let b = boxes.get_mut(mailbox).ok_or(Error::Missing)?;
        if b.read != read {
            return Err(Error::Denied);
        }
        b.frames.retain(|(_, e)| e.id != id);
        Ok(())
    }
}
pub(super) fn temp() -> PathBuf {
    std::env::temp_dir().join(format!(
        "takt-room-test-{}",
        bytes(&random::<12>().unwrap())
    ))
}
fn new(root: &Path, account: &str) -> Client {
    Client::unlock(root, account, PASSWORD, true).unwrap()
}
fn open(root: &Path, account: &str) -> Client {
    Client::unlock(root, account, PASSWORD, false).unwrap()
}
fn invite(owner: &mut Client, guest: &mut Client, id: &str, label: &str, server: &Server) {
    let personal = owner.get(id).unwrap().personal;
    let request = guest.offer(personal).unwrap();
    assert_eq!(
        owner
            .invite(id, &request.packet, "0000", label)
            .unwrap_err(),
        Error::Unverified
    );
    let answer = owner
        .invite(id, &request.packet, &request.comparison, label)
        .unwrap();
    assert_eq!(
        owner
            .invite(id, &request.packet, &request.comparison, label)
            .unwrap_err(),
        Error::Conflict
    );
    assert!(!owner.view(id, "").unwrap()["ready"].as_bool().unwrap());
    assert_eq!(
        guest
            .join(&answer.packet, "", personal, server)
            .unwrap_err(),
        Error::Unverified
    );
    assert_eq!(
        guest
            .join(&answer.packet, &answer.comparison, personal, server)
            .unwrap(),
        id
    );
    assert_eq!(
        guest
            .join(&answer.packet, &answer.comparison, personal, server)
            .unwrap_err(),
        Error::Missing
    );
    for n in 0..4 {
        let client = if n == 0 || n == 3 {
            &mut *guest
        } else {
            &mut *owner
        };
        let result = client.sync(id, server).unwrap();
        assert_eq!(result.deferred, 0);
    }
    assert!(owner.get(id).unwrap().ready().is_ok());
    assert!(guest.get(id).unwrap().ready().is_ok());
    assert_eq!(
        owner.get(id).unwrap().comparison,
        guest.get(id).unwrap().comparison
    );
}
fn pair(root: &Path, s: &Server) -> (Client, Client, String) {
    let mut a = new(root, "a");
    let mut b = new(root, "b");
    let id = a.create("Личная переписка", "Анна", false, s).unwrap();
    invite(&mut a, &mut b, &id, "Денис", s);
    (a, b, id)
}
fn eid(n: u8) -> String {
    bytes(&[n; 16])
}
fn post(body: &str) -> Action {
    Action::Post {
        text: body.into(),
        reply: None,
        file: None,
    }
}
fn step(a: &mut Client, b: &mut Client, id: &str, s: &Server) {
    a.sync(id, s).unwrap();
    let r = b.sync(id, s).unwrap();
    assert_eq!(r.deferred, 0);
    b.sync(id, s).unwrap();
    a.sync(id, s).unwrap();
}

#[test]
fn retry_after_crashes_is_identical_and_delivery_is_atomic() {
    let dir = temp();
    let server = Server::default();
    let (mut a, mut b, id) = pair(&dir, &server);
    let view = a.view(&id, "").unwrap();
    a.vault.refuse_write = true;
    assert_eq!(a.act(&id, &eid(1), post(SENTINEL)), Err(Error::Storage));
    assert_eq!(a.view(&id, "").unwrap(), view);
    a.vault.refuse_write = false;
    a.act(&id, &eid(1), post(SENTINEL)).unwrap();
    let mine = a.data.device.clone();
    server.lost_upload.set(true);
    assert!(a.sync(&id, &server).unwrap().offline);
    let frame = server.uploads.borrow().last().unwrap().clone();
    assert_eq!(frame.size, 1024);
    let raw = canonical(&frame.ciphertext, 1024).unwrap();
    for needle in [
        SENTINEL.as_bytes(),
        &canonical(&id, 32).unwrap(),
        &canonical(&mine, 32).unwrap(),
    ] {
        assert!(!raw.windows(needle.len()).any(|v| v == needle));
    }
    drop(a);
    let mut a = open(&dir, "a");
    assert_eq!(a.sync(&id, &server).unwrap().sent, 1);
    assert_eq!(server.uploads.borrow().last().unwrap(), &frame);
    b.vault.refuse_write = true;
    assert!(matches!(b.sync(&id, &server), Err(Error::Storage)));
    assert!(b.get(&id).unwrap().messages.is_empty());
    b.vault.refuse_write = false;
    server.lost_erase.set(true);
    assert!(b.sync(&id, &server).unwrap().offline);
    drop(b);
    let mut b = open(&dir, "b");
    assert_eq!(b.sync(&id, &server).unwrap().retried, 1);
    assert_eq!(b.get(&id).unwrap().messages.len(), 1);
    assert_eq!(
        b.view(&id, "9345").unwrap()["messages"][0]["text"],
        SENTINEL
    );
    assert!(b.view(&id, "неизвестно").unwrap()["messages"]
        .as_array()
        .unwrap()
        .is_empty());
    a.sync(&id, &server).unwrap();
    assert_eq!(
        a.view(&id, "").unwrap()["messages"][0]["receipts"][&b.data.device],
        false
    );
    for account in ["a", "b"] {
        let data = std::fs::read(dir.join(digest(account.as_bytes())).join("current.bin")).unwrap();
        for needle in [SENTINEL, &id, &mine, PASSWORD] {
            assert!(!data.windows(needle.len()).any(|v| v == needle.as_bytes()));
        }
    }
}
#[test]
fn authored_actions_only_with_receipts_draft_and_delete() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    let draft = "только локально";
    let revision = a.draft(&id, draft, 0).unwrap();
    assert_eq!(a.draft(&id, "проигравшая запись", 0), Err(Error::Conflict));
    drop(a);
    let mut a = open(&dir, "a");
    assert_eq!(a.get(&id).unwrap().draft, draft);
    assert_eq!(a.get(&id).unwrap().draft_serial, revision);
    assert_eq!(a.sync(&id, &s).unwrap().sent, 0);
    a.act(&id, &eid(1), post("hello")).unwrap();
    step(&mut a, &mut b, &id, &s);
    assert!(a.get(&id).unwrap().draft.is_empty());
    assert_eq!(
        b.act(
            &id,
            &eid(2),
            Action::Edit {
                target: eid(1),
                text: "hijacked".into()
            }
        ),
        Err(Error::Denied)
    );
    assert_eq!(
        b.act(&id, &eid(3), Action::Delete { target: eid(1) }),
        Err(Error::Denied)
    );
    b.act(
        &id,
        &eid(4),
        Action::React {
            target: eid(1),
            emoji: Some("⭐".into()),
        },
    )
    .unwrap();
    b.act(&id, &eid(5), Action::Read { target: eid(1) })
        .unwrap();
    b.act(
        &id,
        &eid(6),
        Action::Post {
            text: "yes".into(),
            reply: Some(eid(1)),
            file: None,
        },
    )
    .unwrap();
    step(&mut b, &mut a, &id, &s);
    let messages = &a.view(&id, "").unwrap()["messages"];
    assert_eq!(messages[0]["reactions"][&b.data.device], "⭐");
    assert_eq!(messages[0]["receipts"][&b.data.device], true);
    assert_eq!(messages[1]["reply"], eid(1));
    a.act(
        &id,
        &eid(7),
        Action::Edit {
            target: eid(1),
            text: "corrected".into(),
        },
    )
    .unwrap();
    step(&mut a, &mut b, &id, &s);
    assert_eq!(b.get(&id).unwrap().messages[0].text, "corrected");
    a.act(&id, &eid(8), Action::Delete { target: eid(1) })
        .unwrap();
    step(&mut a, &mut b, &id, &s);
    let m = &b.get(&id).unwrap().messages[0];
    assert!(m.deleted && m.text.is_empty());
}
#[test]
fn third_device_changes_require_comparison_and_revocation_blocks_future_data() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    a.act(&id, &eid(1), post("before")).unwrap();
    step(&mut a, &mut b, &id, &s);
    let before = b.get(&id).unwrap().comparison.clone();
    let mut c = new(&dir, "c");
    invite(&mut a, &mut c, &id, "Планшет", &s);
    assert!(c.get(&id).unwrap().messages.is_empty());
    b.sync(&id, &s).unwrap();
    assert_eq!(
        b.act(&id, &eid(2), post("untrusted")),
        Err(Error::Unverified)
    );
    assert_eq!(b.verify(&id, &before), Err(Error::Unverified));
    b.verify(&id, &a.get(&id).unwrap().comparison).unwrap();
    assert_eq!(c.rotate(&id), Err(Error::Denied));
    a.act(&id, &eid(2), post("together")).unwrap();
    step(&mut a, &mut b, &id, &s);
    step(&mut a, &mut c, &id, &s);
    assert_eq!(c.get(&id).unwrap().messages.len(), 1);
    assert_eq!(b.get(&id).unwrap().messages.len(), 2);
    a.revoke(&id, &c.data.device).unwrap();
    a.sync(&id, &s).unwrap();
    b.sync(&id, &s).unwrap();
    c.sync(&id, &s).unwrap();
    assert!(c.get(&id).unwrap().removed);
    assert_eq!(c.act(&id, &eid(3), post("no")), Err(Error::Denied));
    b.verify(&id, &a.get(&id).unwrap().comparison).unwrap();
    a.act(&id, &eid(3), post("after")).unwrap();
    step(&mut a, &mut b, &id, &s);
    assert_eq!(b.get(&id).unwrap().messages.last().unwrap().text, "after");
    assert_eq!(c.get(&id).unwrap().messages.len(), 1);
    a.rotate(&id).unwrap();
    step(&mut a, &mut b, &id, &s);
    assert!(!b.get(&id).unwrap().verified);
    assert_eq!(
        a.get(&id).unwrap().comparison,
        b.get(&id).unwrap().comparison
    );
}
#[test]
fn vault_never_opens_wrong_key_or_corrupt_state_and_refuses_parallel_writer() {
    let root = temp();
    let a = new(&root, "account");
    assert!(matches!(
        Client::unlock(&root, "account", PASSWORD, false),
        Err(Error::Busy)
    ));
    drop(a);
    assert!(matches!(
        Client::unlock(&root, "account", "wrong password for device", false),
        Err(Error::Locked)
    ));
    assert!(matches!(
        Client::unlock(&root, "account", PASSWORD, true),
        Err(Error::Exists)
    ));
    let path = root.join(digest(b"account")).join("current.bin");
    let mut data = std::fs::read(&path).unwrap();
    data[50] ^= 1;
    std::fs::write(&path, data).unwrap();
    assert!(matches!(
        Client::unlock(&root, "account", PASSWORD, false),
        Err(Error::Locked)
    ));
    assert!(matches!(
        Client::unlock(&root, "other", PASSWORD, false),
        Err(Error::Missing)
    ));
}

#[test]
fn files_verify_individual_parts_and_survive_reorder_and_partial_restart() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    let photo = vec![17; 410_000];
    let preview = b"\x89PNG\r\n\x1a\nfixture";
    let file = Upload {
        name: "Личное фото.png".into(),
        data: bytes(&photo),
        preview: Some(bytes(preview)),
    };
    a.act(
        &id,
        &eid(1),
        Action::Post {
            text: "".into(),
            reply: None,
            file: Some(file),
        },
    )
    .unwrap();
    assert_eq!(a.file(&id, &eid(1), false).unwrap()["data"], bytes(&photo));
    let frames = &a.get(&id).unwrap().outbox;
    assert_eq!(frames.len(), 5);
    let route = &b.get(&id).unwrap().inbox.route;
    let (tag, chunk) = route.unwrap(&frames[2].frame).unwrap();
    assert_eq!(tag, 1);
    assert!(!chunk.windows(256).any(|buf| buf == &photo[..256]));
    let mut copy = chunk.to_vec();
    copy[43] ^= 1;
    let forgery = route.wrap(1, &copy).unwrap();
    let data = &frames[2].frame;
    let mut changed = data.clone();
    changed.id = eid(93);
    assert!(route.unwrap(&changed).is_err());
    assert!(a.get(&id).unwrap().inbox.route.unwrap(data).is_err());
    assert_eq!(a.sync(&id, &s).unwrap().sent, 5);
    let inbox = b.get(&id).unwrap().inbox.route.id.clone();
    let last = {
        let mut boxes = s.inboxes.borrow_mut();
        let frames = &mut boxes.get_mut(&inbox).unwrap().frames;
        let last = frames.pop().unwrap();
        let first = frames[0].1.clone();
        frames[0].1 = frames[3].1.clone();
        frames[3].1 = first;
        last
    };
    assert_eq!(b.sync(&id, &s).unwrap().deferred, 3);
    drop(b);
    let mut b = open(&dir, "b");
    assert_eq!(b.sync(&id, &s).unwrap().deferred, 0);
    assert_eq!(b.file(&id, &eid(1), true).unwrap()["data"], bytes(preview));
    assert_eq!(b.file(&id, &eid(1), false), Err(Error::Waiting));
    {
        let mut boxes = s.inboxes.borrow_mut();
        let frames = &mut boxes.get_mut(&inbox).unwrap().frames;
        frames.push((last.0, forgery));
        frames.push((last.0 + 1, last.1));
    }
    let r = b.sync(&id, &s).unwrap();
    assert_eq!((r.deferred, r.applied), (1, 1));
    assert_eq!(b.file(&id, &eid(1), false).unwrap()["data"], bytes(&photo));
    let backup = b.backup(&id, PASSWORD, true).unwrap();
    let mut fresh = new(&dir, "new_device");
    let archive = fresh.restore(&backup, PASSWORD).unwrap();
    assert_eq!(
        fresh.archive_file(&archive, 0).unwrap()["data"],
        bytes(&photo)
    );
    assert!(fresh.data.rooms.is_empty());
}
#[test]
fn history_recovery_is_authenticated_and_read_only_and_never_restores_a_sender() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    a.act(&id, &eid(1), post(SENTINEL)).unwrap();
    step(&mut a, &mut b, &id, &s);
    let backup = a.backup(&id, PASSWORD, false).unwrap();
    let mut other = new(&dir, "fresh");
    let raw = decode(&backup, 65536).unwrap();
    assert!(!raw
        .windows(SENTINEL.len())
        .any(|v| v == SENTINEL.as_bytes()));
    let decrypted = vault::restore(PASSWORD, &raw).unwrap();
    let history = String::from_utf8(decrypted.to_vec()).unwrap();
    for needle in [
        &id,
        &a.data.device,
        &a.get(&id).unwrap().inbox.read,
        &a.data.snapshot,
    ] {
        assert!(!history.contains(needle))
    }
    assert_eq!(
        other.restore(&backup, "an incorrect archive secret"),
        Err(Error::Locked)
    );
    let mut changed = raw;
    changed[82] ^= 1;
    assert_eq!(
        other.restore(&bytes(&changed), PASSWORD),
        Err(Error::Locked)
    );
    let key = other.restore(&backup, PASSWORD).unwrap();
    assert_eq!(other.restore(&backup, PASSWORD), Err(Error::Exists));
    assert_eq!(
        other.archive(&key, "9345").unwrap()["rows"][0]["text"],
        SENTINEL
    );
    assert!(other.data.rooms.is_empty());
    assert_eq!(other.act(&key, &eid(3), post("no")), Err(Error::Missing));
    let row = ImportRow {
        name: "Имя".into(),
        text: "Из старого чата".into(),
        time: now(),
        attachment: None,
    };
    assert_eq!(
        other.import_selected("Чат", vec![row.clone()], false),
        Err(Error::Denied)
    );
    let history = other.import_selected("Чат", vec![row], true).unwrap();
    assert_eq!(
        other.archive(&history, "").unwrap()["summary"]["source"],
        "ordinary"
    );
    other.delete_archive(&history).unwrap();
    assert_eq!(other.archive(&history, ""), Err(Error::Missing));
}
#[test]
fn private_device_drafts_require_opt_in_and_do_not_go_to_chat_peers() {
    let dir = temp();
    let s = Server::default();
    let (mut a, b, id) = pair(&dir, &s);
    let mut other = new(&dir, "my_phone");
    let own = a.create("Мои устройства", "Ноутбук", true, &s).unwrap();
    invite(&mut a, &mut other, &own, "Мой телефон", &s);
    a.draft(&id, SENTINEL, 0).unwrap();
    assert_eq!(a.share_draft(&id, &own, false), Err(Error::Denied));
    assert_eq!(a.share_draft(&own, &id, true), Err(Error::Denied));
    a.share_draft(&id, &own, true).unwrap();
    step(&mut a, &mut other, &own, &s);
    assert_eq!(
        other
            .get(&own)
            .unwrap()
            .linked
            .values()
            .next()
            .unwrap()
            .text,
        SENTINEL
    );
    assert!(b.get(&id).unwrap().draft.is_empty());
    assert!(s
        .inboxes
        .borrow()
        .get(&b.get(&id).unwrap().inbox.route.id)
        .unwrap()
        .frames
        .is_empty());
}
#[test]
fn opaque_invalid_input_never_mutates_another_room() {
    let root = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&root, &s);
    let other = b.create("Другая комната", "Я", false, &s).unwrap();
    let before = b.view(&other, "").unwrap();
    a.act(&id, &eid(1), post(SENTINEL)).unwrap();
    let frame = a.get(&id).unwrap().outbox[0].frame.clone();
    let route = &b.get(&id).unwrap().inbox.route;
    let mut raw = canonical(&frame.ciphertext, frame.size).unwrap();
    for i in 0..raw.len() {
        raw[i] ^= 1;
        assert!(route
            .unwrap(&Envelope {
                ciphertext: bytes(&raw),
                ..frame.clone()
            })
            .is_err());
        raw[i] ^= 1;
    }
    for i in 0..32 {
        let bad = route.wrap(0, &vec![i; usize::from(i) + 1]).unwrap();
        s.inboxes
            .borrow_mut()
            .get_mut(&route.id)
            .unwrap()
            .frames
            .push((s.next.get() + 1, bad));
        s.next.set(s.next.get() + 1);
    }
    a.sync(&id, &s).unwrap();
    assert!(b.sync(&id, &s).unwrap().more);
    assert_eq!(b.sync(&id, &s).unwrap().applied, 1);
    assert_eq!(b.view(&other, "").unwrap(), before);
    assert_eq!(b.get(&id).unwrap().messages.len(), 1);
}

#[test]
fn missing_epoch_is_deferred_across_restart_and_requires_a_fresh_comparison() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    let initial = b.get(&id).unwrap().comparison.clone();
    let mailbox = b.get(&id).unwrap().inbox.route.clone();
    a.rotate(&id).unwrap();
    a.act(&id, &eid(30), post(SENTINEL)).unwrap();
    assert_eq!(a.sync(&id, &s).unwrap().sent, 3);
    // The relay delays the commit. It has already acknowledged the delivery
    // to the owner, who no longer has those entries in the local outbox.
    let delayed = s
        .inboxes
        .borrow_mut()
        .get_mut(&mailbox.id)
        .unwrap()
        .frames
        .remove(0)
        .1;
    let pending = b.sync(&id, &s).unwrap();
    assert_eq!((pending.applied, pending.deferred), (0, 2));
    assert!(b.get(&id).unwrap().messages.is_empty());
    let latest = a.get(&id).unwrap().comparison.clone();
    assert_eq!(b.verify(&id, &latest), Err(Error::Unverified));
    drop(b);
    let mut b = open(&dir, "b");
    assert_eq!(b.sync(&id, &s).unwrap().deferred, 2);
    let write = s.inboxes.borrow()[&mailbox.id].write.clone();
    s.upload(&mailbox.id, &write, &delayed).unwrap();
    assert_eq!(b.sync(&id, &s).unwrap().applied, 1);
    assert_eq!(b.sync(&id, &s).unwrap().deferred, 1);
    assert!(!b.get(&id).unwrap().verified);
    assert!(b.get(&id).unwrap().messages.is_empty());
    assert_eq!(b.verify(&id, &initial), Err(Error::Unverified));
    b.verify(&id, &latest).unwrap();
    s.lost_erase.set(true);
    assert!(b.sync(&id, &s).unwrap().offline);
    drop(b);
    let mut b = open(&dir, "b");
    assert_eq!(b.sync(&id, &s).unwrap().retried, 1);
    assert_eq!(b.get(&id).unwrap().messages.len(), 1);
    assert_eq!(b.get(&id).unwrap().messages[0].text, SENTINEL);
    assert!(s.inboxes.borrow()[&mailbox.id].frames.is_empty());
}

#[test]
fn a_blocked_device_with_a_long_queue_cannot_starve_a_different_recipient() {
    let dir = temp();
    let s = Server::default();
    let (mut a, b, id) = pair(&dir, &s);
    let mut c = new(&dir, "c");
    invite(&mut a, &mut c, &id, "Ещё одно устройство", &s);
    let unavailable = b.get(&id).unwrap().inbox.route.id.clone();
    let available = c.get(&id).unwrap().inbox.route.id.clone();
    let held = s.inboxes.borrow_mut().remove(&unavailable).unwrap();
    for i in 1..=66 {
        a.act(&id, &eid(i), post(&format!("delayed {i}"))).unwrap();
        let report = a.sync(&id, &s).unwrap();
        assert!(report.offline && report.more && report.recipient_unavailable);
        assert_eq!(
            report.sent, 1,
            "missing delivery to the online recipient at {i}"
        );
    }
    assert_eq!(s.inboxes.borrow()[&available].frames.len(), 66);
    assert_eq!(a.get(&id).unwrap().outbox.len(), 66);
    s.inboxes.borrow_mut().insert(unavailable, held);
    assert_eq!(a.sync(&id, &s).unwrap().sent, 64);
    assert_eq!(a.sync(&id, &s).unwrap().sent, 2);
    assert!(a.get(&id).unwrap().outbox.is_empty());
}

#[test]
fn secondary_rooms_progress_in_turn_without_implicit_read_or_active_room_changes() {
    let dir = temp();
    let server = Server::default();
    let (mut a, mut b, active) = pair(&dir, &server);
    let mut cursor = None;
    assert!(b
        .sync_next(&server, Some(&active), &mut cursor)
        .unwrap()
        .is_none());
    assert!(b.sync_next(&server, Some("missing"), &mut cursor).is_err());
    assert!(cursor.is_none());
    let first = a.create("Планы", "Анна", false, &server).unwrap();
    invite(&mut a, &mut b, &first, "Денис", &server);
    let other = a.create("Поездка", "Анна", false, &server).unwrap();
    invite(&mut a, &mut b, &other, "Денис", &server);
    let view = b.view(&active, "").unwrap();
    a.act(&active, &eid(1), post("Открытый диалог")).unwrap();
    a.act(&other, &eid(2), post("Билеты")).unwrap();
    for n in 3..=14 {
        a.act(&first, &eid(n), post("План")).unwrap();
    }
    for id in [&active, &first, &other] {
        a.sync(id, &server).unwrap();
    }
    server.offline.set(true);
    assert!(
        b.sync_next(&server, Some(&active), &mut cursor)
            .unwrap()
            .unwrap()
            .offline
    );
    let offline_room = cursor.clone();
    server.offline.set(false);
    let report = b
        .sync_next(&server, Some(&active), &mut cursor)
        .unwrap()
        .unwrap();
    assert_ne!(offline_room, cursor);
    assert!(report.applied > 0);
    assert!(report.applied <= 4);
    for _ in 0..13 {
        let batch = b
            .sync_next(&server, Some(&active), &mut cursor)
            .unwrap()
            .unwrap();
        assert!(batch.applied <= 4 && batch.sent <= 3);
        assert!(!batch.offline);
    }
    assert_eq!(view, b.view(&active, "").unwrap());
    assert_eq!(b.get(&first).unwrap().messages.len(), 12);
    assert_eq!(b.get(&other).unwrap().messages.len(), 1);
    assert_eq!(b.sync(&active, &server).unwrap().applied, 1);
    a.sync(&other, &server).unwrap();
    assert_eq!(
        a.view(&other, "").unwrap()["messages"][0]["receipts"][&b.data.device],
        false
    );
    a.revoke(&other, &b.data.device).unwrap();
    a.sync(&other, &server).unwrap();
    for _ in 0..2 {
        b.sync_next(&server, Some(&active), &mut cursor).unwrap();
    }
    assert!(b.get(&other).unwrap().removed);
    for _ in 0..3 {
        b.sync_next(&server, Some(&active), &mut cursor).unwrap();
        assert_eq!(cursor.as_ref(), Some(&first));
    }
}

#[test]
fn secondary_delivery_rotates_past_three_unavailable_recipients_and_preserves_fifo() {
    let dir = temp();
    let s = Server::default();
    let (mut a, b, room) = pair(&dir, &s);
    let mut peers = vec![b];
    for (account, label) in [("c", "Вера"), ("d", "Роман"), ("e", "Олег")] {
        let mut guest = new(&dir, account);
        invite(&mut a, &mut guest, &room, label, &s);
        peers.push(guest);
    }
    peers.sort_by_key(|peer| peer.data.device.clone());
    let route = |index: usize| peers[index].get(&room).unwrap().inbox.route.id.clone();
    let last = route(3);
    let count = s.inboxes.borrow()[&last].frames.len();
    let held = (0..3)
        .map(|i| {
            let address = route(i);
            let mailbox = s.inboxes.borrow_mut().remove(&address).unwrap();
            (address, mailbox)
        })
        .collect::<Vec<_>>();
    a.act(&room, &eid(33), post("Один")).unwrap();
    a.act(&room, &eid(34), post("Два")).unwrap();
    let order: Vec<_> = a
        .get(&room)
        .unwrap()
        .outbox
        .iter()
        .filter(|p| p.route.id == last)
        .map(|p| p.frame.id.clone())
        .collect();
    let mut next = None;
    let first = a.sync_next(&s, None, &mut next).unwrap().unwrap();
    assert!(first.recipient_unavailable && first.more && first.sent == 0);
    let second = a.sync_next(&s, None, &mut next).unwrap().unwrap();
    assert_eq!(second.sent, 1);
    a.sync_next(&s, None, &mut next).unwrap();
    let delivered: Vec<_> = s.inboxes.borrow()[&last]
        .frames
        .iter()
        .skip(count)
        .map(|(_, v)| v.id.clone())
        .collect();
    assert_eq!(delivered, order);
    assert_eq!(delivered.len(), 2);
    s.inboxes.borrow_mut().extend(held);
    a.sync(&room, &s).unwrap();
    assert!(a.get(&room).unwrap().outbox.is_empty());
}

#[test]
fn unavailable_inbox_does_not_destroy_history_or_report_a_network_loss_as_expiry() {
    let dir = temp();
    let server = Server::default();
    let (mut a, mut b, room) = pair(&dir, &server);
    a.act(&room, &eid(1), post(SENTINEL)).unwrap();
    step(&mut a, &mut b, &room, &server);
    server.full.set(true);
    a.act(&room, &eid(2), post("Повтор после паузы")).unwrap();
    let full = a.sync(&room, &server).unwrap();
    assert!(full.queue_full && full.more && !full.inbox_unavailable && !full.recipient_unavailable);
    assert_eq!(a.get(&room).unwrap().outbox.len(), 1);
    server.full.set(false);
    step(&mut a, &mut b, &room, &server);
    let before = b.view(&room, "").unwrap();
    assert_eq!(before["messages"].as_array().unwrap().len(), 2);
    let address = b.get(&room).unwrap().inbox.route.id.clone();
    let held = server.inboxes.borrow_mut().remove(&address).unwrap();
    let missing = b.sync(&room, &server).unwrap();
    assert!(missing.inbox_unavailable && !missing.recipient_unavailable && !missing.queue_full);
    server.offline.set(true);
    let offline = b.sync(&room, &server).unwrap();
    assert!(offline.offline && !offline.inbox_unavailable);
    server.inboxes.borrow_mut().insert(address, held);
    server.offline.set(false);
    assert!(!b.sync(&room, &server).unwrap().offline);
    assert_eq!(before, b.view(&room, "").unwrap());
}

#[test]
fn redeliver_membership_recovers_lost_changes_after_restart_without_resending_a_post() {
    let dir = temp();
    let s = Server::default();
    let (mut a, mut b, id) = pair(&dir, &s);
    let before = b.get(&id).unwrap().comparison.clone();
    let peer = b.data.device.clone();
    let mailbox = b.get(&id).unwrap().inbox.route.id.clone();
    let mut lost = vec![];
    for _ in 0..3 {
        a.rotate(&id).unwrap();
        assert_eq!(a.sync(&id, &s).unwrap().sent, 2);
        let mut boxes = s.inboxes.borrow_mut();
        let frames = &mut boxes.get_mut(&mailbox).unwrap().frames;
        lost.extend(frames.drain(..).map(|(_, frame)| frame));
    }
    a.act(&id, &eid(40), post(SENTINEL)).unwrap();
    assert_eq!(a.sync(&id, &s).unwrap().sent, 1);
    assert_eq!(b.sync(&id, &s).unwrap().deferred, 1);
    let latest = a.get(&id).unwrap().comparison.clone();
    drop(a);
    drop(b);
    let mut a = open(&dir, "a");
    let mut b = open(&dir, "b");
    assert_eq!(
        b.redeliver_membership(&id, &a.data.device),
        Err(Error::Denied)
    );
    assert_eq!(a.redeliver_membership(&id, &peer), Ok(7)); // first roster and three changes
    assert_eq!(a.redeliver_membership(&id, &peer), Err(Error::Denied));
    let repeated = a
        .get(&id)
        .unwrap()
        .outbox
        .iter()
        .skip(1)
        .map(|p| p.frame.clone())
        .collect::<Vec<_>>();
    assert_eq!(repeated, lost);
    assert_eq!(a.sync(&id, &s).unwrap().sent, 7);
    for _ in 0..3 {
        b.sync(&id, &s).unwrap();
    }
    assert!(!b.get(&id).unwrap().verified);
    assert!(b.get(&id).unwrap().messages.is_empty());
    assert_eq!(b.verify(&id, &before), Err(Error::Unverified));
    b.verify(&id, &latest).unwrap();
    assert_eq!(b.sync(&id, &s).unwrap().applied, 1);
    assert_eq!(b.get(&id).unwrap().messages[0].text, SENTINEL);
    a.redeliver_membership(&id, &peer).unwrap();
    a.sync(&id, &s).unwrap();
    assert_eq!(b.sync(&id, &s).unwrap().retried, 7);
    assert_eq!(b.get(&id).unwrap().messages.len(), 1);
    assert!(b.get(&id).unwrap().verified);
    a.revoke(&id, &peer).unwrap();
    assert!(a.get(&id).unwrap().controls.is_empty());
    assert_eq!(a.redeliver_membership(&id, &peer), Err(Error::Denied));
}

#[test]
fn redeliver_membership_restores_initial_binding_only_while_waiting() {
    let dir = temp();
    let s = Server::default();
    let mut a = new(&dir, "a");
    let mut b = new(&dir, "b");
    let id = a.create("Новый чат", "А", false, &s).unwrap();
    let request = b.offer(false).unwrap();
    let invitation = a
        .invite(&id, &request.packet, &request.comparison, "Б")
        .unwrap();
    b.join(&invitation.packet, &invitation.comparison, false, &s)
        .unwrap();
    let owner = a.data.device.clone();
    let mailbox = a.get(&id).unwrap().inbox.route.id.clone();
    assert_eq!(b.redeliver_membership(&id, &owner), Err(Error::Denied)); // still queued
    assert_eq!(b.sync(&id, &s).unwrap().sent, 1);
    s.inboxes
        .borrow_mut()
        .get_mut(&mailbox)
        .unwrap()
        .frames
        .clear();
    assert!(a.get(&id).unwrap().waiting);
    assert_eq!(b.redeliver_membership(&id, &owner), Ok(1));
    b.sync(&id, &s).unwrap();
    a.sync(&id, &s).unwrap();
    a.sync(&id, &s).unwrap();
    b.sync(&id, &s).unwrap();
    assert!(b.get(&id).unwrap().ready().is_ok());
    assert!(b.get(&id).unwrap().controls.is_empty());
    assert_eq!(b.redeliver_membership(&id, &owner), Err(Error::Denied));
}

#[test]
fn redeliver_membership_has_bounded_retention_and_old_vaults_default_to_empty() {
    let dir = temp();
    let s = Server::default();
    let (mut a, b, id) = pair(&dir, &s);
    for _ in 0..9 {
        a.rotate(&id).unwrap();
        a.sync(&id, &s).unwrap();
    }
    assert_eq!(a.get(&id).unwrap().controls.len(), 16);
    let mut old = serde_json::to_value(a.get(&id).unwrap()).unwrap();
    old.as_object_mut().unwrap().remove("controls");
    let legacy: Room = serde_json::from_value(old).unwrap();
    assert!(legacy.controls.is_empty());
    let room = a.data.rooms.get_mut(&id).unwrap();
    room.trim_controls(now() + 46 * 24 * 60 * 60);
    assert_eq!(
        a.redeliver_membership(&id, &b.data.device),
        Err(Error::Denied)
    );
}
