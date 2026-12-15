// Only imported when repairing a single untouched rectangle. A failed fit
// leaves the selection intact for brush edits or explicit whole-box repair.
import { estimate, restore, type Mark } from './markRepair';
import { clamp, imageToCanvas, type Box, type PhotoSource } from './photo';
import { expandMask } from './selection';

type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;
type Layer = { transmission: number; bias: number[]; score: number };

function positions({ x, y, w }: Box, width: number) {
  return (i: number) => 4 * ((y + Math.floor(i / w)) * width + x + i % w);
}

// Fit observed RGB = transmission * background RGB + bias. Neighbour estimates
// are imperfect, especially across edges. Search for one shared colour and
// opacity supported by many high-contrast samples, downweighting outliers.
function fitLayer({ data, width }: Pixels, background: Uint8ClampedArray, mark: Mark) {
  const at = positions(mark.box, width);
  const samples: number[] = [];
  const stride = Math.max(1, Math.floor(mark.mask.reduce((a,b) => a+b, 0) / 2048));
  let n = 0;
  for (let i = 0; i < mark.mask.length; i++) {
    if (!mark.mask[i] || n++ % stride) continue;
    const p = at(i);
    const fg = data[p] + data[p+1] + data[p+2];
    const bg = background[p] + background[p+1] + background[p+2];
    if ((fg-bg) * mark.sign > 45) samples.push(p);
  }
  if (samples.length < 24) return null;
  const prior = mark.sign > 0 ? 252 : 20;
  let best: Layer | undefined;
  function error(p: number, t: number, bias: number[]) {
    let sum = 0;
    for (let c=0; c<3; c++) sum += (data[p+c]-background[p+c]*t-bias[c])**2;
    return sum;
  }
  for (let percent = 9; percent <= 88; percent++) {
    const t = percent / 100, a = 1-t, sigma = 2+9*t;
    const bias = [0,0,0];
    let weight = 0;
    for (const p of samples) {
      const mean = (data[p]+data[p+1]+data[p+2]-t*(background[p]+background[p+1]+background[p+2]))/3;
      const distance = Math.abs(mean-a*prior);
      if (distance > a*24+sigma) continue;
      const k = 1/(1+(distance/(a*10+sigma))**2);
      for (let c=0; c<3; c++) bias[c] += k*(data[p+c]-background[p+c]*t);
      weight += k;
    }
    if (weight < 20) continue;
    for (let c=0; c<3; c++) bias[c] = clamp(bias[c]/weight, 0, 255*a);
    const tint = bias.reduce((sum,b) => sum+((b/a-prior)/20)**2,0)/3;
    let score = 0;
    for (const p of samples) score += 1/(1+error(p,t,bias)/(3*sigma*sigma));
    score /= samples.length*(1+.10*tint);
    if (!best || score > best.score) best = { transmission:t, bias, score };
  }
  if (!best || best.score < .36) return null;
  const { transmission:t, bias } = best;
  // Refit each channel separately, giving mixed edge pixels less influence.
  for (let pass=0; pass<3; pass++) {
    const sum = [0,0,0];
    let weight = 0;
    for (const p of samples) {
      const k = 1/(1+error(p,t,bias)/(3*(1+8*t)**2))**2;
      for (let c=0; c<3; c++) sum[c] += k*(data[p+c]-background[p+c]*t);
      weight += k;
    }
    if (weight < 5) return null;
    for (let c=0; c<3; c++) bias[c] = clamp(sum[c]/weight, 0, 255*(1-t));
  }
  return best;
}

