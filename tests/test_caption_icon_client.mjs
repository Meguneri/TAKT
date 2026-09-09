import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('Windows caption icons have exact DPI dimensions and partial-alpha edges',()=>{
 for(const size of [16,20,24,28,32,40,48,64]){
  const pixels=readFileSync(new URL(`../src-tauri/icons/caption-${size}.rgba`,import.meta.url));
  assert.equal(pixels.length,size*size*4);
  const alpha=Array.from({length:size*size},(_,i)=>pixels[i*4+3]);
  assert.ok(alpha.some(value=>value===0));assert.ok(alpha.some(value=>value===255));
  assert.ok(alpha.filter(value=>value>0&&value<255).length>=size,'the contour must contain antialiased coverage');
 }
});
test('Windows never feeds Explorer a caption icon smaller than 32px',()=>{
 const source=readFileSync(new URL('../src-tauri/src/lib.rs',import.meta.url),'utf8');
 assert.match(source,/let requested = \(\(16\.0 \* window\.scale_factor\(\)\?\)\.round\(\) as u32\)\.max\(32\);/);
});
