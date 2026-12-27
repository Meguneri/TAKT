/* Call lifecycle isolated from chat rendering. No work starts until a call is requested. */
(() => {
'use strict';
window.TaktCallController = ({ state: callState, app, headerName, headerAvatar, callAvatar, callStatus, callTitle, localVideo, remoteVideo, callDialog, dismissedCallIds, openAppDialog, setAvatar, showToast, loadState, tr, make, requestJson, waitForClientOperation, playSound }) => {
  const callIsCurrent = (call) => Boolean(call && callState.currentCall === call);
  const requireCurrentCall = (call) => { if (!callIsCurrent(call)) throw new DOMException('Call cancelled', 'AbortError'); };
  const stopCallStream = (stream) => stream?.getTracks().forEach((track) => track.stop());
  const showCallDeviceError = (message = '') => {
    const status = app.querySelector('[data-call-device-status]');
    status.hidden = !message; status.textContent = message;
  };
  const syncCallControls = () => {
    const ready = Boolean(callState.currentCall?.mediaReady && callState.callStream);
    app.querySelector('[data-call-controls]').hidden = !ready;
    for (const kind of ['audio', 'video']) {
      const track = callState.callStream?.getTracks().find((item) => item.kind === kind);
      const button = app.querySelector(`[data-action="toggle-call-${kind}"]`);
      button.hidden = !ready || !track;
      button.disabled = Boolean(callState.currentCall?.deviceBusy?.has(kind)) || track?.readyState === 'ended';
      button.setAttribute('aria-pressed', String(Boolean(track && !track.enabled)));
      button.textContent = kind === 'audio'
        ? (track?.enabled ? tr('Выключить микрофон', 'Mute microphone') : tr('Включить микрофон', 'Unmute microphone'))
        : (track?.enabled ? tr('Выключить камеру', 'Turn camera off') : tr('Включить камеру', 'Turn camera on'));
      const select = app.querySelector(`[data-call-device="${kind}"]`);
      select.disabled = !ready || !track || Boolean(callState.currentCall?.deviceBusy?.has(kind)) || !select.options.length;
    }
    app.querySelector('[data-call-camera-control]').hidden = !callState.callStream?.getVideoTracks().length;
    localVideo.hidden = !callState.callStream?.getVideoTracks().some((track) => track.enabled && track.readyState !== 'ended');
  };
  const refreshCallDevices = async (call = callState.currentCall) => {
    if (!callIsCurrent(call) || !callState.callStream || !navigator.mediaDevices?.enumerateDevices) return;
    const revision = call.deviceListRevision = (call.deviceListRevision || 0) + 1;
    try {
      const devices = await waitForClientOperation(navigator.mediaDevices.enumerateDevices(), 8000);
      if (!callIsCurrent(call) || revision !== call.deviceListRevision) return;
      for (const kind of ['audio', 'video']) {
        const select = app.querySelector(`[data-call-device="${kind}"]`);
        const label = kind === 'audio' ? tr('Микрофон', 'Microphone') : tr('Камера', 'Camera');
        app.querySelector(kind === 'audio' ? '[data-call-microphone-label]' : '[data-call-camera-label]').textContent = label;
        select.setAttribute('aria-label', label);
        const track = callState.callStream.getTracks().find((item) => item.kind === kind);
        const selected = track?.getSettings().deviceId;
        select.replaceChildren();
        devices.filter((device) => device.kind === `${kind}input` && device.deviceId).forEach((device, index) => {
          const option = make('option', '', device.label || `${label} ${index + 1}`);
          option.value = device.deviceId; select.append(option);
        });
        if (selected && [...select.options].some((option) => option.value === selected)) select.value = selected;
        else select.selectedIndex = -1;
      }
      syncCallControls();
    } catch { if (callIsCurrent(call)) showCallDeviceError(tr('Не удалось получить список устройств. Подключите устройство заново или повторите звонок.', 'Could not list devices. Reconnect the device or retry the call.')); }
  };
  const acquireCallMedia = async (call, constraints) => {
    let expired = false;
    const pending = navigator.mediaDevices.getUserMedia(constraints).then((stream) => {
      if (expired || !callIsCurrent(call)) { stopCallStream(stream); throw new DOMException('Call cancelled', 'AbortError'); }
      return stream;
    });
    try { return await waitForClientOperation(pending, 20000); }
    catch (error) {
      const message = {
        NotAllowedError: tr('Разрешите доступ к микрофону и камере в настройках приложения или браузера и повторите звонок.', 'Allow microphone and camera access in app or browser settings, then retry the call.'),
        NotFoundError: tr('Микрофон или камера не найдены. Подключите устройство и повторите.', 'Microphone or camera not found. Connect a device and retry.'),
        NotReadableError: tr('Не удалось открыть микрофон или камеру. Проверьте, не заняты ли они другим приложением.', 'Could not open the microphone or camera. Check whether another app is using them.'),
        OverconstrainedError: tr('Выбранное устройство недоступно. Выберите другое.', 'The selected device is unavailable. Select another device.'),
      }[error.name];
      if (message) throw Object.assign(new Error(message), { name: error.name });
      throw error;
    }
    finally { expired = true; }
  };
  const watchCallTrack = (call, track) => track.addEventListener('ended', () => {
    if (!callIsCurrent(call) || !callState.callStream?.getTracks().includes(track)) return;
    syncCallControls();
    showCallDeviceError(track.kind === 'audio'
      ? tr('Микрофон отключён. Выберите доступный микрофон.', 'Microphone disconnected. Select an available microphone.')
      : tr('Камера отключена. Выберите доступную камеру.', 'Camera disconnected. Select an available camera.'));
    void refreshCallDevices(call);
  });
  const switchCallDevice = async (kind, selectedId) => {
    const call = callState.currentCall, peer = callState.rtcPeer, stream = callState.callStream;
    const oldTrack = stream?.getTracks().find((track) => track.kind === kind);
    if (!call?.mediaReady || !peer || !oldTrack || !selectedId || call.deviceBusy?.has(kind)) return;
    if (!call.deviceBusy) call.deviceBusy = new Set();
    call.deviceBusy.add(kind); syncCallControls(); showCallDeviceError();
    let replacement;
    try {
      replacement = await acquireCallMedia(call, { audio: kind === 'audio' ? { deviceId: { exact: selectedId } } : false,
        video: kind === 'video' ? { deviceId: { exact: selectedId } } : false });
      requireCurrentCall(call);
      const track = replacement.getTracks().find((item) => item.kind === kind);
      const sender = peer.getSenders().find((item) => item.track === oldTrack);
      if (!track || !sender) throw new Error(tr('Устройство недоступно', 'Device unavailable'));
      track.enabled = oldTrack.enabled;
      let replacementFinished = false;
      try {
        await waitForClientOperation(sender.replaceTrack(track).finally(() => { replacementFinished = true; }), 8000);
      } catch (error) {
        if (!replacementFinished && callIsCurrent(call)) void endCurrentCall();
        throw error;
      }
      requireCurrentCall(call);
      stream.removeTrack(oldTrack); stream.addTrack(track); oldTrack.stop();
      replacement.getTracks().filter((item) => item !== track).forEach((item) => item.stop());
      replacement = null; watchCallTrack(call, track);
    } catch (error) {
      stopCallStream(replacement);
      // A failed replacement retains the original source. A hung replacement is closed
      // with the call so that a late browser result cannot silently switch its source.
      if (callIsCurrent(call)) {
        showCallDeviceError(tr('Не удалось переключить устройство. Прежнее остаётся выбранным; можно повторить.', 'Could not switch devices. The previous device is retained; you can retry.'));
      }
    } finally {
      call.deviceBusy.delete(kind);
      if (callIsCurrent(call)) { syncCallControls(); void refreshCallDevices(call); }
    }
  };
  const toggleCallTrack = (kind) => {
    if (callState.currentCall?.deviceBusy?.has(kind)) return;
    const track = callState.callStream?.getTracks().find((item) => item.kind === kind && item.readyState !== 'ended');
    if (track) { track.enabled = !track.enabled; syncCallControls(); }
  };
  const configureCallDialog = (call, incoming = false, chooser = false) => {
    callTitle.textContent = chooser ? tr('Начать звонок', 'Start a call') : call?.title || headerName.textContent || tr('Звонок', 'Call');
    callStatus.textContent = chooser ? tr('Выберите формат', 'Choose a format') : incoming ? `${call.initiator_name || call.title} ${tr('звонит', 'is calling')}` : tr('Подключение…', 'Connecting…');
    setAvatar(callAvatar, call?.avatar || headerAvatar.querySelector('img')?.src || headerAvatar.textContent.trim() || 'Т', call?.title || headerName.textContent || 'Т');
    app.querySelector('[data-action="accept-call"]').hidden = !incoming;
    app.querySelector('[data-action="start-audio-call"]').hidden = !chooser;
    app.querySelector('[data-action="start-video-call"]').hidden = !chooser;
    const end = app.querySelector('[data-action="end-call"]'); end.hidden = false;
    end.textContent = chooser ? tr('Отмена', 'Cancel') : incoming ? tr('Отклонить', 'Decline') : tr('Завершить', 'End');
    syncCallControls();
    if (!callDialog.open) openAppDialog(callDialog);
  };
  const sendCallSignal = (payload, call = callState.currentCall) => {
    requireCurrentCall(call);
    if (!call.id) throw new Error('Call not created');
    return requestJson(`/api/calls/${call.id}/signals`, { method: 'POST', body: JSON.stringify(payload) });
  };
  const stopRinging = (call) => {
    window.clearTimeout(call.ringTimer);
    call.ringTimer = 0;
  };
  const remainingRingTime = (data) => {
    const ttl = Math.min(120, Math.max(15, Number(data.ring_timeout) || 60)) * 1000;
    const start = Date.parse(data.created_at);
    return !Number.isFinite(start) ? ttl : Math.min(ttl, start + ttl - Date.now());
  };
  const watchRinging = (call, data) => {
    const left = remainingRingTime(data);
    stopRinging(call);
    call.ringTimer = window.setTimeout(() => {
      if (!callIsCurrent(call) || call.connected) return;
      void endCurrentCall('ended');
    }, Math.max(100, left));
  };
  const configureRoutes = async (call, peer, force = false) => {
    if (!call.ice_routes || typeof peer.setConfiguration !== 'function') return;
    if (!force && call.routesReady && (!call.routeExpiry || call.routeExpiry > Date.now() + 90000)) return;
    const config = await waitForClientOperation(requestJson(`/api/calls/${call.id}/ice`), 10000);
    requireCurrentCall(call);
    if (!Array.isArray(config.ice_servers)) throw new Error(tr('Не удалось настроить звонок', 'Could not configure call'));
    peer.setConfiguration({ ...(peer.getConfiguration?.() || {}), iceServers: config.ice_servers });
    call.routesReady = true;
    call.routeExpiry = Number(config.expires_at || 0) * 1000;
  };
  const connected = (call) => {
    stopRinging(call);
    window.clearTimeout(call.reconnectTimer);
    call.reconnectTimer = 0;
    call.reconnectCount = 0;
    call.restartDescription = null;
    call.connected = true;
    callStatus.textContent = tr('Соединение установлено', 'Connected');
  };
  const restartConnection = async (call, requested = false) => {
    if (!callIsCurrent(call) || call.preparing || !call.mediaReady || call.restarting) return;
    const peer = callState.rtcPeer;
    if (!peer || !peer.remoteDescription || (!requested && peer.connectionState === 'connected')) return;
    const initiator = call.initiator_id === callState.serverState?.current_user?.id;
    if (requested && !initiator) return;
    if (requested && Date.now() - (call.lastRestart || 0) < 3000) return;
    call.restarting = true;
    call.lastRestart = Date.now();
    try {
      await configureRoutes(call, peer);
      requireCurrentCall(call);
      if (initiator) {
        // Only the original caller offers. Reuse an offer whose POST was lost.
        if (!call.restartDescription) {
          if (peer.signalingState && peer.signalingState !== 'stable') return;
          const offer = await peer.createOffer({ iceRestart: true });
          requireCurrentCall(call);
          await peer.setLocalDescription(offer);
          requireCurrentCall(call);
          call.restartDescription = peer.localDescription;
        }
        await sendCallSignal({ type: 'offer', description: call.restartDescription }, call);
      } else {
        await sendCallSignal({ type: 'restart' }, call);
      }
    } finally { call.restarting = false; }
  };
  const scheduleReconnect = (call, delay) => {
    if (!callIsCurrent(call) || call.reconnectTimer) return;
    callStatus.textContent = tr('Восстанавливаем связь…', 'Reconnecting…');
    if ((call.reconnectCount || 0) >= 4) {
      callStatus.textContent = tr('Связь прервана. Проверьте сеть и повторите звонок.', 'Connection lost. Check your network and retry the call.');
      return;
    }
    call.reconnectTimer = window.setTimeout(async () => {
      call.reconnectTimer = 0;
      if (!callIsCurrent(call) || callState.rtcPeer?.connectionState === 'connected') return;
      call.reconnectCount = (call.reconnectCount || 0) + 1;
      try { await restartConnection(call); } catch { /* Bounded retry when network returns. */ }
      if (callIsCurrent(call) && callState.rtcPeer?.connectionState !== 'connected') scheduleReconnect(call, 5500);
    }, delay);
  };
  const createRtcPeer = async (mode, call = callState.currentCall) => {
    const stream = await acquireCallMedia(call, { audio: true, video: mode === 'video' });
    if (!callIsCurrent(call)) { stopCallStream(stream); requireCurrentCall(call); }
    callState.callStream = stream; localVideo.srcObject = stream;
    const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    callState.rtcPeer = peer;
    stream.getTracks().forEach((track) => { peer.addTrack(track, stream); watchCallTrack(call, track); });
    peer.addEventListener('track', (event) => {
      if (!callIsCurrent(call)) return;
      remoteVideo.srcObject = event.streams[0] || remoteVideo.srcObject || new MediaStream();
      if (!remoteVideo.srcObject.getTracks().includes(event.track)) remoteVideo.srcObject.addTrack(event.track);
      if (event.track.kind === 'video') app.querySelector('.call-stage').classList.add('has-video');
    });
    peer.addEventListener('icecandidate', (event) => {
      if (event.candidate && callIsCurrent(call)) void sendCallSignal({ type: 'candidate', candidate: event.candidate }, call).catch(() => {});
    });
    peer.addEventListener('connectionstatechange', () => {
      if (!callIsCurrent(call)) return;
      if (peer.connectionState === 'connected') connected(call);
      if (['failed', 'disconnected'].includes(peer.connectionState)) scheduleReconnect(call, peer.connectionState === 'failed' ? 250 : 3000);
    });
    call.resumeNetwork = () => {
      if (!callIsCurrent(call)) return;
      void pollCallSignals(call);
      if (['failed', 'disconnected'].includes(peer.connectionState)) {
        call.reconnectCount = 0;
        scheduleReconnect(call, 250);
      }
    };
    window.addEventListener?.('online', call.resumeNetwork);
    call.mediaReady = true; syncCallControls(); void refreshCallDevices(call);
    return peer;
  };
  const flushIceCandidates = async (call, peer) => {
    if (!peer.remoteDescription) return;
    while (callState.pendingIceCandidates.length && callIsCurrent(call)) {
      const candidate = callState.pendingIceCandidates.shift();
      try { await peer.addIceCandidate(candidate); } catch { /* Invalid candidates do not block later signals. */ }
    }
  };
  const processSignal = async (signal, call = callState.currentCall) => {
    requireCurrentCall(call);
    const payload = signal.payload || {}, peer = callState.rtcPeer;
    if (!peer) return;
    if (payload.type === 'offer') {
      const offer = String(payload.description?.sdp || '');
      if (!peer.remoteDescription || call.appliedOffer !== offer) {
        if (call.appliedOffer != null) await configureRoutes(call, peer);
        requireCurrentCall(call);
        await peer.setRemoteDescription(payload.description);
        requireCurrentCall(call);
        call.appliedOffer = offer;
        call.pendingAnswer = true;
      }
      if (call.pendingAnswer || !peer.localDescription) {
        const answer = await peer.createAnswer();
        requireCurrentCall(call);
        await peer.setLocalDescription(answer);
        requireCurrentCall(call);
        call.pendingAnswer = false;
      }
      requireCurrentCall(call);
      await sendCallSignal({ type: 'answer', description: peer.localDescription }, call);
      requireCurrentCall(call);
      if (!call.accepted) {
        await requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'active' }) });
        requireCurrentCall(call);
        stopRinging(call);
        call.accepted = true;
      }
      requireCurrentCall(call); await flushIceCandidates(call, peer);
    } else if (payload.type === 'answer') {
      const answer = String(payload.description?.sdp || '');
      if (!peer.remoteDescription || (answer !== call.appliedAnswer && call.restartDescription)) {
        await peer.setRemoteDescription(payload.description);
        requireCurrentCall(call);
        call.appliedAnswer = answer;
        call.restartDescription = null;
        stopRinging(call);
      }
      requireCurrentCall(call); await flushIceCandidates(call, peer);
    } else if (payload.type === 'restart') {
      await restartConnection(call, true);
    } else if (payload.type === 'candidate' && payload.candidate) {
      if (peer.remoteDescription) { try { await peer.addIceCandidate(payload.candidate); } catch {} }
      else if (callState.pendingIceCandidates.length < 128) callState.pendingIceCandidates.push(payload.candidate);
    }
  };
  const pollCallSignals = async (call = callState.currentCall) => {
    if (!callIsCurrent(call) || !call.id || call.polling) return;
    window.clearTimeout(callState.signalTimer); call.polling = true;
    try {
      const state = await requestJson(`/api/calls/${call.id}`);
      if (!callIsCurrent(call)) return;
      if (state.call.status === 'active') {
        if (!call.mediaReady && !call.preparing) { cleanupCall(tr('Отвечено на другом устройстве', 'Answered on another device')); return; }
        stopRinging(call);
      }
      if (['ended', 'declined'].includes(state.call.status)) { cleanupCall(state.call.status === 'declined' ? tr('Звонок отклонён', 'Call declined') : tr('Звонок завершён', 'Call ended')); return; }
      if (call.mediaReady && !call.preparing) {
        const signals = await requestJson(`/api/calls/${call.id}/signals?after=${callState.lastSignalId}`);
        requireCurrentCall(call);
        for (const signal of signals.signals) {
          await processSignal(signal, call); requireCurrentCall(call);
          callState.lastSignalId = Math.max(callState.lastSignalId, Number(signal.id));
        }
      }
    } catch (error) {
      if (callIsCurrent(call) && [401, 403, 404, 410].includes(error?.status)) {
        cleanupCall(tr('Звонок недоступен', 'Call unavailable'));
      }
    }
    finally {
      call.polling = false;
      if (callIsCurrent(call)) callState.signalTimer = window.setTimeout(() => void pollCallSignals(call),
        callState.rtcPeer?.connectionState === 'connected' ? 6000 : 800);
    }
  };
  const startOutgoingCall = async (mode) => {
    if (callState.currentCall) return;
    if (!callState.activeChatId || !navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) { showToast(tr('Звонки не поддерживаются этим браузером', 'Calls are not supported by this browser')); return; }
    const chatId = callState.activeChatId, chat = callState.serverState.chats.find((item) => item.id === chatId);
    const call = callState.currentCall = { chat_id: chatId, mode, title: chat?.title, avatar: chat?.avatar, initiator_id: callState.serverState.current_user.id, preparing: true };
    configureCallDialog(call); showCallDeviceError();
    try {
      const peer = await createRtcPeer(mode, call); requireCurrentCall(call);
      const data = await requestJson(`/api/chats/${chatId}/calls`, { method: 'POST', body: JSON.stringify({ mode }) });
      call.id = data.call.id;
      if (!callIsCurrent(call)) {
        if (callState.serverState?.current_user?.id === call.initiator_id) void requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'ended' }) }).catch(() => {});
        return;
      }
      call.ice_routes = data.call.ice_routes === true;
      watchRinging(call, data.call);
      await configureRoutes(call, peer); requireCurrentCall(call);
      const offer = await peer.createOffer(); requireCurrentCall(call); await peer.setLocalDescription(offer);
      requireCurrentCall(call); await sendCallSignal({ type: 'offer', description: peer.localDescription }, call);
      requireCurrentCall(call); call.preparing = false;
      callStatus.textContent = tr('Ждём ответа…', 'Waiting for an answer…'); void pollCallSignals(call);
    } catch (error) { if (callIsCurrent(call)) { await endCurrentCall(); showToast(error.message); } }
  };
  const showIncomingCall = (incoming) => {
    if (callState.currentCall || dismissedCallIds.has(incoming.id)) return;
    if ((incoming.status && incoming.status !== 'ringing') || remainingRingTime(incoming) <= 0) return;
    const call = callState.currentCall = { ...incoming };
    callState.lastSignalId = 0; callState.pendingIceCandidates = [];
    watchRinging(call, incoming);
    if (window.TaktFirebasePush?.claimCallSound?.(String(callState.serverState.current_user.id), call.id) === true) {
      const chat = callState.serverState.chats.find(item => item.id === call.chat_id);
      if (chat && (chat.notification_mode || 'all') === 'all') playSound?.('call');
    }
    configureCallDialog(call, true); showCallDeviceError(); void pollCallSignals(call);
  };
  const acceptIncomingCall = async () => {
    const call = callState.currentCall;
    if (!call || call.preparing || call.mediaReady) return;
    call.preparing = true; configureCallDialog(call);
    try {
      const peer = await createRtcPeer(call.mode, call); requireCurrentCall(call);
      await configureRoutes(call, peer); requireCurrentCall(call);
      call.preparing = false; callStatus.textContent = tr('Подключение…', 'Connecting…'); void pollCallSignals(call);
    } catch (error) { if (callIsCurrent(call)) { await endCurrentCall('declined'); showToast(error.message); } }
  };
  const cleanupCall = (notice = '', refresh = true) => {
    if (callState.currentCall?.id) {
      dismissedCallIds.add(callState.currentCall.id);
      if (dismissedCallIds.size > 100) dismissedCallIds.delete(dismissedCallIds.values().next().value);
    }
    if (callState.currentCall) {
      stopRinging(callState.currentCall);
      window.clearTimeout(callState.currentCall.reconnectTimer);
      window.removeEventListener?.('online', callState.currentCall.resumeNetwork);
    }
    callState.currentCall = null;
    window.clearTimeout(callState.signalTimer); callState.signalTimer = 0;
    callState.rtcPeer?.close(); callState.rtcPeer = null;
    stopCallStream(callState.callStream); callState.callStream = null;
    remoteVideo.srcObject = null; localVideo.srcObject = null;
    app.querySelector('.call-stage').classList.remove('has-video');
    callState.lastSignalId = 0; callState.pendingIceCandidates = [];
    syncCallControls(); showCallDeviceError();
    if (callDialog.open) callDialog.close();
    if (notice) showToast(notice);
    if (refresh) void loadState(callState.currentView === 'calls').catch(() => {});
  };
  const endCurrentCall = async (forcedStatus = '') => {
    const call = callState.currentCall;
    if (!call) { if (callDialog.open) callDialog.close(); return; }
    const incoming = call.initiator_id !== callState.serverState?.current_user?.id && !call.mediaReady;
    const status = forcedStatus || (incoming ? 'declined' : 'ended');
    cleanupCall(status === 'declined' ? tr('Звонок отклонён', 'Call declined') : tr('Звонок завершён', 'Call ended'));
    if (call.id) { try { await requestJson(`/api/calls/${call.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); } catch { /* Local media is already stopped. */ } }
  };
  return { acquireCallMedia, createRtcPeer, startOutgoingCall, showIncomingCall, acceptIncomingCall, endCurrentCall, cleanupCall, pollCallSignals, processSignal, toggleCallTrack, switchCallDevice, refreshCallDevices, configureCallDialog };
};
})();
