//! Read-only history. Neither recovery nor migration can advance or overwrite
//! a live room. No signing keys, mailboxes, current epochs or pending sends.
use super::*;
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportRow {
    pub name: String,
    pub text: String,
    pub time: u64,
    #[serde(default)]
    pub attachment: Option<CopyFile>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CopyFile {
    pub name: String,
    pub data: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    version: u8,
    title: String,
    rows: Vec<ImportRow>,
}
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Archive {
    id: String,
    source: String,
    saved_at: u64,
    data: History,
}
impl Archive {
    pub(super) fn summary(&self) -> Value {
        json!({"id":self.id,"source":self.source,"title":self.data.title,"count":self.data.rows.len(),"time":self.saved_at})
    }
}
impl Client {
    pub fn backup(&self, room: &str, password: &str, include_files: bool) -> Result<String> {
        let r = self.get(room)?;
        let mut rows = Vec::new();
        for m in r.messages.iter().filter(|m| !m.deleted) {
            let name = r
                .contacts
                .get(&m.author)
                .map(|c| c.label.clone())
                .unwrap_or_else(|| m.author.clone());
            let attachment = if include_files && m.has_file() {
                let v = self.file(room, &m.id, false)?;
                Some(serde_json::from_value(v).map_err(|_| Error::Invalid)?)
            } else {
                None
            };
            let body = if !include_files && m.has_file() {
                format!("{} [вложение не включено]", m.text)
            } else {
                m.text.clone()
            };
            rows.push(ImportRow {
                name,
                text: body,
                time: m.time,
                attachment,
            })
        }
        let raw = Zeroizing::new(
            serde_json::to_vec(&History {
                version: 1,
                title: r.title.clone(),
                rows,
            })
            .map_err(|_| Error::Invalid)?,
        );
        Ok(bytes(&vault::backup(password, &raw)?))
    }
    fn import(&mut self, history: History, source: &str) -> Result<String> {
        label(&history.title)?;
        if history.version != 1 || history.rows.is_empty() || history.rows.len() > 20000 {
            return Err(Error::Invalid);
        }
        for row in &history.rows {
            label(&row.name)?;
            if row.text.chars().count() > 12050
                || row.text.contains('\0')
                || row.time > 253402300799
            {
                return Err(Error::Invalid);
            }
            if let Some(file) = &row.attachment {
                label(&file.name)?;
                if file.name.contains(['\\', '/']) || matches!(file.name.as_str(), "." | "..") {
                    return Err(Error::Invalid);
                }
                let _ = Zeroizing::new(decode(&file.data, 4 * 1024 * 1024)?);
            }
        }
        let id = digest(&Zeroizing::new(
            serde_json::to_vec(&history).map_err(|_| Error::Invalid)?,
        ));
        self.transact(|data, _| {
            if data.archives.iter().any(|a| a.id == id) {
                return Err(Error::Exists);
            }
            if data.archives.len() >= 128 {
                return Err(Error::Limit);
            }
            data.archives.push(Archive {
                id: id.clone(),
                source: source.into(),
                saved_at: now(),
                data: history,
            });
            Ok(id)
        })
    }
    pub fn restore(&mut self, encrypted: &str, password: &str) -> Result<String> {
        let plain = vault::restore(password, &decode(encrypted, 64 * 1024 * 1024)?)?;
        self.import(
            serde_json::from_slice(&plain).map_err(|_| Error::Invalid)?,
            "backup",
        )
    }
    pub fn import_selected(
        &mut self,
        title: &str,
        rows: Vec<ImportRow>,
        consent: bool,
    ) -> Result<String> {
        if !consent || rows.iter().any(|r| r.attachment.is_some()) {
            return Err(Error::Denied);
        }
        self.import(
            History {
                version: 1,
                title: title.into(),
                rows,
            },
            "ordinary",
        )
    }
    pub fn archive(&self, id: &str, query: &str) -> Result<Value> {
        self.ensure()?;
        let archive = self
            .data
            .archives
            .iter()
            .find(|a| a.id == id)
            .ok_or(Error::Missing)?;
        if query.len() > 512 {
            return Err(Error::Limit);
        }
        let needle = query.to_lowercase();
        let rows=archive.data.rows.iter().enumerate().filter(|(_,r)|needle.is_empty()||r.text.to_lowercase().contains(&needle))
            .map(|(i,r)|json!({"index":i,"name":r.name,"time":r.time,"text":r.text,"file":r.attachment.as_ref().map(|a|&a.name)})).collect::<Vec<_>>();
        Ok(json!({"summary":archive.summary(),"rows":rows}))
    }
    pub fn archive_file(&self, id: &str, index: usize) -> Result<Value> {
        self.ensure()?;
        let file = self
            .data
            .archives
            .iter()
            .find(|a| a.id == id)
            .and_then(|a| a.data.rows.get(index))
            .and_then(|row| row.attachment.as_ref())
            .ok_or(Error::Missing)?;
        serde_json::to_value(file).map_err(|_| Error::Invalid)
    }
    pub fn delete_archive(&mut self, id: &str) -> Result<()> {
        self.transact(|data, _| {
            let pos = data
                .archives
                .iter()
                .position(|a| a.id == id)
                .ok_or(Error::Missing)?;
            data.archives.remove(pos);
            Ok(())
        })
    }
}
