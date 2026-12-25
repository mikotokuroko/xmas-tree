// Browser input is first reduced to a still image. Treat the wire data as
// untrusted anyway. Parse canvas bounds before allocating decoder memory.
import {Buffer} from 'node:buffer';
import jpeg,{init as initJpeg} from '@jsquash/jpeg/decode.js';
import png,{init as initPng} from '@jsquash/png/decode.js';
import webp,{init as initWebp} from '@jsquash/webp/decode.js';
import jpegWasm from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm';
import pngWasm from '@jsquash/png/codec/pkg/squoosh_png_bg.wasm';
import webpWasm from '@jsquash/webp/codec/dec/webp_dec.wasm';
import encodeWasm from '@jsquash/webp/codec/enc/webp_enc.wasm';
import makeEncoder from '@jsquash/webp/codec/enc/webp_enc.js';
import {initEmscriptenModule} from '@jsquash/webp/utils.js';
import {defaultOptions} from '@jsquash/webp/meta.js';

const maxBytes=512*1024, maxEdge=1200, kept=96*1024;
const bad=()=>{ throw new PhotoFailure(400,'invalid_image','Choose a readable still photo.'); };
export class PhotoFailure extends Error {
  constructor(status,code,message){super(message);this.code=code;this.status=status;}
}
const tooLarge=()=>{throw new PhotoFailure(413,'too_large','Try a smaller photo.');};
const invalid=()=>{throw new PhotoFailure(415,'unsupported_image','Choose a still JPG, PNG or WebP.');};
function bounds(width,height){
  if(!(width>0 && height>0)) bad();
  if(width>maxEdge || height>maxEdge) tooLarge();
  return {width,height};
}
function jpegSize(b){
  if(b.readUInt16BE(0)!==0xffd8) invalid();
  let i=2,frame=null,scan=false,count=0;
  while(i+1<b.length) {
    if(++count>8192) bad();
    if(b[i++]!==255) bad();
    while(b[i]===255) i++;
    const m=b[i++];
    if(m===217) {
      if(!scan||!frame||i!==b.length) bad();
      return frame;
    }
    if(m===216||!m||i+2>b.length) bad();
    const n=b.readUInt16BE(i);
    if(n<2||i+n>b.length) bad();
    if([192,193,194].includes(m)){
      if(frame||n<11||b[i+2]!==8||![1,3,4].includes(b[i+7])) bad();
      frame=bounds(b.readUInt16BE(i+5),b.readUInt16BE(i+3));
    } else if((m>=192&&m<=207&&m!==196)||m===220) invalid();
    i+=n;
    if(m===218){
      if(!frame) bad();
      scan=true;
      while(i<b.length-1){
        if(b[i]!==255){i++;continue;}
        if(b[i+1]===0||(b[i+1]>=208&&b[i+1]<=215)){i+=2;continue;}
        break;
      }
    }
  }
  bad();
}
function pngSize(b) {
  if(b.toString('hex',0,8)!=='89504e470d0a1a0a') invalid();
  let i=8,size,pixels=false,c=0;
  const pieces=[b.subarray(0,8)];
  while(i+12<=b.length){
    if(++c>512) bad();
    const n=b.readUInt32BE(i),tag=b.toString('latin1',i+4,i+8),end=i+12+n;
    if(end>b.length||!size&&tag!=='IHDR') bad();
    if(tag==='IHDR') {
      if(size||n!==13) bad();
      size=bounds(b.readUInt32BE(i+8),b.readUInt32BE(i+12));
    }
    if(['acTL','fcTL','fdAT'].includes(tag)) invalid();
    // Remove unneeded ancillary data before any decompression of metadata.
    if(['IHDR','PLTE','IDAT','IEND','tRNS'].includes(tag))pieces.push(b.subarray(i,end));
    else if(!/^[a-z][A-Za-z]{3}$/.test(tag))bad();
    if(tag==='IDAT')pixels=true;
    if(tag==='IEND'){
      if(n||!pixels||end!==b.length)bad();
      return {...size,bytes:Buffer.concat(pieces)};
    }
    i=end;
  }
  bad();
}
function webpSize(b) {
  if(b.toString('latin1',0,4)!=='RIFF'||b.toString('latin1',8,12)!=='WEBP') invalid();
  if(b.readUInt32LE(4)!==b.length-8)bad();
  let i=12,frame=null,box=null,c=0;
  while(i+8<=b.length){
    if(++c>48)bad();
    const tag=b.toString('latin1',i,i+4),n=b.readUInt32LE(i+4),j=i+8;
    i=j+n+(n&1);
    if(i>b.length)bad();
    if(tag==='ANIM'||tag==='ANMF')invalid();
    if(tag==='VP8X'){
      if(n!==10||box||j!==20)bad();
      if(b[j]&2)invalid();
      box=bounds(1+b.readUIntLE(j+4,3),1+b.readUIntLE(j+7,3));
    } else if(tag==='VP8 '){
      if(frame||n<10||b.toString('hex',j+3,j+6)!=='9d012a')bad();
      frame=bounds(b.readUInt16LE(j+6)&16383,b.readUInt16LE(j+8)&16383);
    } else if(tag==='VP8L'){
      if(frame||n<5||b[j]!==47)bad();
      const d=b.readUInt32LE(j+1);
      frame=bounds(1+(d&16383),1+((d>>>14)&16383));
    } else if(!['ALPH','ICCP','EXIF','XMP '].includes(tag))bad();
  }
  if(i!==b.length||!frame||box&&(frame.width!==box.width||frame.height!==box.height))bad();
  return frame;
}

