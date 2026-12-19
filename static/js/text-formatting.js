(() => {
  'use strict';
  const openDialogs = new Set();
  const marks = [['**','bold'],['__','underline'],['~~','strike'],['||','spoiler'],['*','italic']];
  const safeLink = value => { try { const url=new URL(value); return !url.username&&!url.password&&['https:','http:'].includes(url.protocol) ? url.href : ''; } catch { return ''; } };
  const parse = (value, depth=0) => {
    const text=String(value||''), result=[]; let plain='', index=0, closingIndex=0;
    // Most chat messages have no formatting. Keep each plain run intact,
    // especially when previewing the same text in the sidebar and the chat.
    if(!text)return result;
    const links=text.includes('](');
    if(depth>=6||(!links&&!/[\\*`]|__|~~|\|\||(?:^|\n)> /.test(text)))return [{type:'text',text}];
    const tokenStart=links?/[\\*`\[~|_:>hm]/gi:/[\\*`~|_:>hm]/gi;
    const closings=[],linkTargets=new Map();
    if(links)for(let i=0;i<text.length;i++){if(text[i]==='\\'){i++;continue;}if(text[i]===']')closings.push(i);}
    if(links)for(const match of text.matchAll(/\]\(([^\s)]+)\)/g))linkTargets.set(match.index,{end:match.index+match[0].length,url:safeLink(match[1])});
    const flush=()=>{if(plain){result.push({type:'text',text:plain});plain='';}};
    while(index<text.length){
      tokenStart.lastIndex=index;
      const next=tokenStart.exec(text);
      if(!next){plain+=text.slice(index);break;}
      if(next.index>index){plain+=text.slice(index,next.index);index=next.index;}
      const rest=text.slice(index), emoji=rest[0]===':'&&rest.match(/^:(?:hots|takt)_[a-z]+_[a-z]+:/), url=/[hm]/i.test(rest[0])&&rest.match(/^(?:https?:\/\/|mailto:)[^\s<>]+/i);
      if(rest[0]==='\\'&&/[\[\]\\*_~|`>]/.test(rest[1]||'')){plain+=rest[1];index+=2;continue;}
      if(emoji||url){const token=(emoji||url)[0];plain+=token;index+=token.length;continue;}
      if(rest.startsWith('***')){const end=text.indexOf('***',index+3);if(end>index+3){flush();result.push({type:'bold',children:[{type:'italic',children:parse(text.slice(index+3,end),depth+1)}]});index=end+3;continue;}}
      if(rest[0]==='`'){
        const fence=rest.match(/^`+/)[0];let end=text.indexOf(fence,index+fence.length);
        while(end>=0&&(text[end-1]==='`'||text[end+fence.length]==='`'))end=text.indexOf(fence,end+fence.length);
        if(end>index+fence.length){
          flush();let body=text.slice(index+fence.length,end);
          const pre=fence.length>=3&&(body.startsWith('\n')||fence.length===3);
          if(pre)body=body.replace(/^\n|\n$/g,'');
          else if(body.startsWith(' ')&&body.endsWith(' ')&&/[^ ]/.test(body))body=body.slice(1,-1);
          result.push({type:pre?'pre':'code',text:body});index=end+fence.length;continue;
        }
        // An unmatched fence is literal text, rather than several shorter
        // delimiters that could accidentally consume the following message.
        plain+=fence;index+=fence.length;continue;
      }
      if((index===0||text[index-1]==='\n')&&rest.startsWith('> ')){
        const match=rest.match(/^> [^\n]*(?:\n> [^\n]*)*/)[0];flush();result.push({type:'quote',children:parse(match.replace(/^> /gm,''),depth+1)});index+=match.length;continue;
      }
      while(closingIndex<closings.length&&closings[closingIndex]<=index)closingIndex++;
      const closing=closings[closingIndex],link=linkTargets.get(closing);
      if(rest[0]==='['&&closing>index+1&&link){
        if(link.url){flush();const label=text.slice(index+1,closing).replace(/\\([\[\]\\])/g,'$1');result.push({type:'link',children:parse(label,depth+1),url:link.url});}
        else plain+=text.slice(index,link.end);
        index=link.end;continue;
      }
      let matched=false;
      for(const[mark,type]of marks){
        if(!rest.startsWith(mark))continue;
        let end=text.indexOf(mark,index+mark.length);
        while(end>=0){let slashes=0;for(let i=end-1;i>=0&&text[i]==='\\';i--)slashes++;
          if(slashes%2){end=text.indexOf(mark,end+mark.length);continue;}
          if(mark==='*'&&(text[end-1]==='*'||text[end+1]==='*')){end=text.indexOf(mark,end+1);continue;}
          if(mark==='**'&&text[end+2]==='*')end++;
          break;
        }
        if(end<=index+mark.length)continue;
        flush();const body=text.slice(index+mark.length,end);
        result.push(type==='code'?{type,text:body}:{type,children:parse(body,depth+1)});
        index=end+mark.length;matched=true;break;
      }
      if(!matched){plain+=text[index];index++;}
    }
    flush();return result;
  };
  const plain = (nodes, options={}) => nodes.map(node=>node.type==='spoiler'&&options.hideSpoilers
    ? (options.hiddenLabel||'Скрытый текст') : node.children?plain(node.children,options):node.text||'').join('');
  const renderParsed = (parent,nodes,appendPlain=(node,text)=>node.append(document.createTextNode(text)),options={}) => {
    const append=(target,nodes,inLink=false)=>nodes.forEach(item=>{
      if(item.type==='text'){if(inLink)target.append(document.createTextNode(item.text));else appendPlain(target,item.text);return;}
      if(options.summary&&item.type==='spoiler'){appendPlain(target,options.hiddenLabel||'Скрытый текст');return;}
      const tags={bold:'strong',italic:'em',underline:'u',strike:'s',code:'code',pre:'code',quote:'span',spoiler:'button',link:'a'};
      const node=document.createElement(options.summary&&['link','quote','pre'].includes(item.type)?'span':tags[item.type]||'span');node.className=`text-format-${item.type}`;
      if(item.type==='link'&&!options.summary){node.href=item.url;node.target='_blank';node.rel='noopener noreferrer';}
      let content=node;
      if(item.type==='spoiler'){node.type='button';node.setAttribute('aria-label','Скрытый текст');node.setAttribute('aria-expanded','false');content=document.createElement('span');content.className='text-format-spoiler-content';node.append(content);node.addEventListener('click',event=>{const expanded=node.getAttribute('aria-expanded')==='true';if(expanded&&event.target.closest('a'))return;event.preventDefault();event.stopPropagation();node.setAttribute('aria-expanded',String(!expanded));});}
      if(item.children)append(content,item.children,inLink||item.type==='link');else content.textContent=item.text;
      target.append(node);
    });
    append(parent,nodes);return parent;
  };
  const render = (parent,value,appendPlain,options) => renderParsed(parent,parse(value),appendPlain,options);
  const transform = (value,start,end,kind,href='') => {
    const selected=value.slice(start,end), delimiters={bold:'**',italic:'*',underline:'__',strike:'~~',spoiler:'||',code:'`',pre:'```'};
    let replacement=selected, inset=0, selectionEnd, from=start, to=end;
    if(kind==='clear')replacement=plain(parse(selected));
    else if(kind==='quote'){replacement=selected.split('\n').map(line=>`> ${line}`).join('\n');inset=2;selectionEnd=start+replacement.length;}
    else if(kind==='link'){const url=safeLink(href);if(!url)return null;const label=(selected||url).replace(/[\[\]\\]/g,'\\$&');replacement=`[${label}](${url.replace(/\(/g,'%28').replace(/\)/g,'%29')})`;inset=1;selectionEnd=start+1+label.length;}
    else if(delimiters[kind]){const mark=delimiters[kind];
      if(selected.startsWith(mark)&&selected.endsWith(mark)&&selected.length>=mark.length*2)replacement=selected.slice(mark.length,-mark.length);
      else if(start>=mark.length&&value.slice(start-mark.length,start)===mark&&value.slice(end,end+mark.length)===mark){from-=mark.length;to+=mark.length;}
      else{replacement=`${mark}${selected}${mark}`;inset=mark.length;}
    }
    return {value:value.slice(0,from)+replacement+value.slice(to),replacement,from,to,start:from+inset,end:selectionEnd??from+replacement.length-inset};
  };
  const bindings = new WeakMap();
  let activeContext = null, nativeSelection = null, bindingEpoch = 0, listenersReady = false;
  const labels = {bold:'Жирный',italic:'Курсив',underline:'Подчёркнутый',strike:'Зачёркнутый',code:'Моноширинный',pre:'Блок кода',quote:'Цитата',spoiler:'Скрытый',link:'Добавить ссылку',clear:'Без форматирования'};
  const shortcuts = {bold:'Ctrl+B',italic:'Ctrl+I',underline:'Ctrl+U',strike:'Ctrl+Shift+X',code:'Ctrl+Shift+M',quote:'Ctrl+Shift+.',spoiler:'Ctrl+Shift+P',link:'Ctrl+K',clear:'Ctrl+Shift+N'};
  const capture = controller => ({controller,input:controller.input,value:controller.input.value,owner:controller.owner(),epoch:bindingEpoch,start:controller.input.selectionStart,end:controller.input.selectionEnd});
  const valid = range => Boolean(range && range.epoch === bindingEpoch && range.input.isConnected && !range.input.disabled && !range.input.readOnly && !range.controller.composing && range.owner === range.controller.owner() && range.value === range.input.value);
  const selected = input => Boolean(input && bindings.has(input) && !input.disabled && !input.readOnly && !bindings.get(input).composing && input.selectionEnd > input.selectionStart);
  const nativeAndroid = () => document.documentElement.dataset.appShell === 'native' && document.documentElement.dataset.nativePlatform === 'android';
  const touchSelection = () => window.matchMedia?.('(pointer: coarse), (hover: none)').matches;
  const restoreRange = range => { range.input.focus({preventScroll:true}); range.input.setSelectionRange(range.start,range.end); };
  const closeMenu = (restoreFocus=false) => {
    const context=activeContext;if(!context)return false;activeContext=null;
    context.range.controller.suppressAuto=true;context.range.controller.pendingSelection=null;window.clearTimeout(context.range.controller.selectionTimer);window.clearTimeout(context.hoverTimer);
    try { context.menu.hidePopover?.(); } catch {}
    context.menu.remove();
    if(restoreFocus&&valid(context.range))restoreRange(context.range);
    return true;
  };
  const selectionRect = range => {
    if(range.input.isRich){const rect=range.input.richEditor?.selectionRect?.();if(rect)return rect;return range.input.getBoundingClientRect();}
    const input=range.input,rect=input.getBoundingClientRect(),style=getComputedStyle(input),mirror=document.createElement('div');
    for(const key of ['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','wordSpacing','textIndent','paddingTop','paddingRight','paddingBottom','paddingLeft','borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth','boxSizing','tabSize'])mirror.style[key]=style[key];
    Object.assign(mirror.style,{position:'fixed',visibility:'hidden',pointerEvents:'none',left:`${rect.left-input.scrollLeft}px`,top:`${rect.top-input.scrollTop}px`,width:`${rect.width}px`,whiteSpace:'pre-wrap',overflowWrap:'break-word',borderStyle:'solid'});
    mirror.setAttribute('aria-hidden','true');mirror.append(document.createTextNode(range.value.slice(0,range.start)));
    const span=document.createElement('span');span.textContent=range.value.slice(range.start,range.end)||' ';mirror.append(span);document.body.append(mirror);
    const boxes=[...span.getClientRects()],visible=boxes.find(box=>box.bottom>rect.top&&box.top<rect.bottom&&box.right>rect.left&&box.left<rect.right);
    const box=visible?{left:visible.left,right:visible.right,top:Math.max(visible.top,rect.top),bottom:Math.min(visible.bottom,rect.bottom)}:rect;mirror.remove();return box;
  };
  const positionMenu = context => {
    if(activeContext!==context||!valid(context.range)){closeMenu();return;}
    const viewport=window.visualViewport,ox=viewport?.offsetLeft||0,oy=viewport?.offsetTop||0,width=viewport?.width||innerWidth,height=viewport?.height||innerHeight;
    const chrome=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--takt-window-chrome-height'))||0;
    const menu=context.menu;menu.style.maxHeight=`${Math.max(44,height-chrome-16)}px`;
    const box=menu.getBoundingClientRect(),anchor=context.point||selectionRect(context.range);
    const x=context.point?anchor.x:anchor.left;
    let y=context.point?anchor.y:anchor.top-box.height-8;
    if(!context.point&&y<oy+chrome+8)y=anchor.bottom+8;
    menu.style.left=`${Math.max(ox+8,Math.min(x,ox+width-box.width-8))}px`;
    menu.style.top=`${Math.max(oy+chrome+8,Math.min(y,oy+height-box.height-8))}px`;
    if(context.cascade&&!context.styles.hidden){
      const trigger=context.formatting.getBoundingClientRect(),panel=context.styles;
      panel.style.maxHeight=`${Math.max(44,height-chrome-16)}px`;
      const bounds=panel.getBoundingClientRect(),parent=menu.getBoundingClientRect();
      const right=parent.right+3,left=parent.left-bounds.width-3;
      panel.style.left=`${Math.max(ox+8,Math.min(right+bounds.width<=ox+width-8?right:left,ox+width-bounds.width-8))-parent.left-menu.clientLeft}px`;
      panel.style.top=`${Math.max(oy+chrome+8,Math.min(trigger.top-5,oy+height-bounds.height-8))-parent.top-menu.clientTop}px`;
    }
  };
  const openContext = (controller,{point=null,compact=false}={}) => {
    window.clearTimeout(controller.selectionTimer);
    const range=capture(controller);if(!valid(range)||range.end<=range.start)return false;
    closeMenu();
    const menu=document.createElement('div');menu.className='text-format-context';menu.dataset.textFormatContext='';menu.setAttribute('role','menu');menu.setAttribute('aria-label','Действия с выделенным текстом');menu.setAttribute('popover','manual');
    const primary=document.createElement('div'),styles=document.createElement('div');styles.hidden=true;styles.className='text-format-context-styles';
    primary.className='text-format-context-primary';
    const context={menu,range,point,primary,styles,compact,cascade:!compact&&!touchSelection()};activeContext=context;
    const action=(label,callback,hint='')=>{const button=document.createElement('button');button.type='button';button.tabIndex=-1;button.setAttribute('role','menuitem');const text=document.createElement('span');text.textContent=label;button.append(text);if(hint){const small=document.createElement('small');small.textContent=hint;button.append(small);}button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();callback();});return button;};
    if(!compact){
      for(const[kind,label,hint]of [['undo','Отменить','Ctrl+Z'],['redo','Повторить','Ctrl+Shift+Z'],['cut','Вырезать','Ctrl+X'],['copy','Копировать','Ctrl+C'],['paste','Вставить','Ctrl+V'],['selectAll','Выбрать всё','Ctrl+A']])primary.append(action(label,()=>controller.edit(kind,range),hint));
      primary.append(document.createElement('hr'));
    }
    const showStyles=()=>{if(!valid(range)){closeMenu();return;}window.clearTimeout(context.hoverTimer);primary.hidden=!context.cascade;styles.hidden=false;context.formatting.setAttribute('aria-expanded','true');positionMenu(context);};
    const hideStyles=()=>{styles.hidden=true;primary.hidden=false;context.formatting.setAttribute('aria-expanded','false');positionMenu(context);};
    const formatting=action('Форматирование',showStyles);context.formatting=formatting;formatting.dataset.formattingSubmenu='';formatting.setAttribute('aria-haspopup','menu');formatting.setAttribute('aria-expanded','false');formatting.append(document.createTextNode(' ›'));primary.append(formatting);
    const back=action('‹ Назад',hideStyles);back.className='text-format-context-back';back.hidden=context.cascade;styles.append(back);
    if(context.cascade){
      menu.classList.add('is-cascade');styles.setAttribute('role','menu');styles.setAttribute('aria-label','Форматирование');
      formatting.addEventListener('pointerenter',showStyles);
      const scheduleHide=()=>{context.hoverTimer=window.setTimeout(()=>{if(activeContext===context)hideStyles();},180);};
      formatting.addEventListener('pointerleave',scheduleHide);styles.addEventListener('pointerleave',scheduleHide);
      styles.addEventListener('pointerenter',()=>window.clearTimeout(context.hoverTimer));
      primary.addEventListener('pointerover',event=>{if(!event.target.closest('[data-formatting-submenu]'))scheduleHide();});
    }
    for(const[kind,label]of Object.entries(labels)){const button=action(label,()=>{closeMenu();kind==='link'?controller.chooseLink(range):controller.apply(kind,'',range);},shortcuts[kind]);button.dataset.textFormat=kind;styles.append(button);}
    menu.append(primary,styles);menu.addEventListener('pointerdown',event=>event.preventDefault());
    (controller.input.closest('dialog[open]')||document.body).append(menu);
    try { menu.showPopover?.(); } catch {}
    positionMenu(context);return true;
  };
  const initialize = () => {
    if(listenersReady)return;listenersReady=true;
    document.addEventListener('pointerdown',event=>{if(activeContext&&!activeContext.menu.contains(event.target))closeMenu();},true);
    document.addEventListener('keydown',event=>{
      const context=activeContext;if(!context)return;
      const inside=context.menu.contains(event.target),atInput=event.target===context.range.input;
      if(!inside&&!atInput)return;
      if(event.isComposing||event.keyCode===229||context.range.controller.composing){closeMenu();return;}
      // The touch selection affordance must not turn ordinary typing or an
      // IME candidate into a menu command while the textarea keeps focus.
      if(atInput&&context.compact&&context.styles.hidden&&!['Escape','ArrowDown','ArrowUp'].includes(event.key)){closeMenu();return;}
      if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeMenu(true);return;}
      if(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Enter',' '].includes(event.key)){
        event.preventDefault();event.stopImmediatePropagation();
        const panel=context.cascade&&context.primary.contains(document.activeElement)?context.primary:context.styles.hidden?context.primary:context.styles;
        const buttons=[...panel.querySelectorAll('button')].filter(button=>!button.hidden);
        const current=buttons.indexOf(document.activeElement);
        if(event.key==='Enter'||event.key===' '){(current>=0?buttons[current]:buttons[0])?.click();return;}
        if(event.key==='ArrowRight'&&(context.styles.hidden||panel===context.primary)){context.formatting.click();context.styles.querySelector('[data-text-format]')?.focus();return;}
        if(event.key==='ArrowLeft'&&!context.styles.hidden){context.styles.querySelector('button').click();context.formatting.focus();return;}
        buttons[(current+(event.key==='ArrowUp'?-1:1)+buttons.length)%buttons.length]?.focus();return;
      }
      if(event.key==='Tab'){closeMenu(true);return;}
      if(inside){event.preventDefault();event.stopImmediatePropagation();}else closeMenu();
    },true);
    document.addEventListener('selectionchange',()=>bindings.get(document.activeElement)?.scheduleSelection());
    window.addEventListener('resize',()=>{if(activeContext)positionMenu(activeContext);});
    window.visualViewport?.addEventListener('resize',()=>{if(activeContext)positionMenu(activeContext);});
    window.visualViewport?.addEventListener('scroll',()=>{if(activeContext)positionMenu(activeContext);});
    document.addEventListener('scroll',event=>{if(activeContext&&!activeContext.menu.contains(event.target))positionMenu(activeContext);},true);
    window.addEventListener('blur',()=>closeMenu());
  };
  const bind = (input,{onChange=()=>{},notify=()=>{},owner=()=>''}={}) => {
    if(!input||bindings.has(input))return bindings.get(input);input.dataset.formattingBound='true';initialize();
    const controller={input,owner,composing:false,selectionTimer:0,suppressAuto:false};bindings.set(input,controller);
    const apply=(kind,href='',range=capture(controller))=>{
      if(!valid(range))return false;
      if(input.isRich&&input.richEditor){
        closeMenu();restoreRange(range);
        const applied=input.richEditor.applyFormat(kind,href);
        if(applied)onChange();return Boolean(applied);
      }
      const result=transform(input.value,range.start,range.end,kind,href);if(!result)return false;
      closeMenu();restoreRange({...range,start:result.from,end:result.to});
      const inserted=document.execCommand?.('insertText',false,result.replacement);
      if(!inserted){input.setRangeText(result.replacement,result.from,result.to,'end');input.dispatchEvent(new Event('input',{bubbles:true}));}
      input.setSelectionRange(result.start,result.end);onChange();return true;
    };
    const chooseLink=(range=capture(controller))=>{
      if(!valid(range))return false;closeMenu();
      const dialog=document.createElement('dialog');dialog.className='text-format-link-dialog';
      const form=document.createElement('form');form.method='dialog';const label=document.createElement('label');label.textContent='Ссылка';const field=document.createElement('input');field.type='url';field.placeholder='https://';field.required=true;label.append(field);
      const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Отмена';cancel.addEventListener('click',()=>dialog.close());
      const save=document.createElement('button');save.type='submit';save.textContent='Добавить';form.append(label,cancel,save);dialog.append(form);document.body.append(dialog);openDialogs.add(dialog);let committed=false;
      form.addEventListener('submit',event=>{event.preventDefault();const href=safeLink(field.value);if(!href){notify('Укажите ссылку http:// или https://');return;}dialog.close();if(valid(range))committed=apply('link',href,range);});
      dialog.addEventListener('close',()=>{openDialogs.delete(dialog);dialog.remove();if(!committed&&!dialog.dataset.cancelFocus&&valid(range))restoreRange(range);},{once:true});dialog.showModal();field.focus();return true;
    };
    const edit=async(kind,range)=>{
      closeMenu();if(!valid(range))return;restoreRange(range);
      if(kind==='selectAll'){input.select();return;}
      if(kind==='paste'){
        try {
          let text,html;
          if(input.isRich&&navigator.clipboard.read){
            try {const items=await navigator.clipboard.read();for(const item of items){if(item.types.includes('text/html'))html=await(await item.getType('text/html')).text();if(item.types.includes('text/plain'))text=await(await item.getType('text/plain')).text();if(html||text!==undefined)break;}}catch{}
          }
          if(!html&&text===undefined)text=await navigator.clipboard.readText();
          if(valid(range)){
            restoreRange(range);
            if(input.isRich&&input.richEditor){if(!html||!input.richEditor.pasteHTML(html,text))input.richEditor.insertText(text||'');}
            else {const inserted=document.execCommand?.('insertText',false,text);if(!inserted){input.setRangeText(text,range.start,range.end,'end');input.dispatchEvent(new Event('input',{bubbles:true}));}}
            onChange();
          }
        }
        catch {if(valid(range)){restoreRange(range);if(!document.execCommand?.('paste'))notify('Для вставки используйте Ctrl+V или системное меню выделения');}}
        return;
      }
      if(kind==='copy'||kind==='cut'){
        let copied=false;try{copied=document.execCommand?.('copy');}catch{}
        if(!copied){try{await navigator.clipboard.writeText(input.isRich?input.richEditor.selectedText():range.value.slice(range.start,range.end));copied=true;}catch{notify('Не удалось скопировать выделенный текст');}}
        if(kind==='cut'&&copied&&valid(range)){restoreRange(range);if(input.isRich&&input.richEditor)input.richEditor.deleteSelection();else {const deleted=document.execCommand?.('insertText',false,'');if(!deleted){input.setRangeText('',range.start,range.end,'end');input.dispatchEvent(new Event('input',{bubbles:true}));}}onChange();}return;
      }
      if(input.isRich&&input.richEditor&&(kind==='undo'||kind==='redo')){input.richEditor[kind]();onChange();return;}
      document.execCommand?.(kind);onChange();
    };
    const scheduleSelection=()=>{
      // A late selectionchange still belongs to the original gesture. It
      // must not adopt a replacement draft or a different conversation.
      if (controller.pendingSelection && !valid(controller.pendingSelection)) {
        controller.pendingSelection = null;
        controller.suppressAuto = true;
      }
      window.clearTimeout(controller.selectionTimer);
      if (!activeContext && !selected(input)) { controller.pendingSelection = null; return; }
      if(controller.suppressAuto||!touchSelection()||nativeAndroid())return;
      controller.pendingSelection = capture(controller);
      controller.selectionTimer=window.setTimeout(()=>{
        const pending = controller.pendingSelection;
        controller.pendingSelection = null;
        if(controller.suppressAuto || !valid(pending)) { controller.suppressAuto = true; return; }
        if(document.activeElement!==input||!selected(input)){if(activeContext?.range.input===input)closeMenu();return;}
        if(activeContext?.range.input===input){activeContext.range=capture(controller);positionMenu(activeContext);return;}
        openContext(controller,{compact:true});
      },140);
    };
    Object.assign(controller,{apply,chooseLink,edit,scheduleSelection,refresh:()=>{if(activeContext?.range.input===input&&!valid(activeContext.range))closeMenu();}});
    input.addEventListener('input',controller.refresh);input.addEventListener('select',scheduleSelection);
    input.addEventListener('pointerdown',()=>{controller.pendingSelection=null;controller.suppressAuto=false;});
    input.addEventListener('pointerup',()=>{controller.pendingSelection=null;controller.suppressAuto=false;scheduleSelection();});
    input.addEventListener('compositionstart',()=>{controller.composing=true;closeMenu();});input.addEventListener('compositionend',()=>{controller.composing=false;});
    input.addEventListener('contextmenu',event=>{if(nativeAndroid()||!selected(input))return;event.preventDefault();event.stopPropagation();openContext(controller,{point:event.clientX||event.clientY?{x:event.clientX,y:event.clientY}:null});});
    input.addEventListener('keydown',event=>{
      if(event.isComposing||controller.composing)return;
      controller.pendingSelection=null;controller.suppressAuto=false;
      if((event.shiftKey&&event.key==='F10')||event.key==='ContextMenu'){
        if(selected(input)){event.preventDefault();event.stopImmediatePropagation();openContext(controller);}return;
      }
      if(!(event.ctrlKey||event.metaKey)||event.altKey)return;
      const key=/^Key[A-Z]$/.test(event.code)?event.code.slice(3).toLowerCase():event.code==='Period'?'.':event.key.toLowerCase(),kind=event.shiftKey?({x:'strike',m:'code',p:'spoiler',n:'clear','.':'quote'})[key]:({b:'bold',i:'italic',u:'underline',k:'link'})[key];
      if(!kind)return;event.preventDefault();event.stopImmediatePropagation();kind==='link'?chooseLink():apply(kind);
    },true);
    return controller;
  };
  window.TaktTextFormatting={parse,plain,render,renderParsed,transform,bind,safeLink,closeMenu,
    nativeSelectionAvailable(){const input=document.activeElement;if(!selected(input)||(input.isRich&&!input.contains(window.getSelection?.()?.anchorNode))){nativeSelection=null;return false;}nativeSelection=capture(bindings.get(input));return true;},
    applyNativeSelection(kind){const range=nativeSelection;if(!Object.hasOwn(labels,kind)||!valid(range)||document.activeElement!==range.input||!selected(range.input))return false;nativeSelection=null;const current={...range,start:range.input.selectionStart,end:range.input.selectionEnd};return kind==='link'?range.controller.chooseLink(current):range.controller.apply(kind,'',current);},
    reset(){bindingEpoch++;nativeSelection=null;const controller=bindings.get(document.activeElement);if(controller){controller.suppressAuto=true;controller.pendingSelection=null;window.clearTimeout(controller.selectionTimer);}closeMenu();for(const dialog of openDialogs){dialog.dataset.cancelFocus='true';dialog.close();}}
  };
})();
