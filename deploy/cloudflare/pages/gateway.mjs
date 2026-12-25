// Same-origin Pages requests reach the existing Durable Object by binding.
const security={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
const reject=(code,message,status)=>Response.json({error:{code,message}},{status,headers:security});
const missing=()=>reject('not_found','This page is unavailable.',404);
export default {
 async fetch(request,env) {
  try {
   const url=new URL(request.url),h=request.headers;
   if(url.protocol!=='https:'||url.origin!==env.SITE_ORIGIN)return missing();
   const path=url.pathname;
   if(path==='/_move'||path==='/_worker.js'||path==='/_routes.json')return missing();
   if(!path.startsWith('/api/')&&path!=='/healthz')return env.ASSETS.fetch(request);
   if(url.search)return missing();
   if(path==='/healthz'&&request.method==='GET'){
     const result=await env.TREES.getByName('christmas-forest-v1').health();
     if(!(await result.json()).ok)throw Error('Storage unavailable');
     return Response.json({ok:true},{headers:security});
   }
   if(!['/api/tree','/api/trees'].includes(path))return missing();
   if(request.method!=='POST')return reject('method_not_allowed','Use POST.',405);
   if(h.get('origin')!==url.origin||!['same-origin','none',null].includes(h.get('sec-fetch-site')))return reject('origin','Open the original tree link.',403);
   if(!/^application\/json(?:\s*;|$)/i.test(h.get('content-type')||''))return reject('invalid_request','Use JSON.',415);
   const creation=path==='/api/trees';
   if(Number(h.get('content-length'))>(creation?512:730000))return reject('too_large','Try a smaller photo.',413);
   const address=new TextEncoder().encode(h.get('cf-connecting-ip')||'unknown');
   const ip=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',address)),c=>c.toString(16).padStart(2,'0')).join('');
   return await env.TREES.getByName('christmas-forest-v1').serve(request.body,h.get('cookie')||'',ip,creation);
  } catch {
   return reject('unavailable','Please try again shortly.',503);
  }
 }
};
