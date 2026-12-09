if (!window.__taktPickerAudit) {
  window.__taktPickerAudit=true;
  (async()=>{
    const report=stage=>fetch('/__audit/wk-picker/'+encodeURIComponent(stage), {cache:'no-store'});
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const wait=async predicate=>{for(let i=0;i<160;i++){if(predicate())return;await pause(50);}throw Error('wait');};
    try {
      await report('starting');
      if (document.documentElement.dataset.nativePlatform !== 'macos') throw Error('native-shell-not-initialized');
      await wait(()=>document.querySelector('.view-card[data-chat-id="1"]'));
      await report('chat-ready');
      document.querySelector('.view-card[data-chat-id="1"]').click();
      await wait(()=>document.querySelector('[data-message-input]')?.isContentEditable);
      const selectTab = name => document.querySelector(`[data-media-tab="${name}"]`).click();
      const hotsImages = () => [...document.querySelectorAll('[data-media-results] img.hots-emoji')];
      const loaded = image => image?.complete && image.naturalWidth > 0;
      const hotsCount = window.TaktHotsCatalog.heroes.length * window.TaktHotsCatalog.emotions.length;
      for(let round=0;round<3;round++){
        const start=performance.now();
        document.querySelector('[data-action="emoji"]').click();
        await report('emoji-clicked');
        await wait(()=>!document.querySelector('[data-media-picker]').hidden);
        await pause(80);
        if(performance.now()-start>2000)throw Error('emoji-open-too-slow');
        if(document.querySelectorAll('.emoji-option').length<300)throw Error('emoji-catalog-missing');
        const sections=[...document.querySelectorAll('[data-emoji-section]')];
        sections.at(-1).scrollIntoView({block:'center'});await pause(100);
        if(sections.at(-1).getBoundingClientRect().height<40)throw Error('last-category-collapsed');
        const search=document.querySelector('[data-media-search]');
        await report('before-hots');
        const hotsStart = performance.now();
        if (round === 1) {
          document.querySelector('[data-media-tab="emoji"]')
            .dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true, cancelable:true}));
        } else {
          selectTab('hots');
        }
        await report('hots-clicked');
        if (hotsImages().length !== hotsCount) throw Error('hots-catalog-incomplete');
        await wait(() => loaded(hotsImages()[0]));
        if (!hotsImages()[0].src.startsWith('data:image/png;base64,')) throw Error('hots-native-frame-missing');
        if (performance.now() - hotsStart > 2000) throw Error('hots-open-too-slow');
        const lastHots = hotsImages().at(-1);
        if (getComputedStyle(lastHots.closest('.emoji-section')).contentVisibility !== 'visible') {
          throw Error('hots-sections-must-stay-in-the-accessibility-tree');
        }
        const results = document.querySelector('[data-media-results]');
        results.scrollTop += lastHots.getBoundingClientRect().top - results.getBoundingClientRect().top;
        await wait(() => loaded(lastHots));
        await report('hots-scrolled');
        search.focus({preventScroll:true});
        search.value='fenix';search.dispatchEvent(new Event('input',{bubbles:true}));
        await report('hots-search-entered');
        await wait(() => hotsImages().length === window.TaktHotsCatalog.emotions.length && loaded(hotsImages()[0]));
        await report('hots-filtered');
        const hotsButton = hotsImages()[0].closest('button');
        hotsButton.focus({preventScroll:true});
        hotsButton.dispatchEvent(new KeyboardEvent('keydown', {key:'F10', shiftKey:true, bubbles:true, cancelable:true}));
        await wait(() => document.querySelector('.media-favorite-menu'));
        await report('hots-menu-open');
        hotsButton.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
        await wait(() => !document.querySelector('.media-favorite-menu'));
        selectTab('sticker');
        await report('sticker-clicked');
        await wait(() => loaded(document.querySelector('[data-hero-sticker] img')));
        selectTab('emoji');
        search.value='heart';search.dispatchEvent(new Event('input',{bubbles:true}));
        await pause(350);
        document.querySelector('[data-media-tab="gif"]').click();
        await report('gif-clicked');
        await pause(150);
        document.querySelector('[data-media-tab="emoji"]').click();
        await pause(150);
        document.querySelector('[data-action="emoji"]').click();
        await pause(250);
      }
      await report('pass');
    }catch(error){await report('fail-'+String(error.message).replace(/[^a-z0-9-]+/gi, '-').slice(0, 100));}
  })();
}