// An opaque part of a translucent graphic has a bounded RGB range. Test both
// sides of a putative stroke against the fitted colour, including places where
// the first luminance estimate missed a stroke crossing different backgrounds.
function findCore({ data,width,height }: Pixels, mark: Mark, layer: Layer) {
  const { x,y,w,h } = mark.box;
  const { transmission:t, bias } = layer;
  const core = new Uint8Array(w*h);
  const at = positions(mark.box,width);
  const radius = clamp(Math.round(Math.min(w,h)*.18),4,16)+3;
  const possible = (p: number) => {
    for (let c=0; c<3; c++) {
      const v = data[p+c]-bias[c];
      if (v < -2 || v > t*255+2) return false;
    }
    return true;
  };
  const distance = (p:number,q:number) => Math.max(
    Math.abs(data[p]-data[q]), Math.abs(data[p+1]-data[q+1]), Math.abs(data[p+2]-data[q+2]));
  const difference = (p:number,q:number) => Math.max(
    Math.abs(data[p]-bias[0]-t*data[q]), Math.abs(data[p+1]-bias[1]-t*data[q+1]),
    Math.abs(data[p+2]-bias[2]-t*data[q+2]));
  const threshold = 4+28*t;
  let strong = 0;
  const steps = [1,width,width+1,width-1];
  for (let i=0; i<core.length; i++) {
    const p = at(i);
    if (!possible(p)) continue;
    const col = x+i%w, row = y+Math.floor(i/w);
    const reach = Math.min(radius,col,width-1-col,row,height-1-row);
    let best = Infinity, original = Infinity;
    for (const step of steps) for (let d=2; d<=reach; d+=2) {
      const left = p-4*d*step, right = p+4*d*step;
      const l = difference(p,left), r = difference(p,right);
      const distanceToPhoto = Math.min(distance(p,left),distance(p,right));
      if ((possible(left) || possible(right)) &&
          (!mark.mask[i] || distanceToPhoto<25 || l+r>threshold*1.4)) continue;
      best = Math.min(best,Math.min(l,r)*.78+Math.max(l,r)*.22);
      original = Math.min(original,distanceToPhoto);
    }
    if (best<threshold && original>10 && best/t<original*1.8+6) core[i] = 1;
    if (best<threshold*.55 && original>18) strong++;
  }
  if (strong < Math.max(16,w*h*.006)) return null;
  const halo = expandMask(core,w,h,1);
  let count = 0;
  for (let i=0; i<core.length; i++) {
    if (halo[i] && possible(at(i))) core[i] = 1;
    count += core[i];
  }
  if (count > w*h*.46) return null;
  return core;
}

// A real stroke has two flanks. Test the colour shift across both of them
// against the same layer, allowing one mixed sample for antialiasing.
// The two sides can have completely different background colours.
function pairedEdges({data,width}: Pixels, mark: Mark, {transmission:t,bias}: Layer) {
  const {w,h} = mark.box, n = w*h, at = positions(mark.box,width);
  const possible = new Uint8Array(n), weight = new Float32Array(n);
  const span = clamp(Math.round(Math.min(w,h)*.22),5,22);
  for (let i=0; i<n; i++) {
    const p=at(i);
    possible[i]=1;
    for (let c=0; c<3; c++) {
      const v=data[p+c]-bias[c];
      if (v < -3 || v > t*255+3) possible[i]=0;
    }
  }
  function flank(p:number,step:number) {
    let best=0;
    for (let d=1; d<=2; d++) {
      const q=p+d*step;
      let err=0, jump=0, wrong=0;
      for (let c=0; c<3; c++) {
        const a=data[p+c], b=data[q+c], mid=data[p+c+step];
        err=Math.max(err,Math.abs(a-b*t-bias[c]));
        jump=Math.max(jump,Math.abs(a-b));
        wrong=Math.max(wrong,Math.min(a,b)-mid,mid-Math.max(a,b));
      }
      if (jump<10 || err>jump*.46 || wrong>6+t*12) continue;
      const tol=2+10*t+.045*jump;
      best=Math.max(best,1/(1+(err/tol)**2+(wrong/tol)**2));
    }
    return best;
  }
  const before=new Float32Array(n), after=new Float32Array(n);
  for (const [dx,dy] of [[1,0],[0,1],[1,1],[-1,1]]) {
    const step=dy*w+dx, shift=4*(dy*width+dx);
    before.fill(0); after.fill(0);
    for (let i=0; i<n; i++) {
      if (!possible[i]) continue;
      const x=i%w,y=Math.floor(i/w);
      if (x>=2 && x<w-2 && y>=2 && y<h-2) {
        before[i]=flank(at(i),-shift);
        after[i]=flank(at(i),shift);
      }
    }
    for (let i=0; i<n; i++) {
      if (before[i]<.12) continue;
      const reach=Math.min(span,dy?h-1-Math.floor(i/w):span,dx>0?w-1-i%w:dx<0?i%w:span);
      for (let d=1; d<=reach; d++) {
        const j=i+d*step;
        if (!possible[j]) break;
        if (after[j]<.12) continue;
        const score=Math.sqrt(before[i]*after[j]);
        if (score<.38) continue;
        for (let k=i; k<=j; k+=step) weight[k]+=score;
        break;
      }
    }
  }
  return { possible, weight };
}

