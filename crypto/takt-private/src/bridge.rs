//! The UI cannot supply keys, authors, routes, a relay URL, serialized state
//! or a room epoch. Every command after unlock belongs to exactly one session.
use super::*;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    account: String,
    #[serde(default)]
    session: String,
    command: Command,
}
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    Unlock {
        passphrase: String,
        create: bool,
    },
    Lock,
    List,
    Offer {
        personal: bool,
    },
    CancelOffer {
        packet: String,
    },
    Create {
        title: String,
        alias: String,
        personal: bool,
    },
    Invite {
        room: String,
        packet: String,
        code: String,
        alias: String,
    },
    Join {
        packet: String,
        code: String,
        personal: bool,
    },
    Verify {
        room: String,
        code: String,
    },
    Rotate {
        room: String,
    },
    RedeliverMembership {
        room: String,
        device: String,
    },
    Revoke {
        room: String,
        device: String,
    },
    View {
        room: String,
        #[serde(default)]
        query: String,
    },
    Sync {
        room: String,
    },
    SyncNext {
        excluding: Option<String>,
    },
    Act {
        room: String,
        id: String,
        action: Action,
    },
    File {
        room: String,
        id: String,
        preview: bool,
    },
    Draft {
        room: String,
        text: String,
        base: u64,
    },
    ShareDraft {
        source: String,
        link: String,
        consent: bool,
    },
    Backup {
        room: String,
        passphrase: String,
        include_files: bool,
    },
    Restore {
        data: String,
        passphrase: String,
    },
    Import {
        title: String,
        rows: Vec<ImportRow>,
        consent: bool,
    },
    Archive {
        id: String,
        #[serde(default)]
        query: String,
    },
    ArchiveFile {
        id: String,
        index: usize,
    },
    DeleteArchive {
        id: String,
    },
}
struct Session {
    account: String,
    token: Zeroizing<String>,
    last: Instant,
    secondary_cursor: Option<String>,
    client: Client,
}
#[derive(Default)]
pub struct Bridge(Option<Session>);
impl Bridge {
    pub fn lock(&mut self) {
        self.0 = None;
    }
    pub fn expire(&mut self) {
        if self
            .0
            .as_ref()
            .is_some_and(|s| s.last.elapsed() >= Duration::from_secs(300))
        {
            self.lock()
        }
    }
    pub fn run(&mut self, root: &Path, relay: &dyn Relay, request: Request) -> Result<Value> {
        self.expire();
        let Request {
            account,
            session,
            command,
        } = request;
        if let Command::Unlock { passphrase, create } = command {
            self.lock();
            let client = Client::unlock(root, &account, &Zeroizing::new(passphrase), create)?;
            let token = Zeroizing::new(bytes(&random::<32>()?));
            let result = json!({"session":*token,"data":client.list()?});
            self.0 = Some(Session {
                account,
                token,
                client,
                last: Instant::now(),
                secondary_cursor: None,
            });
            return Ok(result);
        }
        let active = self
            .0
            .as_mut()
            .filter(|v| v.account == account && *v.token == session)
            .ok_or(Error::Locked)?;
        if !matches!(
            command,
            Command::Sync { .. }
                | Command::SyncNext { .. }
                | Command::List
                | Command::View { .. }
                | Command::File { preview: true, .. }
        ) {
            active.last = Instant::now()
        }
        let c = &mut active.client;
        use Command::*;
        let output = match command {
            Unlock { .. } => return Err(Error::Denied),
            Lock => {
                self.lock();
                Value::Null
            }
            List => c.list()?,
            Offer { personal } => json!(c.offer(personal)?),
            CancelOffer { packet } => json!(c.cancel_offer(&packet)?),
            Create {
                title,
                alias,
                personal,
            } => json!(c.create(&title, &alias, personal, relay)?),
            Invite {
                room,
                packet,
                code,
                alias,
            } => json!(c.invite(&room, &packet, &code, &alias)?),
            Join {
                packet,
                code,
                personal,
            } => json!(c.join(&packet, &code, personal, relay)?),
            Verify { room, code } => json!(c.verify(&room, &code)?),
            Rotate { room } => json!(c.rotate(&room)?),
            RedeliverMembership { room, device } => json!(c.redeliver_membership(&room, &device)?),
            Revoke { room, device } => json!(c.revoke(&room, &device)?),
            View { room, query } => c.view(&room, &query)?,
            Sync { room } => json!(c.sync(&room, relay)?),
            SyncNext { excluding } => {
                json!(c.sync_next(relay, excluding.as_deref(), &mut active.secondary_cursor)?)
            }
            Act { room, id, action } => json!(c.act(&room, &id, action)?),
            File { room, id, preview } => c.file(&room, &id, preview)?,
            Draft { room, text, base } => json!(c.draft(&room, &text, base)?),
            ShareDraft {
                source,
                link,
                consent,
            } => json!(c.share_draft(&source, &link, consent)?),
            Backup {
                room,
                passphrase,
                include_files,
            } => json!(c.backup(&room, &Zeroizing::new(passphrase), include_files)?),
            Restore { data, passphrase } => json!(c.restore(&data, &Zeroizing::new(passphrase))?),
            Import {
                title,
                rows,
                consent,
            } => json!(c.import_selected(&title, rows, consent)?),
            Archive { id, query } => c.archive(&id, &query)?,
            ArchiveFile { id, index } => c.archive_file(&id, index)?,
            DeleteArchive { id } => json!(c.delete_archive(&id)?),
        };
        Ok(output)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automatic_delivery_does_not_renew_an_unlocked_session() {
        let root = crate::tests::temp();
        let relay = crate::tests::Server::default();
        let mut bridge = Bridge::default();
        let request = |token: &str, command: Value| {
            serde_json::from_value(json!({"account":"test","session":token,"command":command}))
                .unwrap()
        };
        let result = bridge
            .run(
                &root,
                &relay,
                request(
                    "",
                    json!({
                        "op":"unlock","create":true,"passphrase":"isolated test only passphrase"
                    }),
                ),
            )
            .unwrap();
        let token = result["session"].as_str().unwrap();
        let command = || request(token, json!({"op":"sync_next"}));
        let initial = bridge.0.as_ref().unwrap().last;
        assert_eq!(bridge.run(&root, &relay, command()).unwrap(), Value::Null);
        assert_eq!(initial, bridge.0.as_ref().unwrap().last);
        bridge.0.as_mut().unwrap().last = Instant::now() - Duration::from_secs(301);
        assert_eq!(bridge.run(&root, &relay, command()), Err(Error::Locked));
        assert!(bridge.0.is_none());
    }

    #[test]
    fn command_schema_does_not_accept_keys_untrusted_routes_or_raw_history() {
        for command in [
            json!({"op":"invite","packet":"A","room":"A","code":"A","alias":"A","route":"https://example.org"}),
            json!({"op":"unlock","create":true,"passphrase":"a","snapshot":[]}),
            json!({"op":"view","room":"b","keys":true}),
            json!({"op":"sync_next","mailbox":"bad"}),
            json!({"op":"import","title":"a","rows":[]}),
            json!({"op":"encrypt","raw":true}),
        ] {
            assert!(
                serde_json::from_value::<Request>(json!({"account":"test","command":command}))
                    .is_err()
            );
        }
    }
}
