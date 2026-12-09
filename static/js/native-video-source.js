(() => {
'use strict';

window.TaktNativeVideoSource = ({
  packagedAndroid, packagedMac, isNativeApiResource, getRenderToken,
}) => {
  let viewerVideoBlobUrl = '';
  let viewerVideoAbortController = null;
  const streamNativeVideoSource = (source) => {
    if (!packagedAndroid || !isNativeApiResource(source)) return source;
    const url = new URL(source, location.href);
    // Same original bytes, but bound the first native read even when Android's
    // media loader omits Range. Never wait for the entire original in memory.
    if (!url.searchParams.has('playback')) url.searchParams.set('playback', 'original');
    return url.href;
  };
  const fetchMacVideoBlobSource = async (source, signal) => {
    const url = new URL(source, location.href);
    url.searchParams.set('__takt_native_complete', '1');
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal });
    if (!response.ok || !String(response.headers.get('content-type') || '').toLowerCase().startsWith('video/')) {
      throw new Error('Native video is unavailable');
    }
    return URL.createObjectURL(await response.blob());
  };
  const releaseViewerVideoSource = () => {
    viewerVideoAbortController?.abort();
    viewerVideoAbortController = null;
    if (viewerVideoBlobUrl) URL.revokeObjectURL(viewerVideoBlobUrl);
    viewerVideoBlobUrl = '';
  };
  const prepareViewerVideoSource = async (item, token, signal) => {
    releaseViewerVideoSource();
    if (!packagedMac || !isNativeApiResource(item.url)) return streamNativeVideoSource(item.url);
    const controller = new AbortController();
    viewerVideoAbortController = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    // WKWebView does not reliably hand a custom URI scheme to AVFoundation.
    // Fetch the server-normalized MP4 through the authenticated native bridge,
    // then give WebKit a local blob it can seek and decode normally.
    let objectUrl;
    try { objectUrl = await fetchMacVideoBlobSource(item.url, controller.signal); }
    finally {
      signal?.removeEventListener('abort', cancel);
      if (viewerVideoAbortController === controller) viewerVideoAbortController = null;
    }
    if (token !== getRenderToken() || controller.signal.aborted) {
      URL.revokeObjectURL(objectUrl);
      return '';
    }
    viewerVideoBlobUrl = objectUrl;
    return objectUrl;
  };

  return { streamNativeVideoSource, fetchMacVideoBlobSource, releaseViewerVideoSource, prepareViewerVideoSource };
};
})();