// Anchor the mask to groups with repeated flank evidence. Large diffuse
// regions matching the layer's colour alone (sky, highlights) cannot seed it.
function pairedStrokes(pixels: Pixels, mark: Mark, layer: Layer, core?: Uint8Array) {
  const {data,width} = pixels;
  const {w,h} = mark.box, n = w*h, at = positions(mark.box,width);
  const {possible,weight} = pairedEdges(pixels,mark,layer);
  const faint = layer.transmission > .45;
  const coupled = new Uint8Array(n);
  const queue=new Uint32Array(n), visited=new Uint8Array(n);
  const groups: { solid:number; end:number; matched:number; list:Uint32Array }[] = [];
  let total=0, strong=0, biggest=0;
  for (let i=0; i<n; i++) {
    if (visited[i] || weight[i]<1.08) continue;
    let end=1, solid=0,matched=0;
    queue[0]=i; visited[i]=1;
    for (let k=0; k<end; k++) {
      const j=queue[k];
      if (weight[j]>=1.75) solid++;
      if (mark.mask[j]) matched++;
      for (let v=j-w; v<=j+w; v+=w) for (let u=v-1; u<=v+1; u++) {
        if (u<0 || u>=n || weight[u]<1.08 || visited[u]) continue;
        queue[end++]=u;
        visited[u]=1;
      }
    }
    if (solid<4 || solid*3<end) continue;
    biggest=Math.max(biggest,solid);
    groups.push({solid,end,matched,list:queue.slice(0,end)});
  }
  for (const {solid,end,list} of groups) {
    if(solid*2<end || solid<biggest*(faint ? .19 : .07)) continue;
    for (let k=0; k<end; k++) coupled[list[k]]=1;
    total+=end; strong+=solid;
  }
  if (strong<Math.max(20,n*.008,mark.mask.reduce((a,b)=>a+b,0)*.16) || total>n*.43) return null;
  if (!core) return coupled; // The residual check only needs the anchors.
  const rows=new Uint32Array(h);
  for(let i=0;i<n;i++)if(coupled[i]) rows[Math.floor(i/w)]++;
  const threshold=rows.reduce((a,b)=>Math.max(a,b),0)*.20;

  const top=rows.findIndex(v=>v>=threshold);
  let bottom=h-1;
  while (bottom>top && rows[bottom]<threshold) bottom--;
  // Mist, clouds and fur can form a single convincing, very faint layer.
  // Require repeated shapes in the same band, with space above or below
  // them. If the only evidence fills the selection, keep it for review.
  if (faint) {
    if (bottom-top+1>h*.8) return null;
    let aligned=0;
    for (const {list} of groups) {
      if (!coupled[list[0]]) continue;
      let first=h, last=0;
      for (const i of list) {
        const row=Math.floor(i/w);
        first=Math.min(first,row);
        last=Math.max(last,row);
      }
      const overlap=Math.min(bottom,last)-Math.max(top,first)+1;
      if (overlap>=(bottom-top+1)*.5) aligned++;
    }
    if (aligned<2) return null;
  }
  // Thin strokes can be weak in isolation. Require extra support from the
  // original ridge detector and vertical alignment with stronger neighbours.
  for(const {solid,end,list,matched} of groups) {
    if(coupled[list[0]] || matched<.8*end || solid<8) continue;
    let count=0;
    for(const i of list)if(i>=top*w && i<(bottom+1)*w) count++;
    if(count>=end*.80)for (const i of list) coupled[i]=1;
  }
  const near=expandMask(coupled,w,h,2);
  const grow=new Uint8Array(coupled);
  const margin=faint ? 0 : 2;
  for (let i=0;i<n;i++) {
    const y=Math.floor(i/w);
    if (y<top-margin || y>bottom+margin) {grow[i]=0;continue;}
    if (near[i] && core[i] && (!faint || weight[i]>.1 || (mark.mask[i] && possible[i]))) grow[i]=1;
  }
  // Extend weak flanks through matching pixels connected to clear strokes.
  if (faint) {
    let end=0;
    for(let i=0;i<n;i++) if(grow[i]) queue[end++]=i;
    for(let k=0;k<end;k++) {
      const i=queue[k];
      for (const j of [i-1,i+1,i-w,i+w]) {
        if (j<top*w || j>=(bottom+1)*w || grow[j] || weight[j]<.62) continue;
        const p=at(i),q=at(j);
        if (Math.abs(data[p+1]-data[q+1])>22) continue;
        grow[j]=1;
        queue[end++]=j;
      }
    }
  }
  const coverage = grow.reduce((sum,v)=>sum+v,0);
  return coverage>=20 && coverage<=n*.46 ? grow : null;
}

