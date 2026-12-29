// Build an offline, disposable test surface around the real mobile composer.
const fs = require('node:fs'), path = require('node:path');
const repo = process.env.TAKT_ROOT || path.resolve(__dirname,'../../..');
const read = file => fs.readFileSync(file,'utf8');
const local = file => read(path.join(__dirname,file));
const src = file => read(path.join(repo,file));
const data = file => fs.readFileSync(file).toString('base64');
const css = src('static/css/messenger.css'), template = src('templates/messenger.html');
const fonts = css.match(/@font-face\s*\{[^}]+\}/g).filter(rule=>rule.includes('onest-')).map(rule=>rule.replace(/\.\.\/fonts\/onest\/[^"]+\.woff2/g, url=>'data:font/woff2;base64,'+data(path.join(repo,'static',url.slice(3))))).join('\n');
const modules = ['aurora-scene','photo-surface','message-media','attachment-upload','composer-drafts','composer-send','photo-composer','composer-attachments'];
const parts = {
  LOGO:data(path.join(repo,'static/icons/favicon.svg')),
  IMAGES:data(path.join(__dirname,'trip.webp')),
  SPRITE:template.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0] + local('sprites.svg').trim(),
  FEEDBACK:template.match(/<div class="composer-feedback"[^>]*>[\s\S]*?<\/div>/)[0],
  CSS:[fonts,local('live.css'),css.match(/\.composer-feedback:not\(\[hidden\]\)[\s\S]*?(?=\.send-button\[aria-busy)/)[0],
    src('styles/messenger/21-photo-composer.css'),src('styles/messenger/22-photo-surface.css')].join('\n'),
  JS:[...modules.map(name=>src('static/js/'+name+'.js')),local('live.js')].join('\n;\n'),
};
const html = local('index.in').replace(/@@([A-Z]+)@@/g,(_,part)=>parts[part]).replace(/<i data-glyph="([a-z-]+)"><\/i>/g,
  (_,name)=>'<svg class="ui-icon" aria-hidden="true"><use href="#icon-'+name+'"/></svg>');
if (/@@\w+@@/.test(html) || html.match(/<script/g).length !== 1 || html.match(/<\/script>/g).length !== 1) throw Error('Incomplete demo');
const output = process.argv[2] || path.join(__dirname,'Takt-Gallery-Live.html');
fs.writeFileSync(output,html);
console.log(path.basename(output),fs.statSync(output).size,'bytes');
