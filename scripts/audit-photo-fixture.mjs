// Generated test pixels make decoded-but-invisible previews observable. This
// fixture contains no external photographs or user media.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolveAuditPython} from './audit-python.mjs';

export function generateAuditPhoto(root, path, width = 2048, height = 1536) {
  const result = spawnSync(resolveAuditPython(root), ['-c', `
from PIL import Image
import sys
w,h=int(sys.argv[2]),int(sys.argv[3])
image=Image.new('RGB',(w,h))
image.putdata([(40+int(200*x/(w-1)),35+int(170*y/(h-1)),220-int(150*x/(w-1))) for y in range(h) for x in range(w)])
image.save(sys.argv[1],'PNG')
`, path, String(width), String(height)], {encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  return readFileSync(path);
}

export async function assertVisiblePhoto(root, locator, path) {
  // Wait for the app's finite entrance transition, including parent opacity.
  // A stuck hidden image still fails the assertions below after two seconds.
  await locator.evaluate(image=>new Promise(done=>{
    const deadline=performance.now()+2000;
    const check=()=>{
      let opacity=1;
      for(let node=image;node;node=node.parentElement) opacity*=Number(getComputedStyle(node).opacity);
      if(opacity>0.999 || performance.now()>=deadline) done();else requestAnimationFrame(check);
    };check();
  }));
  const visibility = await locator.evaluate(image => {
    const box=image.getBoundingClientRect();
    let opacity=1, displayed=true;
    for(let node=image;node;node=node.parentElement) {
      const style=getComputedStyle(node);
      opacity*=Number(style.opacity);
      displayed &&= style.display!=='none' && style.visibility==='visible';
    }
    const contain=getComputedStyle(image).objectFit==='contain';
    const scale=contain?Math.min(box.width/image.naturalWidth,box.height/image.naturalHeight):1;
    const contentWidth=contain?image.naturalWidth*scale:box.width;
    const contentHeight=contain?image.naturalHeight*scale:box.height;
    return {width:box.width,height:box.height,opacity,displayed,contentWidth,contentHeight,
      inViewport:box.left>=0 && box.top>=0 && box.right<=innerWidth+1 && box.bottom<=innerHeight+1,
      loading:!!image.closest('.is-loading:not(.media-viewer-stage.is-photo-preview)'),naturalWidth:image.naturalWidth};
  });
  assert.ok(visibility.width>10 && visibility.height>10,JSON.stringify(visibility));
  assert.ok(visibility.opacity>0.99 && visibility.displayed && visibility.inViewport,JSON.stringify(visibility));
  assert.equal(visibility.loading,false,'Decoded photo remained hidden by its loading state');
  const screenshot=await locator.screenshot({path});
  const pixels=spawnSync(resolveAuditPython(root), ['-c', `
from PIL import Image
import io,json,sys
image=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB')
# Check pixels painted by Chromium, not the source bitmap or naturalWidth.
geometry=json.loads(sys.argv[1])
w,h=image.size
cw=geometry['contentWidth']/geometry['width']*w
ch=geometry['contentHeight']/geometry['height']*h
image=image.crop((round((w-cw)/2),round((h-ch)/2),round((w+cw)/2),round((h+ch)/2)))
pixels=list(image.getdata())
colored=sum(max(p)-min(p)>55 and max(p)>90 for p in pixels)/len(pixels)
print(json.dumps({'coloredFraction':colored,'distinctColors':len(set(pixels))}))
`,JSON.stringify(visibility)], {input:screenshot,windowsHide:true});
  assert.equal(pixels.status,0,String(pixels.stderr));
  const painted=JSON.parse(String(pixels.stdout));
  assert.ok(painted.coloredFraction>0.65,`Photo did not paint: ${JSON.stringify(painted)}`);
  assert.ok(painted.distinctColors>100,`Photo was replaced by a solid placeholder: ${JSON.stringify(painted)}`);
  return {...visibility,...painted};
}