function calibrateLayer(pixels: Pixels, mark: Mark, core: Uint8Array, layer: Layer, base: Uint8ClampedArray) {
  const {data,width}=pixels;
  const at=positions(mark.box,width);
  const refined=fitLayer(pixels,base,{...mark,mask:core});
  let {transmission:t,bias}=refined && refined.score>layer.score &&
    Math.abs(refined.transmission-layer.transmission)<=.025 ? refined : layer;
  if (mark.sign>0 && Math.min(...bias)/(1-t)>250) {
    // Near white one channel can lie at the gamut boundary.
    t=1-Math.max(...bias,...layer.bias)/255;
    bias=bias.map(()=>255*(1-t));
  } else if (mark.sign<0) {
    // With both bright and dark backgrounds the tint and the transmission
    // can be separated. Refit a common slope on the most consistent pixels.
    for(let pass=0;pass<7;pass++){
      const xx=[0,0,0],yy=[0,0,0];
      let weight=0,varX=0,cov=0;
      for(let i=0;i<core.length;i++){
        if(!core[i]) continue;
        const p=at(i);
        let err=0;
        for(let c=0;c<3;c++) err+=(data[p+c]-bias[c]-t*base[p+c])**2;
        const k=1/(1+err/(3*(1+10*t)**2))**2;
        for(let c=0;c<3;c++){
          const a=base[p+c],b=data[p+c];
          xx[c]+=k*a; yy[c]+=k*b;
          varX+=k*a*a; cov+=k*a*b;
        }
        weight+=k;
      }
      if(weight<40) break;
      for(let c=0;c<3;c++){
        varX-=xx[c]*xx[c]/weight;
        cov-=xx[c]*yy[c]/weight;
      }
      if(varX<3*weight*25**2 || Math.abs(cov/varX-layer.transmission)>.04)break;
      t=cov/varX;
      bias=yy.map((v,c)=>clamp((v-xx[c]*t)/weight,0,255*(1-t)));
    }
  }
  return {t,bias};
}

const directions=[[1,0],[0,1],[1,1],[1,-1],[1,2],[1,-2],[2,1],[2,-1]];

