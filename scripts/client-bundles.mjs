import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

// Keep the template as the only ordered dependency list for all three clients.
// Only plain deferred scripts belong to a group. Parser-blocking scripts, code
// using currentScript, lazy settings and the native entry point stay separate.
export function prepareClientScripts(template) {
  const bundles = {}, modules = {};
  const script = /^<script defer src="\{\{ url_for\('static', filename='(js\/[a-z0-9-]+\.js)'\) \}\}\?v=__RELEASE_VERSION__"><\/script>$/;
  const html = template.replace(/<!-- takt-bundle:([a-z0-9-]+) -->([\s\S]*?)<!-- \/takt-bundle -->/g, (_, name, block) => {
    const path = 'js/bundle-' + name + '.js';
    if (bundles[path]) throw Error('Repeated script group: ' + name);
    let source = '';
    for (const line of block.trim().split('\n')) {
      const file = script.exec(line.trim())?.[1];
      if (!file || modules[file]) throw Error('Invalid script in ' + name + ': ' + line);
      if (source) source += '\n;\n';
      const start = source.length;
      source += readFileSync(new URL('../static/' + file, import.meta.url), 'utf8');
      modules[file] = {path, start, end:source.length};
    }
    const digest = createHash('sha256').update(source).digest('hex');
    bundles[path] = {source, digest};
    return `<script defer src="{{ url_for('static', filename='${path}') }}?v=${digest}"></script>`;
  });
  if (!Object.keys(bundles).length || html.includes('takt-bundle:')) throw Error('Missing client script groups');
  return {html, bundles, modules};
}

export async function nativeClientScripts(template) {
  const {transform} = await import('esbuild');
  const prepared = prepareClientScripts(template);
  for (const bundle of Object.values(prepared.bundles)) {
    const {code} = await transform(bundle.source, {
      target:['es2020', 'chrome80'], minify:true, charset:'utf8', legalComments:'eof',
    });
    const digest = createHash('sha256').update(code).digest('hex');
    prepared.html = prepared.html.replace(bundle.digest, digest);
    bundle.source = code;
    bundle.digest = digest;
  }
  // Source offsets apply only to the non-minified web groups.
  return {html:prepared.html, bundles:prepared.bundles, groupedFiles:Object.keys(prepared.modules)};
}
