(() => {
'use strict';

window.TaktVoiceRecording = ({
  app, tr, showToast, uploadAttachment, getChatId, getState, getEpoch, getLocale,
}) => {
  let recordingSession = null;
  let renderedLocale;
  const panel = app.querySelector('[data-voice-recording]');
  const timeLabel = panel?.querySelector('[data-voice-time]');
  const renderElapsed = (session) => {
    if (!timeLabel) return;
    const elapsed = Math.min(120, Math.floor(session.duration || (session.startedAt ? (Date.now() - session.startedAt) / 1000 : 0)));
    const text = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;
    if (timeLabel.textContent !== text) timeLabel.textContent = text;
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast(tr('Запись голоса не поддерживается этим браузером', 'Voice recording is not supported by this browser')); return;
    }
    // Keep the existing second-tap fast-send, always to the original chat.
    if (recordingSession) { if (['recording', 'review'].includes(recordingSession.status)) void sendVoiceRecording(); return; }
    const state = getState();
    const chatId = Number(getChatId()), userId = Number(state?.current_user?.id), epoch = getEpoch();
    if (!chatId || !userId) return;
    const chat = state.chats?.find(item => Number(item.id) === chatId);
    const session = {chatId, userId, epoch, title: chat?.title || chat?.display_name || tr('Чат', 'Chat'),
      status: 'permission', parts: [], transcript: '', startedAt: 0, duration: 0, stream: null, recorder: null, recognition: null};
    recordingSession = session;
    renderVoiceRecording();
    try {
      session.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!voiceRecordingIsCurrent(session)) {
        if (recordingSession === session) cancelVoiceRecording();
        else releaseVoiceMicrophone(session);
        return;
      }
      const ownedRecorder = new MediaRecorder(session.stream);
      session.recorder = ownedRecorder;
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (Recognition) {
        const recognition = new Recognition(); session.recognition = recognition;
        recognition.lang = getLocale() === 'en' ? 'en-US' : 'ru-RU';
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.addEventListener('result', (event) => {
          for (let index = event.resultIndex; index < event.results.length; index += 1) {
            if (event.results[index].isFinal) session.transcript += `${event.results[index][0].transcript.trim()} `;
          }
        });
        try { recognition.start(); } catch { session.recognition = null; }
      }
      ownedRecorder.addEventListener('dataavailable', (event) => { if (!session.cancelled && event.data.size) session.parts.push(event.data); });
      ownedRecorder.addEventListener('stop', () => {
        releaseVoiceMicrophone(session);
        if (!voiceRecordingIsCurrent(session)) { session.parts.length = 0; return; }
        const blob = new Blob(session.parts, {type: ownedRecorder.mimeType || 'audio/webm'});
        session.parts.length = 0;
        if (!blob.size) {
          cancelVoiceRecording(); showToast(tr('Запись пустая. Попробуйте ещё раз.', 'The recording is empty. Please try again.')); return;
        }
        const extension = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
        session.file = new File([blob], `voice-${Date.now()}.${extension}`, {type: blob.type});
        session.previewUrl = URL.createObjectURL(blob);
        session.status = 'review';
        renderVoiceRecording();
        if (session.focusReview) app.querySelector('[data-voice-preview]')?.focus();
        if (session.intent === 'send') void sendVoiceRecording();
      });
      ownedRecorder.addEventListener('error', () => {
        if (!voiceRecordingIsCurrent(session)) return;
        cancelVoiceRecording(); showToast(tr('Не удалось записать голос. Попробуйте ещё раз.', 'Could not record your voice. Please try again.'));
      });
      ownedRecorder.start();
      session.startedAt = Date.now(); session.status = 'recording';
      session.timer = window.setTimeout(() => {
        if (recordingSession === session) stopVoiceRecording('review');
      }, 120000);
      session.clock = window.setInterval(() => {
        if (!voiceRecordingIsCurrent(session)) { if (recordingSession === session) cancelVoiceRecording(); return; }
        if (renderedLocale !== getLocale()) renderVoiceRecording();
        else renderElapsed(session);
      }, 1000);
      renderVoiceRecording();
    } catch {
      releaseVoiceMicrophone(session);
      if (recordingSession === session) {
        cancelVoiceRecording(); showToast(tr('Не удалось начать запись. Проверьте доступ к микрофону.', 'Could not start recording. Check microphone access.'));
      }
    }
  };

  const voiceRecordingIsCurrent = (session) => Boolean(session && recordingSession === session && !session.cancelled
    && session.epoch === getEpoch() && session.userId === Number(getState()?.current_user?.id));

  const releaseVoiceMicrophone = (session) => {
    window.clearTimeout(session.timer);
    window.clearInterval(session.clock);
    if (session.startedAt && !session.duration) session.duration = Math.min(120, Math.max(0, (Date.now() - session.startedAt) / 1000));
    try { session.recognition?.stop(); } catch {}
    session.recognition = null;
    if (session.stream && !session.tracksStopped) {
      session.tracksStopped = true;
      session.stream.getTracks().forEach(track => track.stop());
    }
  };

  const renderVoiceRecording = () => {
    if (!panel) return;
    const session = recordingSession;
    panel.hidden = !session;
    if (!session) return;
    panel.dataset.state = session.status;
    panel.querySelector('[data-voice-destination]').textContent = session.title;
    renderedLocale = getLocale();
    renderElapsed(session);
    const status = session.status === 'permission' ? tr('Доступ к микрофону…', 'Microphone access…')
      : session.status === 'recording' ? tr('Идёт запись', 'Recording') : session.status === 'stopping' ? tr('Завершаем запись…', 'Finishing recording…')
      : session.status === 'sending' ? tr('Сохраняем для отправки…', 'Saving to send…') : tr('Можно прослушать', 'Ready to listen');
    const statusLabel = panel.querySelector('[data-voice-status]');
    if (statusLabel.textContent !== status) statusLabel.textContent = status;
    const stop = panel.querySelector('[data-voice-stop]'), send = panel.querySelector('[data-voice-send]');
    stop.hidden = session.status !== 'recording';
    stop.textContent = tr('Прослушать', 'Review');
    stop.setAttribute('aria-label', tr('Остановить запись и прослушать', 'Stop recording and review'));
    send.disabled = !['recording', 'review'].includes(session.status);
    send.textContent = tr('Отправить', 'Send');
    const cancel = panel.querySelector('[data-voice-cancel]');
    cancel.disabled = session.status === 'sending';
    cancel.textContent = tr('Отмена', 'Cancel');
    const preview = panel.querySelector('[data-voice-preview]');
    preview.hidden = !session.previewUrl;
    if (session.previewUrl && preview.src !== session.previewUrl) preview.src = session.previewUrl;
  };

  const cancelVoiceRecording = () => {
    const session = recordingSession;
    if (!session) return;
    session.cancelled = true; recordingSession = null;
    if (session.recorder?.state === 'recording') { try { session.recorder.stop(); } catch {} }
    releaseVoiceMicrophone(session);
    session.parts.length = 0;
    const preview = app.querySelector('[data-voice-preview]');
    if (preview) { preview.pause(); preview.removeAttribute('src'); preview.load(); }
    if (session.previewUrl) URL.revokeObjectURL(session.previewUrl);
    renderVoiceRecording();
  };

  const stopVoiceRecording = (intent = 'review') => {
    const session = recordingSession;
    if (!voiceRecordingIsCurrent(session)) { cancelVoiceRecording(); return; }
    if (session.status !== 'recording') return;
    session.focusReview = intent === 'review' && document.activeElement === app.querySelector('[data-voice-stop]');
    session.intent = intent; session.status = 'stopping';
    renderVoiceRecording();
    try { session.recorder.stop(); }
    catch { cancelVoiceRecording(); return; }
    // Stop tracks immediately; the final dataavailable/stop events may arrive later.
    releaseVoiceMicrophone(session);
  };

  const sendVoiceRecording = async () => {
    const session = recordingSession;
    if (!voiceRecordingIsCurrent(session)) { cancelVoiceRecording(); return; }
    if (session.status === 'recording') { stopVoiceRecording('send'); return; }
    if (session.status !== 'review' || !session.file) return;
    session.status = 'sending'; renderVoiceRecording();
    app.querySelector('[data-voice-preview]')?.pause();
    try {
      const queued = await uploadAttachment(session.file, 'voice', session.transcript.trim(), session.chatId,
        {userId: session.userId, recordingEpoch: session.epoch, cancelled: () => !voiceRecordingIsCurrent(session)});
      if (recordingSession !== session) return;
      if (queued) cancelVoiceRecording();
      else { session.status = 'review'; renderVoiceRecording(); }
    } catch (error) {
      if (recordingSession === session) { session.status = 'review'; renderVoiceRecording(); showToast(error.message); }
    }
  };

  panel?.addEventListener('click', (event) => {
    if (event.target.closest('[data-voice-cancel]')) cancelVoiceRecording();
    if (event.target.closest('[data-voice-stop]')) stopVoiceRecording('review');
    if (event.target.closest('[data-voice-send]')) void sendVoiceRecording();
  });
  panel?.addEventListener('keydown', (event) => {
    // Let the audio element handle Space/seek keys without the global type-to-compose shortcut.
    if (event.target.closest('audio')) event.stopPropagation();
  });
  window.addEventListener('pagehide', () => cancelVoiceRecording());
  if (window.ResizeObserver) {
    const voiceComposer = app.querySelector('.composer');
    if (panel && voiceComposer) new ResizeObserver(([entry]) => {
      panel.style.setProperty('--voice-composer-height', `${Math.ceil(entry.target.getBoundingClientRect().height)}px`);
    }).observe(voiceComposer);
  }

  return { startRecording, cancelVoiceRecording, stopVoiceRecording, sendVoiceRecording };
};
})();
