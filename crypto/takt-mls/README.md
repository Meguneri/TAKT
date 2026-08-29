# Takt MLS conformance probe

This crate pins OpenMLS 0.9.0 to commit
`3a3e35de3feeca8f6605143c464d5452ae584d43`. It verifies that two independent
providers can create and join an MLS group and exchange an application message
with `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` in native Rust and WASM.

It is deliberately not connected to production chats. The current provider is
memory-only, so it does not yet meet Takt's requirements for durable encrypted
device state, crash-safe epoch commits, key verification, recovery, test
vectors, fuzzing, an SBOM, or an independent audit. Passing this probe must
never be presented to users as enabled end-to-end encryption.

Run the native probe with `npm run test:mls`. Build browser bindings with
`npm run build:mls`; output defaults to `crypto/takt-mls/pkg/` and is ignored by
Git until the production storage boundary and loader are ready.
