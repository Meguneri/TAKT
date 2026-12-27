(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const paddingClasses = Object.freeze([1024, 4096, 16384, 65536, 262144, 1048576]);

  const encode = (bytes) => {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
  };

  const decode = (value) => {
    const input = String(value || '');
    if (!/^[A-Za-z0-9_-]*$/u.test(input)) throw new Error('Invalid private message encoding');
    const binary = atob(input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - input.length % 4) % 4));
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  };

  const randomId = () => {
    const value = new Uint8Array(32);
    crypto.getRandomValues(value);
    return encode(value);
  };

  const paddingClass = (plaintextBytes) => {
    const required = plaintextBytes + 512;
    const selected = paddingClasses.find((size) => size >= required);
    if (!selected) throw new Error('Private message is too large');
    return selected;
  };

  const unlock = async ({ account, passphrase }) => {
    const existed = await invoke('unlock_private_vault', { account, passphrase });
    const identity = await invoke('initialize_private_mls', { deviceCredential: randomId() });
    return { existed, identity };
  };

  const lock = () => invoke('lock_private_vault');
  const identity = () => invoke('private_mls_identity');
  const publicBundle = (count = 10) => invoke('private_mls_public_bundle', { count });
  const createGroup = (groupId = randomId()) => invoke('private_mls_create_group', { groupId }).then(() => groupId);
  const addMember = (groupId, keyPackage) => invoke('private_mls_add_member', { groupId, keyPackage });
  const joinGroup = (welcome, ratchetTree) => invoke('private_mls_join_group', { welcome, ratchetTree });
  const createMailbox = () => invoke('private_relay_create_mailbox');

  const prepareEvent = async (groupId, event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.kind !== 'string') {
      throw new Error('Invalid private event');
    }
    const plaintext = encoder.encode(JSON.stringify({ ...event, version: 1 }));
    const paddedSize = paddingClass(plaintext.byteLength);
    const ciphertext = await invoke('private_mls_encrypt', {
      groupId,
      plaintext: encode(plaintext),
      paddedSize,
    });
    return Object.freeze({ ciphertext, paddedSize, envelopeId: encode(crypto.getRandomValues(new Uint8Array(16))) });
  };

  const deliverPrepared = ({ mailboxId, writeCapability, ciphertext, paddedSize, envelopeId }) => (
    invoke('private_relay_put', { mailboxId, writeCapability, ciphertext, paddedSize, envelopeId })
  );

  const acknowledge = async ({ mailboxId, readCapability, envelopeId }) => {
    await invoke('private_mls_acknowledge', { envelopeId });
    await invoke('private_relay_delete', { mailboxId, readCapability, envelopeId });
  };

  const receive = async ({ mailboxId, readCapability, groupId, after = 0 }) => {
    const page = await invoke('private_relay_get', { mailboxId, readCapability, after });
    const events = [];
    for (const envelope of page.envelopes || []) {
      const processed = await invoke('private_mls_process', {
        groupId,
        envelopeId: envelope.envelope_id,
        message: envelope.ciphertext,
      });
      if (processed.kind === 'application') {
        try {
          const event = JSON.parse(decoder.decode(decode(processed.plaintext)));
          if (!event || event.version !== 1 || typeof event.kind !== 'string') {
            throw new Error('Invalid authenticated private event');
          }
          events.push({ envelopeId: envelope.envelope_id, sequence: envelope.sequence, event });
        } catch (error) {
          await acknowledge({ mailboxId, readCapability, envelopeId: envelope.envelope_id });
          throw error;
        }
      } else if (processed.kind === 'protocol') {
        await acknowledge({ mailboxId, readCapability, envelopeId: envelope.envelope_id });
      } else if (processed.kind === 'duplicate') {
        await invoke('private_relay_delete', {
          mailboxId,
          readCapability,
          envelopeId: envelope.envelope_id,
        });
      }
    }
    return { events, cursor: page.cursor };
  };

  window.taktPrivateMessaging = Object.freeze({
    unlock,
    lock,
    identity,
    publicBundle,
    createGroup,
    addMember,
    joinGroup,
    createMailbox,
    prepareEvent,
    deliverPrepared,
    receive,
    acknowledge,
  });
})();