// The first pass samples untouched neighbours and fully inverted interiors.
// The second pass can bridge a one-pixel gap with corrected edge colours.
// Prefer a short ray whose ends agree, so a white crest continues along
// itself instead of averaging with a darker region on the other side.
function acrossEdge(source: Uint8ClampedArray, pixels: Pixels, box: Box, mask: Uint8Array,
                    known: Uint8Array, p:number, u:number, v:number, refined:boolean) {
  const {x,y,w,h}=box;
  const {width,height}=pixels;
  let red=0,green=0,blue=0,total=0;
  for(const [dx,dy] of directions) {
    const gap=(sign:number)=>{
      for(let k=1; k<=6; k++) {
        const a=u+dx*sign*k, b=v+dy*sign*k;
        if (a+x<0 || a+x>=width || b+y<0 || b+y>=height) return 0;
        if(refined || a<0 || b<0 || a>=w || b>=h || !mask[b*w+a] || known[b*w+a])return k;
      }
      return 0;
    };
    const a=gap(1),b=gap(-1);
    if (!a||!b) continue;
    const j=p+4*a*(dx+dy*width), k=p-4*b*(dx+dy*width);
    const diff=Math.abs(source[j]-source[k])+Math.abs(source[j+1]-source[k+1])+Math.abs(source[j+2]-source[k+2]);
    const dist=(a+b)*Math.hypot(dx,dy);
    const weight=1/(2+dist+.14*diff)**3;
    const mix=weight/(a+b);
    red+=mix*(source[j]*b+source[k]*a);
    green+=mix*(source[j+1]*b+source[k+1]*a);
    blue+=mix*(source[j+2]*b+source[k+2]*a);
    total+=weight;
  }
  return total ? [red/total,green/total,blue/total] : null;
}

