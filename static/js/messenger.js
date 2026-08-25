(() => {
  "use strict";

  const app = document.getElementById("messenger-app");
  if (!app) return;

  const conversations = [...app.querySelectorAll(".conversation")];
  const streams = [...app.querySelectorAll(".message-stream")];
  const messageArea = app.querySelector(".message-area");
  const searchInput = app.querySelector(".conversation-search");
  const emptyList = app.querySelector(".empty-list");
  const messageInput = app.querySelector(".message-input");
  const sendButton = app.querySelector(".send-button");
  const attachmentMenu = app.querySelector(".attachment-menu");
  const attachButton = app.querySelector(".attach-button");
  const mediaInput = app.querySelector("#media-input");
  const fileInput = app.querySelector("#file-input");
  const replyPreview = app.querySelector(".reply-preview");
  const replyText = app.querySelector("[data-reply-text]");
  const composeSurface = app.querySelector(".compose-surface");
  const recordingPanel = app.querySelector(".recording-panel");
  const recordingDuration = app.querySelector("[data-recording-duration]");
  const profileButton = app.querySelector(".profile-button");
  const profileAvatar = app.querySelector(".profile-avatar");
  const profileHandle = app.querySelector("[data-profile-handle]");
  const profileDialog = app.querySelector("[data-profile-dialog]");
  const profileForm = app.querySelector("[data-profile-form]");
  const nicknameInput = app.querySelector("[data-profile-nickname]");
  const nicknameField = app.querySelector("[data-nickname-field]");
  const nicknameStatus = app.querySelector("[data-nickname-status]");
  const profileSave = app.querySelector("[data-profile-save]");
  const profileDialogAvatar = app.querySelector("[data-profile-dialog-avatar]");
  const toast = app.querySelector(".toast");

  const objectUrls = [];
  let activeChat = app.dataset.activeChat || "luna";
  let toastTimer = 0;
  let pendingOneTimeMedia = false;
  let mediaRecorder = null;
  let recorderStream = null;
  let recordedChunks = [];
  let recordingStartedAt = 0;
  let recordingTimer = 0;
  let recordingStarting = false;
  let voicePressActive = false;
  let suppressNextVoiceClick = false;

  const MIN_VOICE_DURATION_MS = 650;
  const NICKNAME_STORAGE_KEY = "aestryon.talk.nickname";
  const RESERVED_NICKNAMES = new Set([
    "admin",
    "aestryon",
    "luna",
    "north",
    "orbit",
    "relay",
    "secure",
    "security",
    "support",
    "system",
  ]);

  let savedNickname = "";

  const currentTime = () =>
    new Intl.DateTimeFormat("ru-RU", { hour: "2-digit", minute: "2-digit" }).format(new Date());

  const showToast = (message) => {
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2300);
  };

  const normalizeNickname = (value) => value.trim().replace(/^@+/, "").toLocaleLowerCase("en-US");

  const readSavedNickname = () => {
    try {
      return normalizeNickname(window.localStorage.getItem(NICKNAME_STORAGE_KEY) || "");
    } catch {
      return "";
    }
  };

  const nicknameInitials = (nickname) => {
    const letters = nickname.replace(/[^a-z0-9]/g, "").slice(0, 2).toUpperCase();
    return letters || "M8";
  };

  const applyNickname = (nickname) => {
    savedNickname = nickname;
    const initials = nicknameInitials(nickname);
    profileAvatar.textContent = initials;
    profileDialogAvatar.textContent = initials;
    profileHandle.textContent = nickname ? `@${nickname}` : "";
    profileHandle.hidden = !nickname;
    profileButton.setAttribute(
      "aria-label",
      nickname ? `Профиль @${nickname}. Изменить ник` : "Настроить уникальный ник"
    );
  };

  const validateNickname = (rawValue) => {
    const nickname = normalizeNickname(rawValue);
    if (!nickname) return { nickname, tone: "neutral", message: "Введите ник, чтобы проверить его.", valid: false };
    if (nickname.length < 4) return { nickname, tone: "error", message: "Нужно минимум 4 символа.", valid: false };
    if (!/^[a-z][a-z0-9_]{3,19}$/.test(nickname)) {
      return { nickname, tone: "error", message: "Используйте латиницу, цифры и _. Первый символ — буква.", valid: false };
    }
    if (nickname.includes("__")) return { nickname, tone: "error", message: "Два подчёркивания подряд использовать нельзя.", valid: false };
    if (RESERVED_NICKNAMES.has(nickname)) return { nickname, tone: "error", message: "Этот ник зарезервирован. Попробуйте другой.", valid: false };
    if (nickname === savedNickname) return { nickname, tone: "success", message: "Это ваш текущий ник.", valid: true };
    return { nickname, tone: "success", message: "Ник доступен для локального профиля.", valid: true };
  };

  const updateNicknameValidation = () => {
    const result = validateNickname(nicknameInput.value);
    nicknameField.dataset.tone = result.tone;
    nicknameStatus.dataset.tone = result.tone;
    nicknameStatus.textContent = result.message;
    profileSave.disabled = !result.valid;
    return result;
  };

  const openProfileDialog = () => {
    nicknameInput.value = savedNickname;
    updateNicknameValidation();
    if (typeof profileDialog.showModal === "function") profileDialog.showModal();
    else profileDialog.setAttribute("open", "");
    window.requestAnimationFrame(() => nicknameInput.focus());
  };

  const closeProfileDialog = () => {
    if (typeof profileDialog.close === "function") profileDialog.close();
    else profileDialog.removeAttribute("open");
  };

  const scrollToLatest = () => {
    window.requestAnimationFrame(() => {
      messageArea.scrollTop = messageArea.scrollHeight;
    });
  };

  const activeStream = () => app.querySelector(`.message-stream[data-stream="${activeChat}"]`);

  const updateComposer = () => {
    const hasText = messageInput.value.trim().length > 0;
    const isRecording = Boolean(mediaRecorder && mediaRecorder.state === "recording");
    composeSurface.classList.toggle("is-recording", isRecording);
    recordingPanel.hidden = !isRecording;

    if (isRecording) {
      sendButton.dataset.mode = "recording";
      sendButton.setAttribute("aria-label", "Отпустите, чтобы отправить голосовое сообщение");
    } else if (hasText) {
      sendButton.dataset.mode = "send";
      sendButton.setAttribute("aria-label", "Отправить сообщение");
    } else {
      sendButton.dataset.mode = "voice";
      sendButton.setAttribute("aria-label", "Удерживайте для записи голосового сообщения");
    }

    messageInput.style.height = "auto";
    messageInput.style.height = `${Math.min(120, Math.max(48, messageInput.scrollHeight))}px`;
  };

  const closeAttachments = () => {
    attachmentMenu.hidden = true;
    attachButton.setAttribute("aria-expanded", "false");
  };

  const clearReply = () => {
    replyPreview.hidden = true;
    replyText.textContent = "";
  };

  const createMessageRow = (bubble, { mine = true } = {}) => {
    const row = document.createElement("div");
    row.className = `message-row${mine ? " is-mine" : ""}`;
    row.append(bubble);
    activeStream().append(row);
    scrollToLatest();
    return row;
  };

  const appendMessageTime = (bubble) => {
    const meta = document.createElement("span");
    meta.className = "message-meta";
    const time = document.createElement("time");
    time.textContent = currentTime();
    const read = document.createElement("span");
    read.className = "read-status";
    read.setAttribute("aria-label", "Прочитано");
    read.textContent = "прочитано";
    meta.append(time, read);
    bubble.append(meta);
  };

  const sendTextMessage = () => {
    const text = messageInput.value.trim();
    if (!text) return;

    const bubble = document.createElement("article");
    bubble.className = "message-bubble";

    if (!replyPreview.hidden && replyText.textContent) {
      const quote = document.createElement("blockquote");
      quote.className = "message-quote";
      quote.textContent = replyText.textContent;
      bubble.append(quote);
    }

    bubble.append(document.createTextNode(text));
    appendMessageTime(bubble);
    createMessageRow(bubble);

    messageInput.value = "";
    clearReply();
    updateComposer();
  };

  const addLocalMedia = (file, oneTime) => {
    if (!file) return;

    const url = URL.createObjectURL(file);
    objectUrls.push(url);

    const bubble = document.createElement("article");
    bubble.className = "message-bubble local-media";

    if (oneTime) {
      const badge = document.createElement("span");
      badge.className = "once-badge";
      badge.textContent = "Одноразовое · локально";
      bubble.append(badge);
    }

    if (file.type.startsWith("video/")) {
      const video = document.createElement("video");
      video.src = url;
      video.controls = true;
      video.preload = "metadata";
      bubble.append(video);
    } else {
      const image = document.createElement("img");
      image.src = url;
      image.alt = file.name || "Локальное изображение";
      image.loading = "lazy";
      bubble.append(image);
    }

    const caption = document.createElement("p");
    caption.className = "local-media-caption";
    caption.append(document.createTextNode(file.name || "Медиа"));
    appendMessageTime(caption);
    bubble.append(caption);
    createMessageRow(bubble);
    showToast("Медиа добавлено только в память вкладки");
  };

  const formatBytes = (size) => {
    if (size < 1024) return `${size} Б`;
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} КБ`;
    return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
  };

  const addLocalFile = (file) => {
    if (!file) return;

    const bubble = document.createElement("article");
    bubble.className = "message-bubble file-bubble";

    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = "FILE";

    const copy = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = file.name;
    const meta = document.createElement("small");
    meta.textContent = `Локально · ${formatBytes(file.size)}`;
    copy.append(name, meta);

    bubble.append(icon, copy);
    appendMessageTime(bubble);
    createMessageRow(bubble);
    showToast("Файл не загружался на сервер");
  };

  const addPoll = () => {
    const bubble = document.createElement("article");
    bubble.className = "message-bubble poll-bubble";

    const title = document.createElement("h3");
    title.textContent = "Что подключить следующим?";
    bubble.append(title);

    ["E2EE-сессии", "Групповые чаты", "Звонки"].forEach((label) => {
      const option = document.createElement("button");
      option.className = "poll-option";
      option.type = "button";
      option.textContent = label;
      bubble.append(option);
    });

    appendMessageTime(bubble);
    createMessageRow(bubble);
  };

  const stopRecorderStream = () => {
    if (!recorderStream) return;
    recorderStream.getTracks().forEach((track) => track.stop());
    recorderStream = null;
  };

  const stopRecordingTimer = () => {
    window.clearInterval(recordingTimer);
    recordingTimer = 0;
  };

  const updateRecordingDuration = () => {
    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - recordingStartedAt) / 1000));
    const minutes = Math.floor(elapsedSeconds / 60);
    const seconds = String(elapsedSeconds % 60).padStart(2, "0");
    recordingDuration.textContent = `${minutes}:${seconds}`;
  };

  const startRecordingTimer = () => {
    stopRecordingTimer();
    updateRecordingDuration();
    recordingTimer = window.setInterval(updateRecordingDuration, 250);
  };

  const addVoiceMessage = (blob, durationSeconds) => {
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);

    const bubble = document.createElement("article");
    bubble.className = "message-bubble recorded-voice-bubble";

    const audio = document.createElement("audio");
    audio.className = "recorded-audio";
    audio.controls = true;
    audio.preload = "metadata";
    audio.src = url;

    const label = document.createElement("small");
    label.textContent = `Голосовое · ${Math.max(1, durationSeconds)} сек. · локально`;
    bubble.append(audio, label);
    appendMessageTime(bubble);
    createMessageRow(bubble);
  };

  const startVoiceRecording = async () => {
    if (recordingStarting || mediaRecorder) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showToast("Запись голоса не поддерживается этим браузером");
      return;
    }

    recordingStarting = true;
    try {
      const requestedStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStarting = false;

      if (!voicePressActive) {
        requestedStream.getTracks().forEach((track) => track.stop());
        showToast("Удерживайте кнопку, пока говорите");
        return;
      }

      recorderStream = requestedStream;
      recordedChunks = [];
      mediaRecorder = new MediaRecorder(recorderStream);
      recordingStartedAt = Date.now();

      mediaRecorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) recordedChunks.push(event.data);
      });

      mediaRecorder.addEventListener("stop", () => {
        const durationMs = Date.now() - recordingStartedAt;
        const duration = Math.max(1, Math.round(durationMs / 1000));
        const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || "audio/webm" });
        if (blob.size && durationMs >= MIN_VOICE_DURATION_MS) addVoiceMessage(blob, duration);
        else showToast("Слишком короткая запись — удерживайте кнопку дольше");
        stopRecordingTimer();
        stopRecorderStream();
        mediaRecorder = null;
        recordedChunks = [];
        recordingDuration.textContent = "0:00";
        updateComposer();
      });

      mediaRecorder.start();
      startRecordingTimer();
      updateComposer();
      showToast("Запись идёт · отпустите кнопку для отправки");
    } catch (error) {
      recordingStarting = false;
      voicePressActive = false;
      stopRecordingTimer();
      stopRecorderStream();
      mediaRecorder = null;
      updateComposer();
      showToast("Нужен доступ к микрофону для голосового сообщения");
    }
  };

  const startVoicePress = (event) => {
    if (messageInput.value.trim()) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;

    event.preventDefault();
    suppressNextVoiceClick = true;
    voicePressActive = true;
    if (event.pointerId !== undefined) {
      try {
        sendButton.setPointerCapture(event.pointerId);
      } catch (error) {
        // Pointer capture is an enhancement; recording still works without it.
      }
    }
    void startVoiceRecording();
  };

  const finishVoicePress = (event) => {
    if (!voicePressActive && !recordingStarting) return;
    event?.preventDefault();
    voicePressActive = false;
    if (mediaRecorder?.state === "recording") mediaRecorder.stop();
  };

  const openChat = (button) => {
    activeChat = button.dataset.chat;
    app.dataset.activeChat = activeChat;

    conversations.forEach((item) => item.classList.toggle("is-active", item === button));
    streams.forEach((stream) => {
      stream.hidden = stream.dataset.stream !== activeChat;
    });

    app.querySelector("[data-header-name]").textContent = button.dataset.name;
    app.querySelector("[data-header-status]").textContent = button.dataset.status;

    const sourceAvatar = button.querySelector(".avatar");
    const headerAvatar = app.querySelector("[data-header-avatar]");
    headerAvatar.className = `${sourceAvatar.className} header-avatar`;
    headerAvatar.textContent = button.dataset.avatar;
    if (button.dataset.online === "true") {
      const dot = document.createElement("span");
      dot.className = "online-dot";
      dot.dataset.headerOnline = "";
      dot.setAttribute("aria-label", "Сейчас онлайн");
      headerAvatar.append(dot);
    }

    button.querySelector(".unread")?.remove();
    app.classList.remove("is-list-open");
    clearReply();
    closeAttachments();
    scrollToLatest();
  };

  const handleAttachment = (kind) => {
    closeAttachments();
    if (kind === "media") {
      pendingOneTimeMedia = false;
      mediaInput.click();
    } else if (kind === "once") {
      pendingOneTimeMedia = true;
      mediaInput.click();
    } else if (kind === "file") {
      fileInput.click();
    } else if (kind === "poll") {
      addPoll();
    }
  };

  conversations.forEach((button) => {
    button.addEventListener("click", () => openChat(button));
  });

  searchInput.addEventListener("input", () => {
    const query = searchInput.value.trim().toLocaleLowerCase("ru-RU");
    let visibleCount = 0;
    conversations.forEach((conversation) => {
      const matches = conversation.textContent.toLocaleLowerCase("ru-RU").includes(query);
      conversation.hidden = !matches;
      if (matches) visibleCount += 1;
    });
    emptyList.hidden = visibleCount > 0;
  });

  messageInput.addEventListener("input", updateComposer);
  messageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendTextMessage();
    }
  });

  sendButton.addEventListener("pointerdown", startVoicePress);
  sendButton.addEventListener("pointerup", finishVoicePress);
  sendButton.addEventListener("pointercancel", finishVoicePress);

  sendButton.addEventListener("keydown", (event) => {
    if (messageInput.value.trim()) return;
    if ((event.key === " " || event.key === "Enter") && !event.repeat) {
      event.preventDefault();
      suppressNextVoiceClick = true;
      voicePressActive = true;
      void startVoiceRecording();
    }
  });

  sendButton.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") finishVoicePress(event);
  });

  sendButton.addEventListener("click", () => {
    if (messageInput.value.trim()) {
      sendTextMessage();
      return;
    }
    if (suppressNextVoiceClick) {
      suppressNextVoiceClick = false;
      return;
    }
    showToast("Удерживайте кнопку, чтобы записать голосовое");
  });

  mediaInput.addEventListener("change", () => {
    addLocalMedia(mediaInput.files?.[0], pendingOneTimeMedia);
    pendingOneTimeMedia = false;
    mediaInput.value = "";
  });

  fileInput.addEventListener("change", () => {
    addLocalFile(fileInput.files?.[0]);
    fileInput.value = "";
  });

  nicknameInput.addEventListener("input", updateNicknameValidation);

  profileForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const result = updateNicknameValidation();
    if (!result.valid) return;

    try {
      window.localStorage.setItem(NICKNAME_STORAGE_KEY, result.nickname);
    } catch {
      showToast("Не удалось сохранить ник в этом браузере");
      return;
    }

    applyNickname(result.nickname);
    closeProfileDialog();
    showToast(`@${result.nickname} сохранён на этом устройстве`);
  });

  profileDialog.addEventListener("click", (event) => {
    if (event.target === profileDialog) closeProfileDialog();
  });

  app.addEventListener("click", (event) => {
    const actionTarget = event.target.closest("[data-action]");
    const action = actionTarget?.dataset.action;

    if (action === "back") app.classList.add("is-list-open");
    if (action === "attach") {
      const willOpen = attachmentMenu.hidden;
      attachmentMenu.hidden = !willOpen;
      attachButton.setAttribute("aria-expanded", String(willOpen));
    }
    if (action === "cancel-reply") {
      clearReply();
      messageInput.focus();
    }
    if (action === "emoji") {
      messageInput.value += "✨";
      updateComposer();
      messageInput.focus();
    }
    if (action === "security") {
      showToast("Локальный MVP: серверная отправка заблокирована до подключения E2EE");
    }
    if (action === "profile") openProfileDialog();
    if (action === "close-profile") closeProfileDialog();
    if (action === "new-chat") showToast("Создание локальной криптоидентичности — следующий этап");
    if (action === "call") showToast("Зашифрованные звонки будут подключены после E2EE-сессий");
    if (action === "menu") showToast("Настройки приватности диалога");
    if (action === "chat-search") showToast("Поиск по локально расшифрованным сообщениям");
    if (action === "play-demo") showToast("Демонстрационное медиа");

    const attachment = event.target.closest("[data-attachment]");
    if (attachment) handleAttachment(attachment.dataset.attachment);

    const reply = event.target.closest("[data-reply]");
    if (reply) {
      replyText.textContent = reply.dataset.reply;
      replyPreview.hidden = false;
      messageInput.focus();
    }

    const pollOption = event.target.closest(".poll-option");
    if (pollOption) {
      pollOption.textContent = `✓ ${pollOption.textContent.replace(/^✓\s*/, "")}`;
      showToast("Голос сохранён только в памяти вкладки");
    }
  });

  document.addEventListener("click", (event) => {
    if (!event.target.closest(".attachment-menu, .attach-button")) closeAttachments();
  });

  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "k") {
      event.preventDefault();
      if (window.matchMedia("(max-width: 820px)").matches) app.classList.add("is-list-open");
      searchInput.focus();
    }
    if (event.key === "Escape") {
      closeAttachments();
      clearReply();
    }
  });

  window.addEventListener("beforeunload", () => {
    stopRecorderStream();
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
  });

  updateComposer();
  applyNickname(readSavedNickname());
  scrollToLatest();
})();
