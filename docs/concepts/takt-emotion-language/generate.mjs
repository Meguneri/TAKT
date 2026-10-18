import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=dirname(fileURLToPath(import.meta.url));
const ink='#393044',mint='#BEE9DB',mintShadow='#87BFB4',pink='#EE9EAF',paper='#F7F5DE';
const P=(d,fill,extra='')=>`<path d="${d}" fill="${fill}" ${extra}/>`;
const E=(x,y,rx,ry,fill,extra='')=>`<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
const L=(d,color=ink,width=4,extra='')=>P(d,'none',`stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}`);
const G=(content,transform)=>`<g transform="${transform}">${content}</g>`;
const shape=d=>P(d,mint,`stroke="${ink}" stroke-width="2.9" stroke-linejoin="round"`);
const heart=(x,y,s=1,fill=pink)=>G(P('M0 7C-8-4-23 3-17 16C-13 24 0 33 0 33S13 24 17 16C23 3 8-4 0 7Z',fill,`stroke="${ink}" stroke-width="2.1" stroke-linejoin="round"`),`translate(${x} ${y}) scale(${s})`);
const tear=(x,y,s=1)=>G(P('M0 0C-4 8-9 11-9 18A9 9 0 0 0 9 18C9 11 4 8 0 0Z','#9CDCE4',`stroke="${ink}" stroke-width="1.6"`),`translate(${x} ${y}) scale(${s})`);
const eye=(x,y)=>E(x,y,3.3,5.2,ink);
const states=[{id:'laugh',label:'Смех',unicode:'😂'},{id:'love',label:'Любовь',unicode:'😍'},{id:'angry',label:'Злость',unicode:'😡'},{id:'sad',label:'Грусть',unicode:'😢'},{id:'wow',label:'Ого',unicode:'😮'},{id:'calm',label:'Выдох',unicode:'😌'}];

function creature(id){
 const ears=()=>shape('M44 54C33 37 28 15 38 12C48 10 53 34 54 50Z')+shape('M69 48C72 29 76 11 86 15C96 21 86 41 79 56Z')+L('M39 23L45 40',mintShadow,4)+L('M84 26L78 42',mintShadow,4);
 const body=()=>shape('M35 72C37 55 46 45 64 45C82 45 91 58 94 77C99 99 87 112 65 112C41 112 29 100 35 72Z')+E(65,93,19,13,'#E4F6E8')+shape('M40 102Q31 102 31 110Q41 119 53 112')+shape('M78 111Q93 118 98 109Q98 101 88 101');
 const cheeks=()=>E(43,79,5,2.7,pink)+E(84,79,5,2.7,pink);
 if(id==='laugh'){
  const c=ears()+body()+L('M46 68Q52 62 58 68',ink,3.6)+L('M71 68Q77 62 83 68',ink,3.6)+cheeks()+P('M52 78Q64 85 77 77Q75 96 64 96Q55 96 52 78Z',ink)+P('M59 92Q65 84 71 92Z',pink)+shape('M36 82Q23 84 20 72Q24 65 30 72L40 76')+shape('M88 80Q102 81 102 68Q97 63 92 72L86 75');
  return G(c,'translate(7 6) rotate(-20 64 68) scale(.92)')+tear(108,59,.59)+L('M104 35L112 29','#C2A1E9',3.4)+L('M110 42L120 40','#C2A1E9',3.4);
 }
 if(id==='love')return ears()+body()+L('M46 66Q52 72 58 66',ink,3.5)+L('M70 66Q76 72 82 66',ink,3.5)+heart(65,72,1.1)+shape('M36 83Q47 77 53 88Q55 95 48 96L35 93')+shape('M92 82Q82 77 76 88Q74 96 81 96L94 92')+heart(106,35,.36)+heart(23,45,.28);
 if(id==='angry')return shape('M38 60Q14 41 21 28Q34 24 49 53Z')+shape('M78 51Q99 22 109 32Q113 43 90 64Z')+shape('M32 77Q38 53 63 54Q89 53 97 81L100 102Q79 116 63 112Q40 117 27 103Z')+shape('M35 106L26 112L48 114')+shape('M84 110L101 114L100 105')+shape('M34 80Q21 70 17 82Q15 92 29 93')+shape('M95 78Q109 68 112 80Q114 90 100 93')+L('M43 66L57 71',ink,4.5)+L('M73 71L87 65',ink,4.5)+eye(51,77)+eye(80,77)+L('M55 95Q65 84 76 94',ink,3.6)+L('M99 11L100 19M109 12L105 19M99 27L103 23M112 26L108 23','#EE9EAF',3.2);
 if(id==='sad')return shape('M43 70Q20 55 17 68Q22 81 38 85')+shape('M83 72Q109 61 112 74Q104 87 90 85')+shape('M30 86Q31 64 57 62Q88 57 99 85Q109 112 72 115Q26 119 30 86Z')+E(64,101,19,9,'#E3F5E7')+shape('M37 106Q30 113 41 117L56 114')+shape('M84 108Q98 110 93 117L77 115')+L('M45 81Q51 86 58 80',ink,3.4)+L('M74 80Q81 86 87 81',ink,3.4)+L('M59 96Q65 91 71 96',ink,3)+tear(84,86,.7)+shape('M42 96Q48 90 55 101L53 109L40 106')+shape('M83 96Q75 91 72 103L76 109L87 105');
 if(id==='wow')return ears()+body()+shape('M37 78Q20 78 19 58Q20 49 27 55L31 66L41 70')+shape('M91 77Q109 76 109 54Q107 46 101 53L99 65L87 68')+E(51,68,4.4,6.7,ink)+E(77,68,4.4,6.7,ink)+E(64,84,5,7,ink)+L('M13 37L10 28','#D2B1ED',3.5)+L('M113 35L118 25','#D2B1ED',3.5)+L('M62 13L63 5','#D2B1ED',3.5);
 return shape('M42 70Q31 38 43 35Q56 38 58 72Z')+shape('M55 69Q55 41 67 43Q78 48 71 74Z')+shape('M24 79Q37 61 65 67Q99 69 108 92Q110 112 77 114L44 114Q19 111 21 94Z')+E(78,98,21,12,'#E2F3E3')+shape('M35 99Q27 105 40 112Q59 117 78 109')+L('M37 83Q43 89 49 83',ink,3.5)+L('M55 85Q61 90 67 85',ink,3.5)+L('M44 97Q49 100 53 96',ink,2.8)+P('M91 54Q99 44 103 52Q113 47 115 56Q127 57 119 64Q106 69 97 64Q88 63 91 54Z','#EDEAF6')+L('M106 77Q118 72 121 79','#B9A2E1',2.7);
}

function forms(id){
 const defs=`<defs><linearGradient id="mint" x2=".7" y2="1"><stop stop-color="#C2F8E2"/><stop offset="1" stop-color="#6ABFAE"/></linearGradient><linearGradient id="lilac" x2=".8" y2="1"><stop stop-color="#DCC5F6"/><stop offset="1" stop-color="#A079CA"/></linearGradient><linearGradient id="rose" x2=".8" y2="1"><stop stop-color="#FFC2CC"/><stop offset="1" stop-color="#DC789F"/></linearGradient></defs>`;
 const ribbon=(d,fill,width=18)=>L(d,'#51415F',width+2.5)+L(d,fill,width);
 let result='';
 if(id==='laugh')result=ribbon('M29 95C-1 64 20 43 43 51C79 65 65 104 44 89C13 66 57 14 84 34C115 58 86 87 75 68C58 38 95 18 111 41','url(#mint)',18)+L('M19 28L13 20','#D9B1ED',5)+L('M38 16L37 8','#D9B1ED',5)+L('M112 79L120 83','#D9B1ED',5)+L('M96 100L101 109','#D9B1ED',5);
 if(id==='love')result=P('M64 105C25 83 5 62 21 40C32 24 50 26 64 44C79 25 98 25 109 42C124 65 100 86 64 105Z M64 82C40 67 31 57 37 49C45 39 56 50 64 61C73 48 84 38 92 49C99 59 87 70 64 82Z','url(#rose)','fill-rule="evenodd" stroke="#705069" stroke-width="2.3"')+ribbon('M27 89Q49 94 65 72Q76 57 91 55','url(#mint)',13)+L('M28 41Q36 33 45 39','#FFE5E6',3.5);
 if(id==='angry')result=ribbon('M35 90C7 86 13 57 39 58C75 60 64 105 42 107C22 110 24 77 47 51C75 18 109 41 99 70C89 98 59 85 59 63C60 30 102 24 113 48','url(#rose)',17)+P('M15 39L29 14L31 32L42 30L29 52L29 36Z','#C6A5EA')+P('M101 95L119 77L115 96L124 96L107 117L110 100Z','#C6A5EA');
 if(id==='sad')result=E(64,110,37,6,'#6B6486','opacity=".35"')+P('M73 10C65 34 37 37 26 65C12 99 45 115 69 105C94 95 106 56 73 10Z','url(#lilac)','stroke="#695178" stroke-width="2.2"')+P('M72 34C58 59 45 72 48 89C50 102 62 105 69 101C49 115 30 93 38 75C46 55 62 49 72 34Z','#EBDAF6','opacity=".72"')+L('M91 106Q106 102 115 108','#A9DACA',3.5);
 if(id==='wow'){
  const petal=P('M64 17C43-12 22 13 44 43C10 21-9 46 25 64C-5 81 17 106 45 85C24 119 52 137 64 104C81 135 107 115 85 85C117 107 137 78 104 64C136 47 114 22 85 43C107 12 81-7 64 17Z M87 64A23 23 0 1 0 41 64A23 23 0 1 0 87 64Z','url(#lilac)','fill-rule="evenodd" stroke="#655079" stroke-width="2.2"');
  result=G(petal,'translate(9 9) scale(.86)')+E(64,64,10,10,'#D0F6DA')+L('M47 31L55 43','#F0DDFB',3.6)+L('M90 74L100 80','#E9D5F5',3.6);
 }
 if(id==='calm')result=ribbon('M16 68C45 32 96 32 100 54C105 77 59 89 47 71C29 47 75 17 104 35','url(#mint)',18)+ribbon('M26 97Q58 113 98 91','url(#lilac)',13)+L('M22 45Q35 27 55 23','#DDFCE9',3.2)+L('M107 67L118 62','#BBDCCD',3.2);
 return defs+result;
}

const glyphs={
 'Х':[L('M0 0L26 40M26 0L0 40','currentColor',8)],
 'А':[L('M0 40L13 0L26 40M5 25L21 25','currentColor',8)],
 'Л':[L('M0 40L13 0L26 40','currentColor',8)],
 'Ю':[L('M0 0L0 40M0 20L13 20','currentColor',8)+E(25,20,12,20,'none','stroke="currentColor" stroke-width="8"')],
 'Г':[L('M0 40L0 0L25 0','currentColor',8)],
 'Р':[L('M0 40L0 0L15 0C32 0 32 21 15 21L0 21','currentColor',8)],
 'Э':[L('M2 5C32-10 39 47 2 36M10 20L28 20','currentColor',8)],
 'О':[E(14,20,14,20,'none','stroke="currentColor" stroke-width="8"')],
 'У':[L('M0 0L14 23M27 0L7 40','currentColor',8)],
 'Ф':[E(18,20,17,13,'none','stroke="currentColor" stroke-width="8"')+L('M18-5L18 45','currentColor',8)],
 '!':[L('M0 0L0 24','currentColor',8)+E(0,39,4.7,4.7,'currentColor')]
};
function word(letters,positions,color){
 return `<g color="${color}">${Array.from(letters).map((letter,i)=>G(glyphs[letter].join(''),`translate(${positions[i][0]} ${positions[i][1]}) rotate(${positions[i][2]})`)).join('')}</g>`;
}
function words(id){
 if(id==='laugh')return P('M14 43Q6 28 25 27L99 21Q115 20 116 36L112 89Q106 108 84 101L28 106Q11 103 13 87Z','#E8C1E9')+word('ХА!',[[23,42,-10],[56,34,7],[103,33,12]],'#4E365E')+P('M10 15L20 10L24 21Z','#B8EBD5')+P('M112 111L119 99L124 112Z','#B8EBD5');
 if(id==='love')return P('M64 31C38-4 2 25 18 57C28 76 64 110 64 110S105 80 113 55C124 22 86-1 64 31Z','#C0E8D4')+word('ЛЮ',[[29,46,-7],[64,36,7]],'#507061')+heart(109,87,.32,'#F1A7BE');
 if(id==='angry')return P('M10 37L28 37L22 13L45 30L58 8L73 28L104 14L99 36L123 43L108 64L124 89L99 91L104 115L79 101L61 123L49 102L19 116L23 91L5 80L21 61Z','#F0A4B6')+word('ГРР',[[22,53,-9],[55,43,4],[90,41,10]],'#573C56');
 if(id==='sad')return P('M18 41Q29 21 52 31L99 38Q120 42 111 67L99 102Q93 113 70 108L26 98Q7 93 14 77Z','#B6C2E3')+word('ЭХ',[[30,44,11],[77,52,-4]],'#4B4D72')+P('M98 13C95 23 87 28 91 35C97 44 109 36 107 29Z','#B8ECDD')+L('M21 115L80 120','#6A6889',3.4);
 if(id==='wow')return P('M18 38L19 14L46 26L63 5L78 26L109 16L105 39L123 51L112 73L121 98L95 98L86 118L63 105L36 120L31 98L8 91L17 69L5 51Z','#F4DFA7')+word('ОГО',[[18,49,-11],[55,37,2],[91,46,10]],'#6B5376');
 return P('M13 57C14 28 58 19 91 30C121 40 117 71 101 91C83 116 47 107 25 94C12 87 9 73 13 57Z','#C5E5D3')+word('УФ',[[31,47,-7],[71,40,10]],'#507665')+L('M33 18Q44 10 58 13','#E1D2F1',5)+L('M90 114Q105 112 114 101','#B7A4CA',4);
}

const directions=[{id:'creature',letter:'А',title:'Эмоция — это поза',name:'Микроперсонаж',description:'Один зверёк: смеётся всем телом, обнимает, прячется, выдыхает.',accent:'#C1E8D8',render:creature},{id:'forms',letter:'Б',title:'Эмоция — это форма',name:'Живые знаки',description:'Без лица. Смех пружинит, злость запутывается, грусть стекает.',accent:'#C9AFEA',render:forms},{id:'words',letter:'В',title:'Эмоция — это слово',name:'Нарисованные реплики',description:'«ХА!», «ЛЮ», «ГРР», «ЭХ», «ОГО», «УФ» — рисунки из букв.',accent:'#F1B7C6',render:words}];
const manifest={name:'Такт — другой принцип эмоций',version:1,status:'concept',format:'SVG',viewBox:'0 0 128 128',assets:[]};
for(const direction of directions){
 mkdirSync(resolve(root,'assets',direction.id),{recursive:true});
 for(const state of states){
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" role="img" aria-labelledby="title"><title id="title">${direction.name}: ${state.label}</title>${direction.render(state.id)}</svg>\n`;
  const file=`assets/${direction.id}/${state.id}.svg`;writeFileSync(resolve(root,file),svg);
  manifest.assets.push({direction:direction.id,id:state.id,label:state.label,unicode:state.unicode,file,sha256:createHash('sha256').update(svg).digest('hex')});
 }
}
writeFileSync(resolve(root,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
const img=(direction,id,cls='')=>`<img class="${cls}" src="assets/${direction}/${id}.svg" alt="${states.find(s=>s.id===id).label}" draggable="false">`;
const cards=directions.map(direction=>`<section class="direction" id="${direction.id}"><header><span class="letter" style="background:${direction.accent}">${direction.letter}</span><div><h2>${direction.title}</h2><p>${direction.description}</p></div><span class="type">${direction.name}</span></header><div class="grid">${states.map(state=>`<figure>${img(direction.id,state.id,'hero-emoji')}<figcaption>${state.label}</figcaption></figure>`).join('')}</div><div class="usage"><span class="usage-label">24 px</span><span class="reaction">${img(direction.id,'laugh')}2</span><span class="reaction">${img(direction.id,'love')}1</span><span class="reaction">${img(direction.id,'wow')}1</span><div class="light"><span>Светлый фон</span>${['laugh','angry','calm'].map(id=>img(direction.id,id)).join('')}</div></div></section>`).join('');
const html=`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Такт — другой принцип эмоций</title><style>
@font-face{font-family:Onest;src:url('../../../static/fonts/onest/onest-cyrillic.woff2')}@font-face{font-family:Onest;src:url('../../../static/fonts/onest/onest-latin.woff2');unicode-range:U+0000-00FF}*{box-sizing:border-box}body{margin:0;background:#17141D;color:#F8F3FB;font-family:Onest,'Segoe UI',sans-serif}.board{max-width:1360px;margin:auto;padding:38px 48px 28px;background:radial-gradient(ellipse at 97% 0,#31213766,transparent 44%),#17141D}.brand{display:flex;align-items:center;gap:10px;font-size:19px;font-weight:700}.brand img{width:28px;height:28px}.brand small{margin-left:auto;color:#92859B;font-size:10px;letter-spacing:.7px;font-weight:500}.intro{display:flex;justify-content:space-between;align-items:flex-end;gap:30px;margin:28px 0 24px}h1{font-size:41px;font-weight:750;line-height:1.15;letter-spacing:-1.2px;margin:0}.intro p{max-width:310px;color:#AEA1B7;font-size:13px;line-height:1.65;margin:0}.direction{background:linear-gradient(115deg,#28222F,#211C27);border:1px solid #41364A;border-radius:20px;padding:21px 25px 17px;margin-top:17px}.direction header{display:flex;align-items:center;gap:12px}.letter{display:grid;place-items:center;flex:0 0 auto;width:34px;height:34px;border-radius:10px;color:#46394B;font-size:17px;font-weight:750}h2{font-size:20px;line-height:1.3;letter-spacing:-.4px;margin:0}.direction header p{font-size:11px;color:#B6A7BF;margin:5px 0 0;line-height:1.5}.type{margin-left:auto;align-self:flex-start;font-size:10px;color:#9B88A7;border:1px solid #4D3F56;border-radius:20px;padding:6px 11px}.grid{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:13px;margin:20px 0 19px}figure{margin:0;display:flex;flex-direction:column;align-items:center;min-width:0}.hero-emoji{width:132px;height:132px;max-width:100%;transition:transform .2s}figure:hover .hero-emoji{transform:rotate(-4deg) translateY(-3px)}figcaption{color:#CDC0D6;font-size:10px;margin-top:11px}.usage{border-top:1px solid #44364C;padding-top:12px;display:flex;gap:7px;align-items:center;flex-wrap:wrap}.usage-label{font-size:10px;color:#9B88A7;margin-right:8px}.reaction{display:flex;gap:5px;align-items:center;border:1px solid #786288;background:#36283F;padding:2px 9px 2px 5px;border-radius:20px;color:#DCCAE5;font-size:11px}.reaction img{width:24px;height:24px}.light{display:flex;align-items:center;gap:8px;margin-left:auto;border-radius:9px;background:#ECE8E7;padding:6px 11px}.light img{width:25px;height:25px}.light span{font-size:10px;color:#82718F;margin-right:5px}.footer{display:flex;justify-content:space-between;gap:20px;font-size:10px;line-height:1.6;color:#AC99B4;border-top:1px solid #3E3245;margin-top:23px;padding-top:17px}.footer strong{font-weight:500;color:#C1E3D1}@media(max-width:760px){.board{padding:25px 18px}.brand small{font-size:8px;letter-spacing:0}.intro{display:block}.intro h1{font-size:32px}.intro p{margin-top:15px;font-size:12px}.direction{padding:16px 13px}.direction header{align-items:flex-start;gap:8px}h2{font-size:17px}.direction header p{font-size:10px}.type{display:none}.grid{grid-template-columns:repeat(3,minmax(0,1fr));row-gap:20px;margin-top:18px}.hero-emoji{width:91px;height:91px}figcaption{font-size:9px;margin-top:7px}.light{width:100%;margin-left:0;justify-content:center;margin-top:4px}.footer{display:block}.footer span{display:block;margin-top:8px}}
</style><main class="board"><div class="brand"><img src="../../../static/icons/favicon.svg" alt="">Такт<small>ДРУГОЙ ПРИНЦИП / ТРИ НАПРАВЛЕНИЯ</small></div><div class="intro"><h1>Как ещё можно<br>показать эмоцию?</h1><p>Поза целого персонажа, пластика формы или короткая реплика. Шесть одинаковых эмоций в трёх разных языках.</p></div>${cards}<footer class="footer"><strong>18 оригинальных SVG. Превью собрано из файлов, которые можно встроить в Такт.</strong><span>Сначала выбираем принцип, затем развиваем полный набор.</span></footer></main></html>`;
writeFileSync(resolve(root,'preview.html'),html);
writeFileSync(resolve(root,'README.txt'),'Такт — другой принцип эмоций\n\nА: полный персонаж выражает эмоцию позой. Б: пластичная абстрактная форма без лица. В: нарисованные реплики из векторных букв.\nПо шесть исходников на направление. Все картинки — SVG 128×128, без системных emoji-шрифтов и внешних изображений. В словах буквы также нарисованы путями.\nПревью использует assets/*/*.svg напрямую. Для переноса используются те же файлы; сглаживание может отличаться в зависимости от экрана.\nmanifest.json содержит семантические Unicode-соответствия и SHA-256 исходников.\nЭто концепты для выбора принципа; основной интерфейс приложения не изменён.\n\nПересоздание: node docs/concepts/takt-emotion-language/generate.mjs\n');
console.log(JSON.stringify({assets:manifest.assets.length,svgBytes:manifest.assets.reduce((sum,a)=>sum+readFileSync(resolve(root,a.file)).length,0),directory:root}));