function recoverTexture(pixels: Pixels, mark: Mark, core: Uint8Array, layer: Layer) {
  const {box} = mark;
  const {data,width,height}=pixels;
  const {w,h}=box;
  const at=positions(box,width);
  const mask=expandMask(core,w,h,1);
  const base=restore(pixels,{box,mask});
  const {t,bias}=calibrateLayer(pixels,mark,core,layer,base);
  const color=bias.map(v=>v/(1-t));
  const max=(1-t)/t;
  const out=new Uint8ClampedArray(data);
  const known=new Uint8Array(w*h);
  const factors=new Float32Array(mask.length);
  const edgeFloor = mark.sign>0 && Math.min(...color)>245 ? 14 : 9;
  const boundary:number[]=[];
  // Retain fine detail within solid strokes. Only a mixed boundary and
  // the adjacent fringe may require directional interpolation.
  for(let i=0; i<mask.length; i++) {
    if(!mask[i])continue;
    const p=at(i);
    if(core[i]) {
      for(let c=0;c<3;c++) out[p+c]=(data[p+c]-bias[c])/t;
      if(i%w && i%w<w-1 && core[i-1] && core[i+1] && core[i-w] && core[i+w]
          && core[i-1+w] && core[i+1+w] && core[i-1-w] && core[i+1-w]) {
        known[i]=1;
        continue;
      }
    }
    boundary.push(i);
  }
  for(let pass=0;pass<2;pass++) {
    const source=new Uint8ClampedArray(out);
    for (const i of boundary) {
      const p=at(i), u=i%w, v=Math.floor(i/w);
      const bg=acrossEdge(source,pixels,box,mask,known,p,u,v,pass>0) ?? [base[p],base[p+1],base[p+2]];
      // Inverse compositing is linear in f = opacity / (1 - opacity).
      // Project onto that line in RGB and in channel differences. The
      // latter help separate changing brightness from a neutral overlay.
      let dot=0,norm=0;
      for(let c=0;c<3;c++) {
        const d=data[p+c]-color[c];
        dot+=d*(bg[c]-data[p+c]);
        norm+=d*d;
      }
      let tint=0,chroma=0;
      for(let c=0;c<3;c++){
        const k=(c+1)%3;
        const d=data[p+c]-color[c]-data[p+k]+color[k];
        tint+=d*(bg[c]-bg[k]-(data[p+c]-data[p+k]));
        chroma+=d*d;
      }
      let f=clamp((dot+8*tint)/Math.max(1,norm+8*chroma),0,max);
      const scale=Math.sqrt(norm/3);
      if (!core[i] && f*scale<edgeFloor) f=0;
      else if (core[i] && (max-f)*scale<Math.min(26,max*scale*.24)) f=max;
      factors[i]=f;
      const mix=f===0 || (f===max && core[i]) ? 1 : .82;
      for(let c=0;c<3;c++){
        const value=data[p+c]+(data[p+c]-color[c])*f;
        out[p+c]=bg[c]+mix*(value-bg[c]);
      }
    }
  }
  // On straight edges, many adjoining mixed pixels have the same coverage.
  // Use the median when both sides agree across several adjacent profiles.
  const axes=[1,w];
  for(const i of boundary){
    const u=i%w, v=Math.floor(i/w);
    if(!u||u===w-1||!v||v===h-1)continue;
    for(const d of axes){
      const normal=d===w?1:w;
      if(core[i+normal]===core[i-normal])continue;
      const coord=d===1?u:v, len=d===1?w:h;
      const values:number[]=[];
      let sideA=0,sideB=0;
      for(const dir of [-1,1]) for(let n=1;n<=6;n++){
        const j=i+dir*n*d;
        if(coord+n*dir<0||coord+n*dir>=len||core[j]!==core[i]||
          core[i+normal]!==core[j+normal]||core[i-normal]!==core[j-normal]||known[j])break;
        if(dir<0)sideA++;else sideB++;
        values.push(factors[j]);
      }
      if (values.length<6 || !sideA || !sideB) continue;
      values.sort((a,b)=>a-b);
      const mid=values[values.length>>1], spread=values[Math.floor(values.length*.75)]-values[Math.floor(values.length*.25)];
      const p=at(i);
      if(spread>.12*max || Math.abs(factors[i]-mid)>.55*max)continue;
      const f=mid*.8+.2*factors[i];
      for(let c=0;c<3;c++){
        const value=data[p+c]+(data[p+c]-color[c])*f;
        out[p+c]=clamp(value,out[p+c]-55,out[p+c]+55);
      }
      break;
    }
  }
  // Suppress isolated colour spikes after inversion, leaving genuine texture
  // inside the local range and every pixel outside the stroke mask intact.
  const clean = new Uint8ClampedArray(out);
  const offsets = [-1,1,-width,width,-width+1,width+1,-width-1,width-1];
  for (const i of boundary) {
    const p = at(i), col = p/4%width, row = Math.floor(p/4/width);
    if (out[p]===data[p] && out[p+1]===data[p+1] && out[p+2]===data[p+2]) continue;
    if (!col || !row || col===width-1 || row===height-1) continue;
    for (let c=0; c<3; c++) {
      const values = offsets.map(k=>out[p+c+4*k]).sort((a,b)=>a-b);
      const margin = Math.max(4,(values[5]-values[2])*.75);
      clean[p+c] = clamp(out[p+c],values[1]-margin,values[6]+margin);
    }
  }
  // Smooth surfaces contain little recoverable texture. Estimate noise from
  // the neighbouring ring and avoid turning quantization into visible dots.
  let quiet=0,total=0;
  for(let row=Math.max(0,box.y-8);row<Math.min(height-1,box.y+h+8);row++) {
    for(let col=Math.max(0,box.x-8);col<Math.min(width-1,box.x+w+8);col++) {
      if(row>=box.y && row<box.y+h && col>=box.x && col<box.x+w)continue;
      const p=(row*width+col)*4+1;
      if(Math.abs(data[p]-data[p+4])<=3 && Math.abs(data[p]-data[p+width*4])<=3)quiet++;
      total++;
    }
  }
  if(total>=80 && quiet>=total*.9) {
    for(let i=0;i<mask.length;i++) {
      if(!mask[i])continue;
      const p=at(i);
      if (clean[p]===data[p] && clean[p+1]===data[p+1] && clean[p+2]===data[p+2] &&
          (data[p+1]-base[p+1])*mark.sign<8) continue;
      for(let c=0;c<3;c++) clean[p+c]=base[p+c]+.2*(clean[p+c]-base[p+c]);
    }
  }
  return clean;
}

