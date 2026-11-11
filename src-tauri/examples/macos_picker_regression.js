if (!window.__taktPickerAudit) {
  window.__taktPickerAudit=true;
  (async()=>{
    const report=stage=>fetch('/__audit/wk-picker/'+encodeURIComponent(stage));
    const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    const wait=async predicate=>{for(let i=0;i<160;i++){if(predicate())return;await pause(50);}throw Error('wait');};
    try {
      await wait(()=>document.querySelector('.view-card[data-chat-id="1"]'));
      await report('chat-ready');
      document.documentElement.dataset.nativePlatform='macos';
      document.documentElement.dataset.appShell='native';
      document.querySelector('.view-card[data-chat-id="1"]').click();
      await wait(()=>document.querySelector('[data-message-input]')?.isContentEditable);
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
    }catch(error){await report('fail-'+String(error.message));}
  })();
}
