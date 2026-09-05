// Canonical geometry of the approved "Встреча" mark. Coordinates are in a 64px square.
export const brandPaths = [
  'M7 20C7 12.27 13.27 6 21 6H43C50.73 6 57 12.27 57 20C57 20.92 56.4 21.4 54.8 21.95C44.2 25.62 25.8 31.93 15.2 35.55C11.1 36.95 7 34.6 7 30.5V20Z',
  'M57 44C57 51.73 50.73 58 43 58H21C13.27 58 7 51.73 7 44C7 43.08 7.6 42.6 9.2 42.05C19.8 38.38 38.2 32.07 48.8 28.45C52.9 27.05 57 29.4 57 33.5V44Z',
];
export const brandPalettes = {
  default: [['#B8ACFF','#8F7FFF','#6255DC'],['#8BE9E5','#54BCCD','#4B8DD2']],
  deep: [['#9584F1','#7562DA','#5043AF'],['#66C9D0','#3897AF','#326EAA']],
  airy: [['#D1C8FF','#B09BF5','#947FE0'],['#B3F1E8','#80D7D8','#61AFCB']],
};
export const brandSvg = (prefix = 'takt-meeting', attributes = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" shape-rendering="geometricPrecision" data-takt-icon="meeting" ${attributes}><defs>${brandPalettes.default.map((colors,i)=>`<linearGradient id="${prefix}-${i}" x1="0" y1="0" x2="1" y2="1">${colors.map((color,j)=>`<stop offset="${j/2}" stop-color="${color}"/>`).join('')}</linearGradient>`).join('')}</defs>${brandPaths.map((d,i)=>`<path class="takt-brand-part takt-brand-${i}" d="${d}" fill="url(#${prefix}-${i})"/>`).join('')}</svg>`;

// Flatten the limited SVG vocabulary used above once, then sample each output size
// directly. No resized master bitmap or platform-specific graphics dependency.
export function flattenPath(path) {
  const tokens=path.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+)/g);let i=0,x=0,y=0;const points=[];
  while(i<tokens.length){
    const cmd=tokens[i++],relative=cmd===cmd.toLowerCase(),kind=cmd.toUpperCase();
    const number=()=>Number(tokens[i++]);
    if(kind==='Z')break;
    if(kind==='C'){
      const ox=x,oy=y,ax=number()+(relative?ox:0),ay=number()+(relative?oy:0),bx=number()+(relative?ox:0),by=number()+(relative?oy:0),ex=number()+(relative?ox:0),ey=number()+(relative?oy:0);
      for(let step=1;step<=32;step++){const t=step/32,u=1-t;points.push([u*u*u*ox+3*u*u*t*ax+3*u*t*t*bx+t*t*t*ex,u*u*u*oy+3*u*u*t*ay+3*u*t*t*by+t*t*t*ey]);}x=ex;y=ey;
    }else if(kind==='H'){x=number()+(relative?x:0);points.push([x,y]);}
    else if(kind==='V'){y=number()+(relative?y:0);points.push([x,y]);}
    else if(kind==='M'||kind==='L'){x=number()+(relative?x:0);y=number()+(relative?y:0);points.push([x,y]);}
    else throw new Error(`Unsupported brand path command: ${cmd}`);
  }
  return points;
}
export const brandPolygons=brandPaths.map(flattenPath);
export function insidePolygon(x,y,points){
  let inside=false;for(let i=0,j=points.length-1;i<points.length;j=i++){
    const [xi,yi]=points[i],[xj,yj]=points[j];
    if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)inside=!inside;
  }return inside;
}