// On a small exact palette, estimate a line only from clean profiles outside
// the box. Continue its slope with real profiles of the same subpixel phase.
function flatGraphic(pixels: Pixels, box: Box) {
  const { data,width,height } = pixels;
  const { x,y,w,h } = box;
  const key = (p:number) => (data[p]<<16)+(data[p+1]<<8)+data[p+2];
  const at = (u:number,v:number) => 4*((y+v)*width+x+u);
  const pad = Math.min(16,x,y,width-x-w,height-y-h);
  if (pad<6) return null;
  const ring = new Set<number>();
  for (let j=-pad; j<h+pad; j++) for (let i=-pad; i<w+pad; i++) {
    if (i>=0 && j>=0 && i<w && j<h) continue;
    ring.add(key(at(i,j)));
    if (ring.size>80) return null;
  }
  const mask = new Uint8Array(w*h);
  let count = 0;
  for (let i=0; i<mask.length; i++) {
    if (ring.has(key(at(i%w,Math.floor(i/w))))) continue;
    mask[i] = 1;
    count++;
  }
  if (count<36 || count>mask.length*.39) return null;
  function continueLine(across: boolean) {
    const [u,v] = across ? [w,h] : [h,w];
    const scan = (i:number,j:number) => across ? at(i,j) : at(j,i);
    const a = key(scan(-pad,-pad)), b = key(scan(-pad,v+pad-1));
    if (a===b || key(scan(u+pad-1,-pad))!==a || key(scan(u+pad-1,v+pad-1))!==b) return null;
    const profile: [number,number][] = [];
    for (let i=-pad; i<u+pad; i++) {
      if (i>=0 && i<u) continue;
      let first=-pad, last=v+pad-1;
      while (first<last && key(scan(i,first))===a) first++;
      while (first<last && key(scan(i,last))===b) last--;
      if (last-first>Math.max(12,v*.22)) return null;
      profile.push([i,(first+last)/2]);
    }
    const mid = (u-1)/2;
    const center = profile.reduce((sum,p)=>sum+p[1],0)/profile.length;
    const slope = profile.reduce((sum,p)=>sum+(p[0]-mid)*(p[1]-center),0) /
      profile.reduce((sum,p)=>sum+(p[0]-mid)**2,0);
    if (Math.abs(slope)>1 || profile.some(([i,j])=>Math.abs(j-center-(i-mid)*slope)>.75)) return null;
    const result = new Uint8ClampedArray(data);
    for (let i=0; i<u; i++) {
      let donor=0, loss=Infinity, shift=0;
      for (const [col] of profile) {
        const d = (col-i)*slope;
        const cost = Math.abs(d-Math.round(d))+.00004*Math.abs(col-i);
        if (cost<loss) { loss=cost; donor=col; shift=Math.round(d); }
      }
      for (let j=0; j<v; j++) {
        if (!mask[across ? j*w+i : i*w+j]) continue;
        const p = scan(i,j), q = scan(donor,clamp(j+shift,-pad,v+pad-1));
        for (let k=0; k<3; k++) result[p+k]=data[q+k];
      }
    }
    return result;
  }
  return continueLine(true) ?? continueLine(false) ?? restore(pixels,{box,mask});
}

