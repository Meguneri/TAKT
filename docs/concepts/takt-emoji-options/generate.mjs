import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {brandPaths} from '../../../scripts/takt-brand.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const emotions=[{id:'smile',label:'Улыбка',unicode:'😄'},{id:'laugh',label:'Смех',unicode:'😂'},{id:'love',label:'Влюблён',unicode:'😍'},{id:'think',label:'Думаю',unicode:'🤔'},{id:'cool',label:'Круто',unicode:'😎'},{id:'angry',label:'Злюсь',unicode:'😡'},{id:'cry',label:'Слёзы',unicode:'😭'},{id:'wow',label:'Ого',unicode:'😮'}];
const path=(d,fill,attrs='')=>`<path d="${d}" fill="${fill}" ${attrs}/>`;
const ellipse=(x,y,rx,ry,fill,attrs='')=>`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" ${attrs}/>`;
const line=(d,color,width=5,attrs='')=>path(d,'none',`stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${attrs}`);
const group=(content,transform)=>`<g transform="${transform}">${content}</g>`;
const heart=(x,y,s,fill,stroke='none')=>group(path('M0 6C-8-3-20 3-15 14C-11 21 0 28 0 28S11 21 15 14C20 3 8-3 0 6Z',fill,`stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"`),`translate(${x} ${y}) scale(${s})`);
const drop=(x,y,s,fill,stroke='none',rot=0)=>group(path('M0 0C-3 8-10 14-10 21A10 10 0 0 0 10 21C10 14 3 8 0 0Z',fill,`stroke="${stroke}" stroke-width="2.7" stroke-linejoin="round"`),`translate(${x} ${y}) rotate(${rot}) scale(${s})`);

