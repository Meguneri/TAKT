(() => {
'use strict';

window.TaktProfileSettings = ({
  app, profilePopover, mobileLayoutPreference, getCurrentUser, updateCurrentUser,
  requestJson, openAppDialog, openStandaloneMedia, isAvatarImage, setAvatar, tr, showToast,
}) => {
  const profileName = profilePopover.querySelector('header strong');
  const profileHandle = profilePopover.querySelector('header span');
  const profileDialog = app.querySelector('[data-profile-dialog]');
  const profileForm = app.querySelector('[data-profile-form]');
  const profileAvatarInput = app.querySelector('[data-profile-avatar-input]');
  const profileAvatarPreview = app.querySelector('[data-profile-avatar-preview]');
  const profileError = app.querySelector('[data-profile-error]');
  let profilePreviewUrl = '';
  let pendingProfileAvatarFile = null;
  let pendingProfileAvatarCrop = null;

  const syncCurrentUserUI = (user) => {
    if (!user) return;
    if (profileName.textContent !== user.display_name) profileName.textContent = user.display_name;
    const handle = '@' + user.username;
    if (profileHandle.textContent !== handle) profileHandle.textContent = handle;
    app.querySelectorAll('.user-avatar').forEach((avatar) => setAvatar(avatar, user.avatar, user.display_name, user.id));
  };

  const clearProfilePreviewUrl = () => {
    if (profilePreviewUrl) URL.revokeObjectURL(profilePreviewUrl);
    profilePreviewUrl = '';
  };

  const { closeAvatarCrop, closeOpenAvatarCrop, applyAvatarCrop } = window.TaktAvatarCrop({
    app, profileAvatarInput, profileError, openAppDialog, tr, showToast,
    setPendingAvatar(file, crop) { pendingProfileAvatarFile = file; pendingProfileAvatarCrop = crop; },
    updatePreview(blob) {
      clearProfilePreviewUrl();
      profilePreviewUrl = URL.createObjectURL(blob);
      setAvatar(profileAvatarPreview, profilePreviewUrl, profileForm.elements.display_name.value);
    },
  });

  const openProfileSettings = () => {
    const user = getCurrentUser();
    if (!user) return;
    profilePopover.hidden = true;
    clearProfilePreviewUrl();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    profileAvatarInput.value = '';
    profileForm.elements.display_name.value = user.display_name || '';
    profileForm.elements.username.value = `@${user.username || ''}`;
    profileForm.elements.bio.value = user.bio || '';
    profileError.hidden = true;
    setAvatar(profileAvatarPreview, user.avatar, user.display_name, user.id);
    app.querySelector('[data-remove-profile-avatar]').hidden = !isAvatarImage(user.avatar);
    openAppDialog(profileDialog);
    if (!mobileLayoutPreference.matches) window.setTimeout(() => {
      if (profileDialog.open) profileForm.elements.display_name.focus();
    }, 30);
  };

  const viewProfileAvatar = () => {
    const user = getCurrentUser();
    openStandaloneMedia({
      trigger: profileAvatarPreview,
      url: profilePreviewUrl || user?.avatar,
      title: tr('Фотография профиля', 'Profile photo'),
      download: `${user?.username || 'profile'}-avatar`,
    });
  };

  const saveProfileSettings = async () => {
    const submit = app.querySelector('[data-profile-save]');
    submit.disabled = true;
    profileError.hidden = true;
    try {
      let payload = await requestJson('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: profileForm.elements.display_name.value,
          bio: profileForm.elements.bio.value,
        }),
      });
      const avatarFile = pendingProfileAvatarFile;
      if (avatarFile) {
        const form = new FormData(); form.append('file', avatarFile);
        if (avatarFile.type === 'image/gif' && pendingProfileAvatarCrop) {
          form.append('crop_x', pendingProfileAvatarCrop.x.toFixed(4));
          form.append('crop_y', pendingProfileAvatarCrop.y.toFixed(4));
          form.append('crop_size', pendingProfileAvatarCrop.size.toFixed(4));
        }
        payload = await requestJson('/api/profile/avatar', { method: 'PUT', body: form });
      }
      updateCurrentUser(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileDialog.close();
      showToast(tr('Настройки сохранены', 'Settings saved'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { submit.disabled = false; }
  };

  const removeProfileAvatar = async () => {
    const remove = app.querySelector('[data-remove-profile-avatar]');
    remove.disabled = true;
    profileError.hidden = true;
    try {
      const payload = await requestJson('/api/profile/avatar', { method: 'DELETE' });
      updateCurrentUser(payload.user);
      pendingProfileAvatarFile = null;
      pendingProfileAvatarCrop = null;
      clearProfilePreviewUrl();
      profileAvatarInput.value = '';
      setAvatar(profileAvatarPreview, payload.user.avatar, payload.user.display_name, payload.user.id);
      remove.hidden = true;
      showToast(tr('Аватар удалён', 'Avatar removed'));
    } catch (error) {
      profileError.textContent = error.message;
      profileError.hidden = false;
    } finally { remove.disabled = false; }
  };

  profileForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveProfileSettings();
  });

  profileDialog.addEventListener('close', () => {
    closeOpenAvatarCrop();
    pendingProfileAvatarFile = null;
    pendingProfileAvatarCrop = null;
    clearProfilePreviewUrl();
  });

  const closeProfileSettings = () => {
    clearProfilePreviewUrl();
    profileDialog.close();
  };
  const chooseProfileAvatar = () => profileAvatarInput.click();

  return { syncCurrentUserUI, openProfileSettings, closeProfileSettings, chooseProfileAvatar, viewProfileAvatar,
    closeAvatarCrop, applyAvatarCrop, removeProfileAvatar };
};
})();