// When natural texture wins the luminance ridge test, look for interiors
// that are locally flat and have a large contrast against BOTH flanks.
function plateaus(pixels: Pixels, mark: Mark) {
  const {data,width}=pixels, {w,h}=mark.box, at=positions(mark.box,width);
  const masks=[new Uint8Array(w*h),new Uint8Array(w*h)];
  const mean=(q:number)=>(data[q]+data[q+1]+data[q+2])/3;
  const reach=clamp(Math.round(Math.min(w,h)*.10),3,10);
  for(let y=reach;y<h-reach;y++)for(let x=reach;x<w-reach;x++){
    const i=y*w+x,p=at(i);
    const center=mean(p);
    let variation=0;
    for(const step of [4,-4,4*width,-4*width]) variation+=Math.abs(mean(p+step)-center);
    if(variation>36)continue;
    for(const sign of [1,-1]) {
      let count=0;
      for(const d of [4,4*width,4*(width+1),4*(width-1)]) {
        if((center-mean(p-reach*d))*sign>35 && (center-mean(p+reach*d))*sign>35) count++;
      }
      if(count>=2)masks[sign>0?0:1][i]=1;
    }
  }
  let best: {mark: Mark; layer: Layer; quality: number} | null = null;
  for(const sign of [1,-1]){
    const mask=masks[sign>0?0:1];
    const count=mask.reduce((a,b)=>a+b,0);
    if(count<w*h*.025 || count>w*h*.32)continue;
    const trial={...mark,mask,sign};
    const base=restore(pixels,{box:mark.box,mask:expandMask(mask,w,h,2)});
    const layer=fitLayer(pixels,base,trial);
    if(!layer || layer.score<.45)continue;
    const quality=layer.score*count;
    if(!best || quality>best.quality)best={mark:trial,layer,quality};
  }
  return best;
}

export function correct(pixels: Pixels, box: Box) {
  if (box.w*box.h>500_000 || Math.min(box.w,box.h)<6) return null;
  const found = estimate(pixels,box);
  if (!found) return null;
  const flat = flatGraphic(pixels,box);
  if (flat) return flat;
  let mark = found.mark;
  const base = restore(pixels,found.area);
  let layer = fitLayer(pixels,base,mark);
  // Clutter can swamp the initial ridges. Try interiors only, at the
  // same fit threshold. Both proposals must still pass the flank test.
  if (!layer) {
    const {mask,box:{w}}=mark;
    const inner=mask.map((v,i)=>v && i%w && i%w<w-1 && mask[i-1] && mask[i+1] &&
      mask[i-w] && mask[i+w] ? 1 : 0);
    layer=fitLayer(pixels,base,{...mark,mask:inner});
  }
  // Try a second polarity only with strong, flat, opposing profiles.
  if (!layer) {
    const trial = plateaus(pixels,mark);
    if (!trial) return null;
    mark=trial.mark;
    layer=trial.layer;
  }
  const core = findCore(pixels,mark,layer);
  if (!core) return null;
  const strokes = pairedStrokes(pixels,mark,layer,core);
  if (!strokes) return null;
  const result = recoverTexture(pixels,mark,strokes,layer);
  const repaired = {...pixels,data:result};
  const left = estimate(repaired,box);
  if (left && left.mark.sign===mark.sign) {
    // A bright natural ridge can survive outside the lettering. Reject
    // substantial overlap OR fresh evidence of a coherent residual layer.
    const overlap = left.mark.mask.reduce((sum,v,i)=>sum+v*strokes[i],0);
    if (overlap>strokes.reduce((sum,v)=>sum+v,0)*.15 ||
        pairedStrokes(repaired,left.mark,layer)) return null;
  }
  return result;
}

export function repairRectangle(source: PhotoSource, box: Box) {
  if (box.w*box.h>500_000) return null;
  const canvas = imageToCanvas(source);
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  if (!ctx) throw Error('Canvas unavailable');
  const x = Math.max(0,box.x-68), y = Math.max(0,box.y-68);
  const w = Math.min(canvas.width,box.x+box.w+68)-x;
  const h = Math.min(canvas.height,box.y+box.h+68)-y;
  const pixels = ctx.getImageData(x,y,w,h);
  // Layer inversion assumes an opaque photograph. Respect transparent artwork.
  for (let row=box.y-y; row<box.y-y+box.h; row++) {
    for (let col=box.x-x; col<box.x-x+box.w; col++) {
      if (pixels.data[4*(row*w+col)+3]!==255) { canvas.width=0; return null; }
    }
  }
  const out = correct(pixels,{...box,x:box.x-x,y:box.y-y});
  if (!out) { canvas.width=0; return null; }
  pixels.data.set(out);
  ctx.putImageData(pixels,x,y);
  return canvas;
}