function warm(emotion){
 const dark='#68351E';
 const defs=`<defs><radialGradient id="face" cx=".32" cy=".22" r=".85"><stop stop-color="${emotion==='angry'?'#FFE3A4':'#FFF3B9'}"/><stop offset=".48" stop-color="${emotion==='angry'?'#FFB45E':'#FFCF63'}"/><stop offset="1" stop-color="${emotion==='angry'?'#EC7550':'#EBA33E'}"/></radialGradient><radialGradient id="blush"><stop stop-color="#F58C69" stop-opacity=".9"/><stop offset="1" stop-color="#F58C69" stop-opacity="0"/></radialGradient><linearGradient id="rose" x2=".7" y2="1"><stop stop-color="#FF9EAE"/><stop offset="1" stop-color="#EC526E"/></linearGradient><linearGradient id="water" x2=".6" y2="1"><stop stop-color="#B3EEFF"/><stop offset="1" stop-color="#54BBD7"/></linearGradient></defs>`;
 const body=ellipse(64,66,52,52,'#B66D2C','opacity=".22"')+ellipse(64,62,52,52,'url(#face)')+line('M27 39Q43 17 72 23','#FFF5D3',5.2,'opacity=".85"')+ellipse(31,74,14,10,'url(#blush)')+ellipse(97,74,14,10,'url(#blush)');
 const eye=(x,y=56)=>ellipse(x,y,7.4,10.3,dark)+ellipse(x-2,y-3.7,2.5,3.1,'#FFF8E8');
 const mouth=()=>path('M39 74Q65 86 90 72C85 96 76 101 62 101C50 101 42 91 39 74Z',dark)+path('M45 78Q65 86 84 77L79 86Q64 92 49 85Z','#FFF7E9')+path('M51 97Q63 85 77 96Q64 104 51 97Z','#EF8C91');
 const details={
  smile:eye(43)+eye(85)+mouth(),
  laugh:line('M31 55Q42 42 54 52',dark,6.2)+line('M75 52Q86 42 97 55',dark,6.2)+path('M37 70Q64 84 91 70C89 96 79 106 64 106C49 106 39 96 37 70Z',dark)+path('M43 74Q64 84 85 74L81 83Q64 91 47 83Z','#FFF8EC')+path('M49 100Q64 87 79 100Q64 110 49 100Z','#EF8C91')+drop(20,65,.75,'url(#water)','none',28)+drop(108,65,.75,'url(#water)','none',-28),
  love:heart(43,37,.88,'url(#rose)')+heart(85,37,.88,'url(#rose)')+path('M48 80Q64 91 80 80C78 96 69 100 63 98C56 98 50 92 48 80Z',dark)+path('M55 95Q64 87 74 95Q65 103 55 95Z','#F3959D')+heart(110,8,.42,'url(#rose)'),
  think:eye(43,57)+eye(84,54)+line('M31 38Q42 33 52 39',dark,4.2)+line('M73 33Q85 26 96 34',dark,4.2)+line('M43 83Q53 78 65 82',dark,4.5)+path('M69 114C59 111 53 102 57 97C60 93 66 96 69 98L88 82C92 78 100 82 96 88L85 100C96 95 105 100 100 107L86 118Z','#FFDB80','stroke="#B87735" stroke-width="2.3" stroke-linejoin="round"')+line('M69 99L78 105','#CF944C',2.3),
  cool:path('M20 43Q38 38 58 44L58 48Q64 45 70 48L71 44Q91 38 108 43L104 62Q101 73 86 70Q72 69 71 53L58 53Q56 70 42 71Q26 73 23 60Z',dark)+path('M28 47L50 44L33 65Z','#A2E8DE')+path('M79 47L100 44L84 64Z','#A2E8DE')+line('M46 88Q64 101 85 82',dark,5.8),
  angry:eye(43,61)+eye(85,61)+line('M28 40L55 51',dark,7)+line('M73 51L100 40',dark,7)+line('M43 93Q64 76 85 93',dark,6)+line('M98 15L99 23M109 18L104 24M100 32L103 28M112 29L107 27','#DB5A43',4.2),
  cry:line('M31 39Q43 43 53 34',dark,4.5)+line('M75 34Q85 43 97 39',dark,4.5)+path('M32 60Q41 65 50 60L50 99Q42 109 32 99Z','url(#water)')+path('M78 60Q87 65 96 60L96 99Q87 109 78 99Z','url(#water)')+line('M30 57Q42 67 54 57',dark,5.8)+line('M74 57Q86 67 98 57',dark,5.8)+line('M36 73L36 96','#DFF7FF',2.8)+line('M82 73L82 96','#DFF7FF',2.8)+ellipse(64,88,9.5,12.5,dark)+ellipse(64,96,5.5,3.6,'#EA999B'),
  wow:eye(42,55)+eye(86,55)+line('M30 37Q42 29 54 37',dark,4.3)+line('M74 37Q86 29 98 37',dark,4.3)+ellipse(64,87,10.5,14.5,dark)+ellipse(64,96,6.4,4,'#F09495')
 };
 return defs+body+details[emotion];
}

