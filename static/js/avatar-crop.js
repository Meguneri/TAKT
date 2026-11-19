(() => {
'use strict';

window.TaktAvatarCrop = ({
  app, profileAvatarInput, profileError, openAppDialog, tr, showToast, setPendingAvatar, updatePreview,
}) => {
  const avatarCropDialog = app.querySelector('[data-avatar-crop-dialog]');
  const avatarCropViewport = app.querySelector('[data-avatar-crop-viewport]');
  const avatarCropImage = app.querySelector('[data-avatar-crop-image]');
  const avatarCropZoom = app.querySelector('[data-avatar-crop-zoom]');
  let avatarCropSourceUrl = '';
  let avatarCropState = null;
  let avatarCropDrag = null;

  const clearAvatarCropSource = () => {
    if (avatarCropSourceUrl) URL.revokeObjectURL(avatarCropSourceUrl);
    avatarCropSourceUrl = '';
    avatarCropState = null;
    avatarCropDrag = null;
    avatarCropViewport.classList.remove('is-dragging');
    avatarCropImage.removeAttribute('src');
    profileAvatarInput.value = '';
  };

  const avatarCropGeometry = () => {
    if (!avatarCropState) return null;
    const size = avatarCropViewport.clientWidth;
    if (!size) return null;
    const baseScale = Math.max(size / avatarCropState.naturalWidth, size / avatarCropState.naturalHeight);
    const scale = baseScale * avatarCropState.zoom;
    const width = avatarCropState.naturalWidth * scale;
    const height = avatarCropState.naturalHeight * scale;
    const maxX = Math.max(0, (width - size) / 2);
    const maxY = Math.max(0, (height - size) / 2);
    avatarCropState.offsetX = Math.max(-maxX, Math.min(maxX, avatarCropState.offsetX));
    avatarCropState.offsetY = Math.max(-maxY, Math.min(maxY, avatarCropState.offsetY));
    return { size, scale, width, height };
  };

  const renderAvatarCrop = () => {
    const geometry = avatarCropGeometry();
    if (!geometry) return;
    avatarCropImage.style.width = `${geometry.width}px`;
    avatarCropImage.style.height = `${geometry.height}px`;
    avatarCropImage.style.transform = `translate(-50%, -50%) translate(${avatarCropState.offsetX}px, ${avatarCropState.offsetY}px)`;
  };

  const openAvatarCrop = (file) => {
    clearAvatarCropSource();
    avatarCropSourceUrl = URL.createObjectURL(file);
    avatarCropState = { file, naturalWidth: 0, naturalHeight: 0, zoom: 1, offsetX: 0, offsetY: 0 };
    avatarCropZoom.value = '1';
    avatarCropImage.onload = () => {
      if (!avatarCropState) return;
      avatarCropState.naturalWidth = avatarCropImage.naturalWidth;
      avatarCropState.naturalHeight = avatarCropImage.naturalHeight;
      openAppDialog(avatarCropDialog);
      window.requestAnimationFrame(() => {
        renderAvatarCrop();
        avatarCropViewport.focus();
      });
    };
    avatarCropImage.onerror = () => {
      clearAvatarCropSource();
      profileError.textContent = tr('Не удалось открыть изображение', 'Could not open the image');
      profileError.hidden = false;
    };
    avatarCropImage.src = avatarCropSourceUrl;
  };

  const closeAvatarCrop = () => {
    if (avatarCropDialog.open) avatarCropDialog.close();
    else clearAvatarCropSource();
  };

  const canvasBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

  const applyAvatarCrop = async () => {
    const geometry = avatarCropGeometry();
    if (!geometry || !avatarCropState) return;
    const applyButton = app.querySelector('[data-action="apply-avatar-crop"]');
    applyButton.disabled = true;
    try {
      const sourceSize = geometry.size / geometry.scale;
      const sourceX = Math.max(0, Math.min(avatarCropState.naturalWidth - sourceSize,
        avatarCropState.naturalWidth / 2 - sourceSize / 2 - avatarCropState.offsetX / geometry.scale));
      const sourceY = Math.max(0, Math.min(avatarCropState.naturalHeight - sourceSize,
        avatarCropState.naturalHeight / 2 - sourceSize / 2 - avatarCropState.offsetY / geometry.scale));
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 720;
      const context = canvas.getContext('2d');
      if (!context) throw new Error(tr('Не удалось подготовить фотографию', 'Could not prepare the photo'));
      context.drawImage(avatarCropImage, sourceX, sourceY, sourceSize, sourceSize, 0, 0, canvas.width, canvas.height);
      let blob = await canvasBlob(canvas, 'image/webp', .9);
      if (!blob) blob = await canvasBlob(canvas, 'image/png');
      if (!blob) throw new Error(tr('Не удалось подготовить фотографию', 'Could not prepare the photo'));
      if (avatarCropState.file.type === 'image/gif') {
        // Upload the original animation together with its crop rectangle. Canvas is
        // used only for this immediate preview; encoding it would discard all but
        // the currently visible GIF frame.
        setPendingAvatar(avatarCropState.file, { x: sourceX, y: sourceY, size: sourceSize });
      } else {
        const extension = blob.type === 'image/png' ? 'png' : 'webp';
        setPendingAvatar(new File([blob], `avatar.${extension}`, { type: blob.type, lastModified: Date.now() }), null);
      }
      updatePreview(blob);
      closeAvatarCrop();
    } catch (error) {
      showToast(error.message);
    } finally {
      applyButton.disabled = false;
    }
  };

  profileAvatarInput.addEventListener('change', () => {
    const file = profileAvatarInput.files?.[0];
    if (!file) return;
    profileError.hidden = true;
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      profileAvatarInput.value = '';
      profileError.textContent = tr('Подойдут JPG, PNG, WebP или GIF', 'Use JPG, PNG, WebP, or GIF');
      profileError.hidden = false;
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      profileAvatarInput.value = '';
      profileError.textContent = tr('Изображение больше 4 МБ', 'The image is larger than 4 MB');
      profileError.hidden = false;
      return;
    }
    openAvatarCrop(file);
  });

  avatarCropZoom.addEventListener('input', () => {
    if (!avatarCropState) return;
    avatarCropState.zoom = Number(avatarCropZoom.value);
    renderAvatarCrop();
  });

  avatarCropViewport.addEventListener('pointerdown', (event) => {
    if (!avatarCropState) return;
    event.preventDefault();
    avatarCropDrag = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      offsetX: avatarCropState.offsetX,
      offsetY: avatarCropState.offsetY,
    };
    avatarCropViewport.classList.add('is-dragging');
    avatarCropViewport.setPointerCapture(event.pointerId);
  });

  avatarCropViewport.addEventListener('pointermove', (event) => {
    if (!avatarCropState || !avatarCropDrag || avatarCropDrag.pointerId !== event.pointerId) return;
    avatarCropState.offsetX = avatarCropDrag.offsetX + event.clientX - avatarCropDrag.clientX;
    avatarCropState.offsetY = avatarCropDrag.offsetY + event.clientY - avatarCropDrag.clientY;
    renderAvatarCrop();
  });

  const finishAvatarCropDrag = (event) => {
    if (!avatarCropDrag || avatarCropDrag.pointerId !== event.pointerId) return;
    if (avatarCropViewport.hasPointerCapture(event.pointerId)) avatarCropViewport.releasePointerCapture(event.pointerId);
    avatarCropDrag = null;
    avatarCropViewport.classList.remove('is-dragging');
  };

  avatarCropViewport.addEventListener('pointerup', finishAvatarCropDrag);
  avatarCropViewport.addEventListener('pointercancel', finishAvatarCropDrag);
  avatarCropViewport.addEventListener('keydown', (event) => {
    if (!avatarCropState || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const distance = event.shiftKey ? 12 : 4;
    if (event.key === 'ArrowLeft') avatarCropState.offsetX -= distance;
    if (event.key === 'ArrowRight') avatarCropState.offsetX += distance;
    if (event.key === 'ArrowUp') avatarCropState.offsetY -= distance;
    if (event.key === 'ArrowDown') avatarCropState.offsetY += distance;
    renderAvatarCrop();
  });

  window.addEventListener('resize', () => {
    if (avatarCropDialog.open) renderAvatarCrop();
  });

  avatarCropDialog.addEventListener('close', clearAvatarCropSource);

  const closeOpenAvatarCrop = () => { if (avatarCropDialog.open) avatarCropDialog.close(); };

  return { closeAvatarCrop, closeOpenAvatarCrop, applyAvatarCrop };
};
})();
