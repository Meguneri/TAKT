import {build} from 'esbuild';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const packages=['prosemirror-model','prosemirror-state','prosemirror-view','prosemirror-commands','prosemirror-history','prosemirror-keymap','prosemirror-transform','orderedmap','rope-sequence','w3c-keyname'];
const notices=await Promise.all(packages.map(async name=>`${name}\n${await readFile(resolve(root,'node_modules',name,'LICENSE'),'utf8')}`));
await build({
  entryPoints:[resolve(root,'client/rich-editor.mjs')],
  outfile:resolve(root,'static/js/rich-editor.js'),
  bundle:true,
  format:'iife',
  platform:'browser',
  target:['es2020'],
  minify:true,
  legalComments:'eof',
  sourcemap:false,
  footer:{js:`/*! Bundled dependency licenses:\n${notices.join('\n\n')}\n*/`},
});
