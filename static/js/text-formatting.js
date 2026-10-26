(() => {
  'use strict';
  const openDialogs = new Set();
  const marks = [['**','bold'],['__','underline'],['~~','strike'],['||','spoiler'],['*','italic'],['`','code']];
  const safeLink = value => { try { const url=new URL(value); return !url.username&&!url.password&&['https:','http:'].includes(url.protocol) ? url.href : ''; } catch { return ''; } };
  const parse = (value, depth=0) => {
    const text=String(value||''), result=[]; let plain='', index=0, closingIndex=0;
    const closings=[],linkTargets=new Map();
    for(let i=0;i<text.length;i++){if(text[i]==='\\'){i++;continue;}if(text[i]===']')closings.push(i);}
    for(const match of text.matchAll(/\]\(([^\s)]+)\)/g))linkTargets.set(match.index,{end:match.index+match[0].length,url:safeLink(match[1])});
    const flush=()=>{if(plain){result.push({type:'text',text:plain});plain='';}};
    while(index<text.length){
      if(depth>=6){plain+=text.slice(index);break;}
      const rest=text.slice(index), emoji=rest.match(/^:hots_[a-z]+_[a-z]+:/), url=rest.match(/^(?:https?:\/\/|mailto:)[^\s<>]+/i);
      if(rest[0]==='\\'&&/[\[\]\\*_~|`]/.test(rest[1]||'')){plain+=rest[1];index+=2;continue;}
      if(emoji||url){const token=(emoji||url)[0];plain+=token;index+=token.length;continue;}
      if(rest.startsWith('***')){const end=text.indexOf('***',index+3);if(end>index+3){flush();result.push({type:'bold',children:[{type:'italic',children:parse(text.slice(index+3,end),depth+1)}]});index=end+3;continue;}}
      if(rest.startsWith('```')){const end=text.indexOf('```',index+3);if(end>index+3){flush();result.push({type:'pre',text:text.slice(index+3,end).replace(/^\n|\n$/g,'')});index=end+3;continue;}}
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
  const render = (parent,value,appendPlain=(node,text)=>node.append(document.createTextNode(text))) => {
    const append=(target,nodes,inLink=false)=>nodes.forEach(item=>{
      if(item.type==='text'){if(inLink)target.append(document.createTextNode(item.text));else appendPlain(target,item.text);return;}
      const tags={bold:'strong',italic:'em',underline:'u',strike:'s',code:'code',pre:'code',quote:'span',spoiler:'button',link:'a'};
      const node=document.createElement(tags[item.type]||'span');node.className=`text-format-${item.type}`;
      if(item.type==='link'){node.href=item.url;node.target='_blank';node.rel='noopener noreferrer';}
      let content=node;
      if(item.type==='spoiler'){node.type='button';node.setAttribute('aria-label','Скрытый текст');node.setAttribute('aria-expanded','false');content=document.createElement('span');content.className='text-format-spoiler-content';node.append(content);node.addEventListener('click',event=>{const expanded=node.getAttribute('aria-expanded')==='true';if(expanded&&event.target.closest('a'))return;event.preventDefault();event.stopPropagation();node.setAttribute('aria-expanded',String(!expanded));});}
      if(item.children)append(content,item.children,inLink||item.type==='link');else content.textContent=item.text;
      target.append(node);
    });
    append(parent,parse(value));return parent;
  };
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
  const bind = (input,{onChange=()=>{},notify=()=>{},owner=()=>''}={}) => {
    if(!input||input.dataset.formattingBound)return;input.dataset.formattingBound='true';
    const labels={bold:'Жирный',italic:'Курсив',underline:'Подчёркнутый',strike:'Зачёркнутый',code:'Моноширинный',pre:'Блок кода',quote:'Цитата',spoiler:'Скрытый',link:'Ссылка',clear:'Без форматирования'};
    const toolbar=document.createElement('div');toolbar.className='text-formatting-toolbar';toolbar.hidden=true;toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','Форматирование текста');
    const toggle=document.createElement('button');toggle.type='button';toggle.className='text-formatting-toggle';toggle.textContent='Aa';toggle.title='Форматирование текста';toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-expanded','false');
    const row=input.closest('.composer-row');
    if(row){row.before(toolbar);row.insertBefore(toggle,row.querySelector('.emoji-button')||input);}else{input.before(toolbar,toggle);}
    const preview=document.createElement('div');preview.className='text-formatting-preview';preview.hidden=true;toolbar.after(preview);
    const refresh=()=>{preview.replaceChildren();preview.hidden=toolbar.hidden||!parse(input.value).some(node=>node.type!=='text');if(!preview.hidden)render(preview,input.value);};
    const apply=(kind,href='')=>{
      if(input.disabled||input.readOnly)return;
      const start=input.selectionStart,end=input.selectionEnd,result=transform(input.value,start,end,kind,href);if(!result)return;
      input.focus({preventScroll:true});input.setSelectionRange(result.from,result.to);
      const inserted=document.execCommand?.('insertText',false,result.replacement);
      if(!inserted){input.setRangeText(result.replacement,result.from,result.to,'end');input.dispatchEvent(new Event('input',{bubbles:true}));}
      input.setSelectionRange(result.start,result.end);onChange();refresh();
    };
    const chooseLink=()=>{
      const range={start:input.selectionStart,end:input.selectionEnd,value:input.value,owner:owner()};
      const dialog=document.createElement('dialog');dialog.className='text-format-link-dialog';
      const form=document.createElement('form');form.method='dialog';const label=document.createElement('label');label.textContent='Ссылка';const field=document.createElement('input');field.type='url';field.placeholder='https://';field.required=true;label.append(field);
      const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Отмена';cancel.addEventListener('click',()=>dialog.close());
      const save=document.createElement('button');save.type='submit';save.textContent='Добавить';form.append(label,cancel,save);dialog.append(form);document.body.append(dialog);openDialogs.add(dialog);
      form.addEventListener('submit',event=>{event.preventDefault();if(!safeLink(field.value)){notify('Укажите ссылку http:// или https://');return;}if(input.isConnected&&input.value===range.value&&!input.disabled&&range.owner===owner()){input.setSelectionRange(range.start,range.end);apply('link',field.value);}dialog.close();});
      dialog.addEventListener('close',()=>{openDialogs.delete(dialog);dialog.remove();if(!dialog.dataset.cancelFocus&&input.isConnected&&!input.disabled&&range.owner===owner())input.focus({preventScroll:true});},{once:true});dialog.showModal();field.focus();
    };
    for(const[kind,label]of Object.entries(labels)){const button=document.createElement('button');button.type='button';button.textContent=label;button.dataset.textFormat=kind;button.addEventListener('pointerdown',event=>event.preventDefault());button.addEventListener('click',event=>{event.stopPropagation();kind==='link'?chooseLink():apply(kind);});toolbar.append(button);}
    toolbar.addEventListener('keydown',event=>event.stopPropagation());toggle.addEventListener('click',event=>{event.stopPropagation();toolbar.hidden=!toolbar.hidden;toggle.setAttribute('aria-expanded',String(!toolbar.hidden));refresh();input.focus({preventScroll:true});});
    input.addEventListener('input',refresh);
    input.addEventListener('keydown',event=>{
      if(event.isComposing||!(event.ctrlKey||event.metaKey)||event.altKey)return;
      const key=/^Key[A-Z]$/.test(event.code)?event.code.slice(3).toLowerCase():event.code==='Period'?'.':event.key.toLowerCase(),kind=event.shiftKey?({x:'strike',m:'code',p:'spoiler',n:'clear','.':'quote'})[key]:({b:'bold',i:'italic',u:'underline',k:'link'})[key];
      if(!kind)return;event.preventDefault();event.stopImmediatePropagation();kind==='link'?chooseLink():apply(kind);
    },true);
    return {apply,refresh};
  };
  window.TaktTextFormatting={parse,plain,render,transform,bind,safeLink,reset(){for(const dialog of openDialogs){dialog.dataset.cancelFocus='true';dialog.close();}}};
})();
