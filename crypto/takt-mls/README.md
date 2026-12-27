# Takt MLS client and conformance tests

This crate pins OpenMLS 0.9.0 to commit
`3a3e35de3feeca8f6605143c464d5452ae584d43`. It verifies that two independent
providers can create and join an MLS group and exchange an application message
with `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` in native Rust and WASM.

The native review build uses this provider inside an encrypted local vault.
The room policy verifies the authenticated MLS sender and admits membership
commits only from the locally verified group owner. See
[private review](../../docs/PRIVATE-REVIEW.md) for verification, limitations
and production gates. Regular chats still use the existing server.

Run the native tests with `npm run test:mls`. Build browser bindings with
`npm run build:mls`; output defaults to `crypto/takt-mls/pkg/` and is ignored by
Git until the production storage boundary and loader are ready.
