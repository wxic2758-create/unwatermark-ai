export type Box={x:number;y:number;w:number;h:number};
export const acceptPhotos='image/jpeg,image/png,image/webp';
export const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max));
export function paintFirst(){return new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));}
export async function decodePhoto(blob:Blob){
  const bytes=new Uint8Array(await blob.slice(0,12).arrayBuffer());
  const head=String.fromCharCode(...bytes);
  if(!(bytes[0]===255&&bytes[1]===216||head.startsWith('\x89PNG\r\n\x1a\n')||head.startsWith('RIFF')&&head.endsWith('WEBP')))throw Error('Unsupported photo');
  const url=URL.createObjectURL(blob),img=new Image();
  try{img.src=url;await img.decode();if(!img.naturalWidth||!img.naturalHeight)throw Error('Empty image');return img;}finally{URL.revokeObjectURL(url);}
}
export function mapBox(b:Box,src:HTMLImageElement,dst:HTMLImageElement):Box{
  const sx=dst.naturalWidth/src.naturalWidth,sy=dst.naturalHeight/src.naturalHeight;
  const x=clamp(Math.round(b.x*sx),0,dst.naturalWidth-1),y=clamp(Math.round(b.y*sy),0,dst.naturalHeight-1);
  return {x,y,w:clamp(Math.round((b.x+b.w)*sx)-x,1,dst.naturalWidth-x),h:clamp(Math.round((b.y+b.h)*sy)-y,1,dst.naturalHeight-y)};
}
export function patchPhoto(image:HTMLImageElement,{x,y,w,h}:Box){
  const c=document.createElement('canvas');c.width=image.naturalWidth;c.height=image.naturalHeight;
  const g=c.getContext('2d',{willReadFrequently:true});if(!g)throw Error('Canvas unavailable');
  g.drawImage(image,0,0);
  const left=x>0?g.getImageData(x-1,y,1,h).data:null,right=x+w<c.width?g.getImageData(x+w,y,1,h).data:null;
  const top=y>0?g.getImageData(x,y-1,w,1).data:null,bottom=y+h<c.height?g.getImageData(x,y+h,w,1).data:null;
  if(!left&&!right&&!top&&!bottom)throw Error('No surrounding pixels');
  const patch=g.createImageData(w,h);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const l=left?1/(i+1)**2:0,r=right?1/(w-i)**2:0,t=top?1/(j+1)**2:0,b=bottom?1/(h-j)**2:0;
    for(let k=0;k<4;k++)patch.data[(j*w+i)*4+k]=((left?.[j*4+k]??0)*l+(right?.[j*4+k]??0)*r+(top?.[i*4+k]??0)*t+(bottom?.[i*4+k]??0)*b)/(l+r+t+b);
  }
  g.putImageData(patch,x,y);return c;
}
