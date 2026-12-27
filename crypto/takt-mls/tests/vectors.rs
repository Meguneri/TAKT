use openmls::framing::MlsMessageIn;
use tls_codec::Deserialize;

// Use the pinned upstream fixtures directly, without distributing another copy.
#[test]
#[ignore = "run scripts/check-mls-vectors.py against the pinned upstream checkout"]
fn upstream_message_encodings() {
    let data = std::fs::read(std::env::var("TAKT_MLS_VECTORS").unwrap()).unwrap();
    let rows: Vec<serde_json::Value> = serde_json::from_slice(&data).unwrap();
    assert_eq!(rows.len(), 300);
    for (i, row) in rows.iter().enumerate() {
        for (key, kind) in [
            ("mls_welcome", 3),
            ("mls_group_info", 4),
            ("mls_key_package", 5),
            ("public_message_proposal", 1),
            ("public_message_commit", 1),
            ("private_message", 2),
        ] {
            let source = row[key].as_str().unwrap();
            let bytes: Vec<u8> = (0..source.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&source[i..i + 2], 16).unwrap())
                .collect();
            let parsed = MlsMessageIn::tls_deserialize_exact(&bytes)
                .unwrap_or_else(|e| panic!("row {i} {key}: {e:?}"));
            assert_eq!(parsed.wire_format() as u16, kind);
            assert!(MlsMessageIn::tls_deserialize_exact(&bytes[..bytes.len() - 1]).is_err());
        }
    }
}