const quiet={print(){},printErr(){}};
const codecs={
  jpeg:{inspect:jpegSize,decode:jpeg,load:()=>initJpeg(jpegWasm,quiet)},
  png:{inspect:pngSize,decode:png,load:()=>initPng(pngWasm)},
  webp:{inspect:webpSize,decode:webp,load:()=>initWebp(webpWasm,quiet)}
};
// The Emscripten instances contain only CPU work, with no persisted requests,
// object state, network I/O or credentials. Each encode copies its result.
let encoder;
function smaller(image){
  const width=Math.max(1,Math.floor(image.width/2)),height=Math.max(1,Math.floor(image.height/2));
  const data=new Uint8ClampedArray(width*height*4);
  const stride=4*image.width,px=image.data;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const a=y*2*stride+8*x,b=a+(image.width>1?4:0),c=a+(image.height>1?stride:0),d=c+b-a;
    for(let k=0;k<4;k++)data[4*(y*width+x)+k]=(px[a+k]+px[b+k]+px[c+k]+px[d+k]+2)>>>2;
  }
  return {data,width,height};
}
export async function normalizePhoto(url){
  try {
    if(typeof url!=='string'||url.length>4*Math.ceil(maxBytes/3)+32)tooLarge();
    const head=/^data:image\/(jpeg|png|webp);base64,/.exec(url);
    if(!head)invalid();
    const raw=url.slice(head[0].length),b=Buffer.from(raw,'base64');
    if(!b.length||b.toString('base64')!==raw)bad();
    if(b.length>maxBytes)tooLarge();
    const codec=codecs[head[1]],info=codec.inspect(b),bytes=info.bytes||b;
    if(!codec.ready)codec.ready=codec.load();
    await codec.ready;
    let image=await codec.decode(new Uint8Array(bytes).buffer);
    const rightSize=(image.width===info.width&&image.height===info.height)||
      (image.width===info.height&&image.height===info.width);
    if(!rightSize||image.data.byteLength!==4*info.width*info.height)bad();
    const enc=await (encoder ||= initEmscriptenModule(makeEncoder,encodeWasm,quiet));
    for(const quality of [82,74,66,58]){
      const file=enc.encode(image.data,image.width,image.height,{...defaultOptions,quality,method:2,low_memory:1});
      if(!file?.byteLength)bad();
      if(file.byteLength<=kept){
        const out=Buffer.from(file);
        const check=webpSize(out);
        if(check.width!==image.width||check.height!==image.height)bad();
        return out;
      }
      image=smaller(image);
    }
    tooLarge();
  } catch(e) {
    if(e instanceof PhotoFailure) throw e;
    bad();
  }
}
