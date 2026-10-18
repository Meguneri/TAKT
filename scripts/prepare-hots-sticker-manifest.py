"""Inspect alpha to locate whole stickers; never modify the generated PNG pixels."""
from collections import deque
import hashlib
import json
from pathlib import Path
from PIL import Image, ImageFilter

root = Path(__file__).resolve().parent.parent / 'docs/concepts/takt-hots-emotes'
groups = json.loads((root / 'sticker-groups.json').read_text(encoding='utf-8'))
atlases = []
for group in groups:
    relative = f"assets/custom/heroes-v2-{group['number']}.png"
    spaced = f"assets/custom/heroes-v2-{group['number']}-spaced.png"
    if (root / spaced).exists():
        relative = spaced
    path = root / relative
    if not path.exists():
        continue
    image = Image.open(path)
    width, height = image.size
    alpha = image.getchannel('A')
    # Separate anti-aliased outlines that touch at a single pixel. This is an
    # analysis mask only; the source image embedded by the pack stays untouched.
    pixels = bytearray(alpha.point(lambda value: 1 if value > 16 else 0).filter(ImageFilter.MinFilter(3)).tobytes())
    components = []
    for start in range(len(pixels)):
        if not pixels[start]:
            continue
        pixels[start] = 0
        queue = deque([start])
        x0, y0, x1, y1, area = width, height, 0, 0, 0
        while queue:
            point = queue.popleft()
            x, y = point % width, point // width
            x0, y0, x1, y1, area = min(x0,x), min(y0,y), max(x1,x+1), max(y1,y+1), area+1
            for neighbor in (point-1 if x else -1, point+1 if x+1<width else -1, point-width, point+width):
                if 0 <= neighbor < len(pixels) and pixels[neighbor]:
                    pixels[neighbor] = 0
                    queue.append(neighbor)
        if area >= 40:
            components.append((area,(x0,y0,x1,y1)))
    frames=[]
    for index, (hero, name, english) in enumerate(group['heroes']):
        candidates = [box for area,box in components if min(3,int(((box[0]+box[2])/2)/width*4)) == index%4
                      and min(2,int(((box[1]+box[3])/2)/height*3)) == index//4]
        if not candidates:
            raise ValueError(f'Missing character {hero} in {relative}')
        x0=max(0,min(box[0] for box in candidates)-5)
        y0=max(0,min(box[1] for box in candidates)-5)
        x1=min(width,max(box[2] for box in candidates)+5)
        y1=min(height,max(box[3] for box in candidates)+5)
        frames.append(dict(hero=hero,name=name,english=english,emotion='HotS',x=x0,y=y0,width=x1-x0,height=y1-y0))
    # Format conversion only: every RGBA pixel (including transparent pixels)
    # must survive unchanged. Keep the generated PNG as the source of truth.
    packed_relative = relative.removesuffix('.png') + '.lossless.webp'
    packed_path = root / packed_relative
    image.save(packed_path, format='WEBP', lossless=True, exact=True, method=6)
    with Image.open(packed_path) as decoded:
        if decoded.convert('RGBA').tobytes() != image.convert('RGBA').tobytes():
            raise ValueError(f'Lossless encoding changed pixels: {relative}')
    atlases.append(dict(image=relative,packedImage=packed_relative,packedType='image/webp',packedSha256=hashlib.sha256(packed_path.read_bytes()).hexdigest(),width=width,height=height,sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
                       prompt=f"PROMPT-v2-{group['number']}{'-spaced' if relative == spaced else ''}.txt",pack=f"stickers-heroes-v2-{group['number']}.svg",frames=frames))
(root/'custom-heroes-manifest.json').write_text(json.dumps(dict(generation='built-in image_gen',sourceCopiedWithoutChanges=True,atlases=atlases),ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'atlases':len(atlases),'stickers':sum(len(atlas['frames']) for atlas in atlases)}))