function graphic(emotion){
 const ink='#2D2337',paper=emotion==='angry'?'#FFA18E':'#FFF3D6',mint='#95DCC9',pink='#F7759D';
 const body=path('M40 14H87C105 14 115 27 115 44V86C115 104 103 115 85 115H41C23 115 12 103 12 85V45C12 27 23 14 40 14Z',paper,`stroke="${ink}" stroke-width="5.2" stroke-linejoin="round"`)+line('M27 75L33 77','#EE987F',4)+line('M96 77L102 75','#EE987F',4);
 const eye=(x,y=55)=>ellipse(x,y,4.7,8.3,ink);
 const standard=eye(43)+eye(85);
 const grin=path('M35 73Q64 91 94 71L90 88Q83 102 66 102Q45 103 38 87Z',ink)+path('M42 79Q65 90 86 78L81 87Q64 96 47 86Z',paper);
 const details={
  smile:standard+grin,
  laugh:line('M29 55L42 47L55 54',ink,6)+line('M74 54L87 47L100 55',ink,6)+path('M33 70Q64 87 96 70C94 98 79 109 64 109C49 109 35 98 33 70Z',ink)+path('M41 77Q64 87 88 76L83 86Q64 94 46 86Z',paper)+path('M48 103Q64 90 80 103Q64 114 48 103Z',pink)+drop(17,60,.69,mint,ink,27)+drop(110,60,.69,mint,ink,-27),
  love:heart(42,35,.9,pink,ink)+heart(86,35,.9,pink,ink)+line('M47 86Q64 101 81 86',ink,6.2)+heart(112,8,.42,pink,ink),
  think:eye(44,57)+eye(87,51)+line('M31 38L52 40',ink,4.8)+line('M75 34L96 29',ink,4.8)+line('M44 83L63 80',ink,5.5)+path('M65 113L58 103Q53 96 60 93L71 99L88 84Q95 79 99 86L86 101L95 100Q105 102 98 111L83 119Z',mint,`stroke="${ink}" stroke-width="4.3" stroke-linejoin="round"`),
  cool:path('M19 41H57L61 48H68L72 41H109L106 64Q91 80 75 64L70 53H58L53 64Q35 80 22 64Z',ink)+line('M28 47L43 47L29 60',mint,3.8)+line('M81 47L96 47L82 60',mint,3.8)+line('M43 88Q62 102 85 82',ink,6),
  angry:eye(43,62)+eye(85,62)+line('M29 41L55 52',ink,7)+line('M73 52L100 41',ink,7)+line('M43 93Q63 73 86 92',ink,6)+line('M102 14L102 22M111 16L106 22M100 31L104 27M112 30L108 27',ink,3.5),
  cry:line('M29 39L53 34',ink,4.4)+line('M76 34L100 39',ink,4.4)+path('M31 61H48V101Q40 110 31 101Z',mint,`stroke="${ink}" stroke-width="3"`)+path('M80 61H97V101Q88 110 80 101Z',mint,`stroke="${ink}" stroke-width="3"`)+line('M28 56Q41 68 54 56',ink,6)+line('M75 56Q87 68 100 56',ink,6)+ellipse(64,87,9.2,13.3,ink)+path('M59 96Q65 88 70 96Z',pink),
  wow:line('M30 36Q42 28 54 36',ink,4.5)+line('M75 36Q87 28 99 36',ink,4.5)+ellipse(42,54,6,9.3,ink)+ellipse(87,54,6,9.3,ink)+ellipse(64,87,11.5,14.5,ink)
 };
 return body+details[emotion];
}

