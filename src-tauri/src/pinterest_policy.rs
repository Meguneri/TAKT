//! Rules independent of WebKit so they can also be tested with rustc on Linux.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Owner {
    user_id: u64,
    generation: u64,
}

impl Owner {
    pub fn checked(user_id: u64, generation: u64) -> Result<Self, String> {
        const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
        if user_id == 0 || user_id > MAX_SAFE_INTEGER || generation > MAX_SAFE_INTEGER {
            return Err("Недоступно без входа в Такт".into());
        }
        Ok(Self { user_id, generation })
    }

    pub fn store_id(self) -> [u8; 16] {
        // A new UUID namespace deliberately excludes the old, unowned cookie store.
        // Never encode the transient session generation into this persistent UUID.
        let mut uuid = [0x74, 0x61, 0x6b, 0x74, 0x50, 0x32, 0x4e, 0x74, 0, 0, 0, 0, 0, 0, 0, 0];
        uuid[8..].copy_from_slice(&self.user_id.to_be_bytes());
        uuid[8] |= 0x80;
        uuid
    }
}

pub fn pin_digits<'a>(host: &str, path: &'a str) -> Option<&'a str> {
    let locale = host.strip_suffix(".pinterest.com")?;
    if locale != "www" && !(locale.len() == 2 && locale.bytes().all(|c| c.is_ascii_lowercase())) {
        return None;
    }
    let pin = path.strip_prefix("/pin/")?;
    let pin = pin.strip_suffix('/').unwrap_or(pin);
    ((1..=40).contains(&pin.len()) && pin.bytes().all(|c| c.is_ascii_digit())).then_some(pin)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reentry_retains_only_the_same_accounts_store() {
        let previous = Owner::checked(7, 0).unwrap();
        let current = Owner::checked(7, 1).unwrap();
        assert_ne!(previous, current);
        assert_eq!(previous.store_id(), current.store_id());
        for id in [8, 7 + (1 << 32), (1 << 53) - 1] {
            let other = Owner::checked(id, 1).unwrap();
            assert_ne!(current, other);
            assert_ne!(current.store_id(), other.store_id());
            assert_eq!(other.store_id()[8] >> 6, 2);
        }
        for (user, session) in [(0, 0), (1 << 53, 1), (1, 1 << 53)] {
            assert!(Owner::checked(user, session).is_err());
        }
    }

    #[test]
    fn only_numeric_pins_on_canonical_or_regional_hosts() {
        assert_eq!(pin_digits("www.pinterest.com", "/pin/123"), Some("123"));
        assert_eq!(pin_digits("ru.pinterest.com", "/pin/123/"), Some("123"));
        for host in ["pinterest.com", "other.pinterest.com", "a1.pinterest.com", "www.pinterest.com.evil"] {
            assert_eq!(pin_digits(host, "/pin/123/"), None);
        }
        for path in ["/pin/", "/pin/١", "/pin/%31", "/pin/1//", "/pin//pin/123/", "/pin/1/other"] {
            assert_eq!(pin_digits("www.pinterest.com", path), None);
        }
        assert_eq!(pin_digits("www.pinterest.com", &format!("/pin/{}", "1".repeat(41))), None);
    }
}
