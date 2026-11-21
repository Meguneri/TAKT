// WebRTC media only. Account credentials and HTTP signaling stay in Swift.
(() => {
  let peer, stream, generation = 0, candidates = [];
  const emit = body => window.webkit.messageHandlers.call.postMessage(body);
  const local = document.getElementById('local'), remote = document.getElementById('remote');
  const stop = () => {
    generation++; peer?.close(); peer = null;
    stream?.getTracks().forEach(track => track.stop()); stream = null;
    local.srcObject = remote.srcObject = null; candidates = [];
  };
  window.takt = {
    stop,
    async start(video) {
      stop(); const token = generation;
      const acquired = await navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true}, video: video ? {width: {ideal: 1280}, height: {ideal: 720}} : false});
      if (token !== generation) { acquired.getTracks().forEach(track => track.stop()); throw new Error('Звонок отменён'); }
      stream = acquired; local.srcObject = stream; local.hidden = !video;
      peer = new RTCPeerConnection({iceServers: [{urls: 'stun:stun.l.google.com:19302'}]});
      stream.getTracks().forEach(track => peer.addTrack(track, stream));
      peer.onicecandidate = event => { if (token === generation && event.candidate) emit({signal: {type: 'candidate', candidate: event.candidate.toJSON()}}); };
      peer.ontrack = event => { if (token !== generation) return; remote.srcObject ||= new MediaStream(); if (!remote.srcObject.getTracks().includes(event.track)) remote.srcObject.addTrack(event.track); remote.play().catch(() => emit({error: 'Нажмите воспроизведение для звука звонка'})); };
      peer.onconnectionstatechange = () => { if (token === generation) emit({state: peer.connectionState}); };
      return true;
    },
    async offer() {
      const current = peer, token = generation;
      const description = await current.createOffer(); if (token !== generation) return;
      await current.setLocalDescription(description); if (token === generation) emit({signal: {type: 'offer', description: current.localDescription.toJSON()}});
    },
    async signal(payload) {
      const current = peer, token = generation; if (!current) return;
      if (payload.type === 'candidate') {
        if (!current.remoteDescription) { if (candidates.length < 256) candidates.push(payload.candidate); }
        else { try { await current.addIceCandidate(payload.candidate); } catch {} }
      } else if (payload.type === 'offer' || payload.type === 'answer') {
        if (!current.remoteDescription) await current.setRemoteDescription(payload.description);
        if (token !== generation) return;
        if (payload.type === 'offer') {
          if (!current.localDescription) await current.setLocalDescription(await current.createAnswer());
          if (token !== generation) return;
          emit({signal: {type: 'answer', description: current.localDescription.toJSON()}});
        }
        while (candidates.length && token === generation) { try { await current.addIceCandidate(candidates.shift()); } catch {} }
      }
    },
    mute(value) { stream?.getAudioTracks().forEach(track => { track.enabled = !value; }); },
    camera(value) { stream?.getVideoTracks().forEach(track => { track.enabled = value; }); }
  };
})();