function mark(emotion){
 const ink='#283044',white='#F5FFFF';
 const angry=emotion==='angry';
 const defs=`<defs><linearGradient id="top" x2=".8" y2="1"><stop stop-color="${angry?'#F6ABC5':'#C8BAFF'}"/><stop offset="1" stop-color="${angry?'#BE639F':'#8A70DE'}"/></linearGradient><linearGradient id="bottom" x2=".8" y2="1"><stop stop-color="#B1F3E8"/><stop offset="1" stop-color="#58B8CB"/></linearGradient><linearGradient id="pink" x2=".8" y2="1"><stop stop-color="#FFA7D0"/><stop offset="1" stop-color="#E45C9A"/></linearGradient></defs>`;
 const body=group(path(brandPaths[0],'url(#top)')+path(brandPaths[1],'url(#bottom)'), 'translate(3 3) scale(1.9)')+line('M30 25Q43 15 61 21','#E9DCFF',3.8,'opacity=".7"')+line('M89 102Q100 97 104 87','#D6FFF2',3.5,'opacity=".75"');
 const eye=(x,y=39)=>ellipse(x,y,7.3,8.8,white)+ellipse(x+.8,y+1.2,3.6,5,ink);
 const pair=eye(43,41)+eye(85,37);
 const mouth=()=>path('M43 84Q65 92 87 78C85 98 76 105 64 105C53 105 46 99 43 84Z',ink)+path('M49 87Q66 92 81 84L77 92Q64 97 52 92Z',white)+path('M55 101Q65 93 75 100Q65 108 55 101Z','#ED97BC');
 const details={
  smile:pair+mouth(),
  laugh:line('M31 43L43 34L54 39',ink,5.2)+line('M74 36L85 29L96 34',ink,5.2)+path('M41 82Q64 96 89 77C88 100 76 110 64 110C51 110 44 101 41 82Z',ink)+path('M47 86Q66 96 83 83L78 94Q65 100 50 94Z',white)+path('M53 104Q65 96 77 104Q64 114 53 104Z','#ED97BC')+drop(18,45,.65,'#91EBE4',ink,27)+drop(111,37,.65,'#91EBE4',ink,-27),
  love:heart(43,27,.69,'url(#pink)')+heart(84,23,.69,'url(#pink)')+line('M49 90Q66 108 83 85',ink,5.4)+heart(111,6,.43,'url(#pink)'),
  think:eye(44,42)+eye(85,37)+line('M33 26L53 29',ink,3.7)+line('M76 23L96 20',ink,3.7)+line('M45 88Q55 83 66 88',ink,4.7)+path('M71 116C61 112 59 104 64 101L72 104L88 88Q95 84 98 90L88 103L96 101Q104 103 99 110L85 119Z','#9BE5D9',`stroke="${ink}" stroke-width="3.1" stroke-linejoin="round"`),
  cool:path('M22 29L56 29L60 36L69 34L73 24L106 24L103 44Q92 57 76 44L71 40L59 41L54 49Q38 63 25 48Z',ink)+line('M29 35L47 35L32 48','#C4FCF3',3)+line('M80 30L97 30L83 43','#C4FCF3',3)+line('M45 93Q64 107 87 84',ink,5.8),
  angry:pair+line('M29 26L55 36',ink,6.3)+line('M73 32L98 21',ink,6.3)+line('M46 99Q65 78 85 93',ink,5.8)+line('M104 8L106 15M115 9L111 15M105 24L109 20M118 22L113 19','#D76B9E',3.2),
  cry:path('M32 44L47 44L47 80Q41 90 32 81Z','#C9FFF4',`stroke="${ink}" stroke-width="2.1"`)+path('M79 40L94 40L94 77Q88 87 79 78Z','#C9FFF4',`stroke="${ink}" stroke-width="2.1"`)+line('M29 41Q42 50 54 38',ink,5)+line('M74 36Q87 45 98 33',ink,5)+line('M32 25Q42 30 53 21',ink,3.6)+line('M76 21Q87 26 97 17',ink,3.6)+ellipse(65,94,8.7,11.7,ink)+ellipse(65,101,5.2,3.5,'#ECA2C8'),
  wow:eye(42,42)+eye(86,38)+line('M31 26Q41 19 53 25',ink,3.6)+line('M75 22Q85 15 98 21',ink,3.6)+ellipse(65,94,10.1,13.1,ink)+ellipse(65,101,5.7,3.6,'#ED9EC4')
 };
 return defs+body+details[emotion];
}
const styles=[{id:'warm',letter:'А',name:'Тёплые',description:'Мягкий объём, янтарные лица и коралловые детали.',accent:'#F6C775',render:warm},{id:'graphic',letter:'Б',name:'Графичные',description:'Плоские формы, жирный контур и немного дерзости.',accent:'#A3E3CD',render:graphic},{id:'takt-mark',letter:'В',name:'Знак Такта',description:'Две части логотипа становятся одним персонажем.',accent:'#BEABFA',render:mark}];
const manifest={name:'Такт — ещё три варианта смайликов',version:1,status:'concept',format:'SVG',viewBox:'0 0 128 128',assets:[]};
for(const style of styles){
 const directory=resolve(root,'assets',style.id);mkdirSync(directory,{recursive:true});
 for(const emotion of emotions){
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" role="img" aria-labelledby="title"><title id="title">${style.name}: ${emotion.label}</title>${style.render(emotion.id)}</svg>\n`;
  const file=`assets/${style.id}/${emotion.id}.svg`;writeFileSync(resolve(root,file),svg);
  manifest.assets.push({style:style.id,id:emotion.id,label:emotion.label,unicode:emotion.unicode,file,sha256:createHash('sha256').update(svg).digest('hex')});
 }
}
writeFileSync(resolve(root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const img=(style,id,cls='')=>`<img class="${cls}" src="assets/${style}/${id}.svg" alt="${emotions.find(e=>e.id===id).label}" draggable="false">`;
const cards=styles.map(style=>`<section class="style" id="${style.id}"><header class="style-head"><span class="letter" style="--accent:${style.accent}">${style.letter}</span><div><h2>${style.name}</h2><p>${style.description}</p></div><span class="badge">8 эмоций</span></header><div class="grid">${emotions.map(emotion=>`<figure>${img(style.id,emotion.id,'hero-emoji')}<figcaption>${emotion.label}</figcaption></figure>`).join('')}</div><div class="usage"><div class="message">Вот это поворот ${img(style.id,'wow')}</div><div class="chips">${['laugh','love','cool'].map((id,i)=>`<span class="reaction">${img(style.id,id)}${[2,1,1][i]}</span>`).join('')}</div><div class="light"><span>На светлом</span>${['smile','think','cry','angry'].map(id=>img(style.id,id)).join('')}</div></div></section>`).join('');
const html=`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Такт — три варианта смайликов</title><style>
@font-face{font-family:Onest;src:url('../../../static/fonts/onest/onest-cyrillic.woff2')}@font-face{font-family:Onest;src:url('../../../static/fonts/onest/onest-latin.woff2');unicode-range:U+0000-00FF}*{box-sizing:border-box}body{margin:0;background:#100D19;color:#F8F3FF;font-family:Onest,'Segoe UI',sans-serif}.board{max-width:1440px;margin:auto;padding:36px 48px 30px;background:radial-gradient(ellipse at 80% 0,rgba(133,89,202,.1),transparent 45%),#100D19}.brand{display:flex;align-items:center;gap:10px;font-size:20px;font-weight:700}.brand img{width:29px;height:29px}.brand small{font-size:11px;color:#8E809E;letter-spacing:.5px;margin-left:auto;font-weight:500}.intro{display:flex;justify-content:space-between;align-items:flex-end;margin:28px 0 23px;gap:30px}h1{margin:0;font-size:42px;letter-spacing:-1.5px;line-height:1.1}h1 span{color:#BCA8EE}.intro p{max-width:315px;color:#A395B1;font-size:13px;line-height:1.65;margin:0}.style{background:linear-gradient(115deg,#21192D,#191321);border:1px solid #362B42;border-radius:22px;margin:18px 0 0;padding:20px 24px}.style-head{display:flex;gap:13px;align-items:center}.letter{width:36px;height:36px;display:grid;place-items:center;flex:0 0 auto;background:var(--accent);color:#302537;font-weight:750;border-radius:11px;font-size:18px}h2{margin:0;font-size:22px;line-height:1.25;letter-spacing:-.5px}.style-head p{margin:5px 0 0;font-size:12px;color:#A89AB8}.badge{margin-left:auto;font-size:10px;color:#8E7D9E;border:1px solid #3C2F4B;border-radius:20px;padding:6px 10px;flex:0 0 auto}.grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:9px;margin:16px -8px 17px}figure{margin:0;display:flex;flex-direction:column;align-items:center;min-width:0}.hero-emoji{width:112px;height:112px;max-width:100%;transition:transform .18s}figure:hover .hero-emoji{transform:translateY(-3px) rotate(-4deg)}figcaption{font-size:10px;color:#C9BDD6;padding-top:7px}.usage{display:flex;align-items:center;gap:12px;border-top:1px solid #33273F;padding-top:13px;flex-wrap:wrap}.message{display:flex;align-items:center;gap:7px;border-radius:12px 12px 3px 12px;padding:7px 11px;background:#423153;color:#F5EDFA;font-size:12px}.message img{width:24px;height:24px}.chips{display:flex;align-items:center;gap:5px}.reaction{display:flex;align-items:center;gap:4px;padding:2px 8px 2px 5px;border:1px solid #655075;background:#2C2039;border-radius:20px;color:#D0BEDD;font-size:11px}.reaction img{width:22px;height:22px}.light{margin-left:auto;display:flex;align-items:center;gap:8px;background:#F1EBF7;border-radius:10px;padding:6px 11px}.light img{width:23px;height:23px}.light span{font-size:10px;color:#8A759B;padding-right:6px}.footer{display:flex;justify-content:space-between;align-items:center;gap:20px;margin-top:24px;padding-top:16px;border-top:1px solid #31263B;color:#95869F;font-size:11px;line-height:1.5}.footer strong{color:#BADDCF;font-weight:500}@media(max-width:760px){.board{padding:24px 18px}.brand small{font-size:9px;letter-spacing:0}.intro{display:block;margin-top:24px}.intro h1{font-size:32px}.intro p{margin-top:15px;font-size:12px}.style{padding:17px 13px}.style-head{gap:9px}.style-head h2{font-size:20px}.style-head p{font-size:10px;line-height:1.5;max-width:225px}.badge{display:none}.grid{grid-template-columns:repeat(4,minmax(0,1fr));row-gap:18px;margin:17px -4px}.hero-emoji{width:76px;height:76px}figcaption{font-size:9px}.usage{gap:9px}.message{font-size:11px}.light{margin-left:0;width:100%;justify-content:center}.footer{display:block;font-size:10px}.footer span{display:block;margin-top:7px}}
</style><main class="board"><div class="brand"><img src="../../../static/icons/favicon.svg" alt="">Такт<small>СВОИ СМАЙЛИКИ / ЕЩЁ ТРИ ВАРИАНТА</small></div><div class="intro"><h1>Разные формы.<br><span>Те же эмоции.</span></h1><p>Восемь одинаковых эмоций в каждом направлении. Можно сравнить крупный рисунок, реакции и светлый фон.</p></div>${cards}<footer class="footer"><strong>24 готовых SVG. Выбранные файлы переносятся в приложение без перерисовки.</strong><span>Крупно — 112 px · в реакциях — 22 px</span></footer></main></html>`;
writeFileSync(resolve(root,'preview.html'),html);
writeFileSync(resolve(root,'README.txt'),'Такт — три дополнительных направления смайликов\n\nА — тёплые объёмные лица, Б — плоские графичные лица, В — персонажи из двух частей знака Такта.\nВ каждом направлении по 8 оригинальных SVG, viewBox 128×128, прозрачный фон.\nПревью напрямую использует те же файлы assets/*/*.svg. Системные emoji-шрифты не используются для рисунков.\nmanifest.json содержит Unicode-соответствия и SHA-256 исходников.\nДля переноса в приложение использовать выбранные SVG без перерисовки. На разных экранах может отличаться сглаживание.\nПредыдущий сиреневый концепт сохранён отдельно. Работающее приложение не изменено.\n\nПересоздание: node docs/concepts/takt-emoji-options/generate.mjs\n');
console.log(JSON.stringify({directory:root,styles:styles.length,assets:manifest.assets.length,svgBytes:manifest.assets.reduce((n,a)=>n+readFileSync(resolve(root,a.file)).length,0)}));