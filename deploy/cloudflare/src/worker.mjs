import {DurableObject} from 'cloudflare:workers';
import {Buffer} from 'node:buffer';
import {randomBytes} from 'node:crypto';
import {treeSchema,expandBranches,ApiError,fail,token,hash,withTransaction,actionForTree} from '../../../server/tree-core.mjs';
import {linkSchema,shortCode,nickname,setTitle,resolveLink,decorateLinks} from './links.mjs';
import {normalizePhoto,PhotoFailure} from './photo.mjs';
const HOSTED_TREE_LIMIT=250, CREATION_WINDOW=3600000, CREATIONS_PER_HOUR=10;
const security={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
const json=(data,status=200,headers={})=>Response.json(data,{status,headers:{...security,...headers}});
const missing=()=>json({error:{code:'not_found',message:'This page is unavailable.'}},404);
function problem(e) {
  if(e instanceof ApiError || e instanceof PhotoFailure) return json({error:{message:e.message,code:e.code}},e.status,e.retryAfter?{'Retry-After':String(e.retryAfter)}:{});
  return json({error:{message:'Couldn’t open the tree. Please try again.',code:'server_error'}},500);
}
async function bounded(stream,cap){
  if(!stream)fail(400,'empty','Missing request.');
  const reader=stream.getReader();let bytes=0;const chunks=[];
  while(true){
    const {done,value}=await reader.read(); if(done)break;
    if((bytes+=value.byteLength)>cap){reader.cancel().catch(()=>{});fail(413,'too_large','Try a smaller photo.');}
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function object(text){
  let value;try{value=JSON.parse(text);}catch{}
  if(!value||typeof value!=='object'||Array.isArray(value))fail(400,'invalid_request','Check this request.');
  return value;
}
function connect(storage){
  const sql=storage.sql;
  const schema=(treeSchema+linkSchema+`    CREATE TABLE IF NOT EXISTS hosted_root (
      singleton INTEGER PRIMARY KEY CHECK (singleton=1),
      tree_id TEXT NOT NULL UNIQUE REFERENCES trees(id) ON DELETE RESTRICT
    );
    CREATE TABLE IF NOT EXISTS creations (
      initial_digest TEXT PRIMARY KEY NOT NULL CHECK(length(initial_digest)=64),
      tree_id TEXT UNIQUE REFERENCES trees(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS installed (singleton INTEGER PRIMARY KEY CHECK(singleton=1),checksum TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS creation_time ON creations(created_at);
  `).split(';');
  const db={
    transactionSync:work=>storage.transactionSync(work),
    prepare:q=>({
      get:(...args)=>sql.exec(q,...args).toArray()[0],
      all:(...args)=>sql.exec(q,...args).toArray(),
      run:(...args)=>{const cursor=sql.exec(q,...args);cursor.toArray();return {changes:sql.exec("SELECT changes() AS n").one().n};}
    })
  };
  expandBranches(db);
  for(const statement of schema)if(statement.trim())sql.exec(statement);
  return db;
}
function createHostedTree(db, body, now, maximum) {
  // An explicit, independent 256-bit owner key is generated in the browser.
  // The retry receipt is the digest only. No create response ever contains a
  // visit link, owner link, tree identifier, or other tree's contents.
  const digest=body.ownerDigest;
  const name=nickname(body.nickname===undefined?'':body.nickname);
  if(Object.keys(body).some(k=>!['ownerDigest','nickname'].includes(k)) || typeof digest!=='string' || !/^[a-f0-9]{64}$/.test(digest)) {
    fail(400,'invalid_request','Use Create My Own Tree to make a fresh private link.');
  }
  return withTransaction(db,()=>{
    const since=now-CREATION_WINDOW;
    db.prepare('DELETE FROM creations WHERE tree_id IS NULL AND created_at<=?').run(since);
    const prior=db.prepare('SELECT tree_id FROM creations WHERE initial_digest=?').get(digest);
    if(prior) {
      if(prior.tree_id && db.prepare('SELECT 1 FROM trees WHERE id=? AND manage_hash=?').get(prior.tree_id,digest)) return 200;
      fail(409,'retired_key','That private link has been replaced or retired. Start again.');
    }
    if(db.prepare('SELECT 1 FROM trees WHERE visit_hash=? OR manage_hash=?').get(digest,digest)) {
      fail(409,'invalid_key','Choose a new private link.');
    }
    if(db.prepare('SELECT count(*) AS n FROM trees').get().n>=maximum) {
      fail(409,'trees_full','All available trees are in use. Existing invitations still work.');
    }
    const recent=db.prepare('SELECT count(*) AS n, min(created_at) AS oldest FROM creations WHERE created_at>?').get(since);
    if(recent.n>=CREATIONS_PER_HOUR) {
      const retryAfter=Math.max(1,Math.ceil((recent.oldest-since)/1000));
      fail(429,'creation_paused','Several trees were just made. Try again in '+Math.ceil(retryAfter/60)+' min.',{retryAfter});
    }
    const id=randomBytes(16).toString('hex'),visit=token();
    db.prepare('INSERT INTO trees (id, visit_key, visit_hash, manage_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id,visit,hash(visit),digest,now);
    db.prepare('INSERT INTO creations (initial_digest,tree_id,created_at) VALUES (?,?,?)').run(digest,id,now);
    if(name)setTitle(db,id,name);
    return 201;
  });
}

export class ChristmasTree extends DurableObject{
  constructor(ctx,env){
    super(ctx,env);
    this.db=connect(ctx.storage);
    this.pending=new Map();
    this.rates=new Map();
    this.ready=!!this.db.prepare('SELECT singleton FROM installed').get();
  }
  health(){return json({ok:true,ready:true,migrated:this.ready});}
  limit(ip,kind,max,window=60000){
    const now=Date.now(),key=kind+ip;
    if(this.rates.size>=6000) for(const [k,v] of this.rates)if(v.end<=now)this.rates.delete(k);
    let record=this.rates.get(key);
    if(!record||record.end<=now){
      if(this.rates.size>=6000) fail(429,'busy','Try again shortly.');
      this.rates.set(key,record={n:0,end:now+window});
    }
    if(++record.n>max)fail(429,'slow_down','Please wait and try again.',{retryAfter:Math.ceil((record.end-now)/1000)});
  }
  async serve(stream,cookie,ip,creation){
    try{
      this.limit(ip,'requests',240);
      if(creation)this.limit(ip,'create',4,600000);
      const body=object(await bounded(stream,creation?512:730000));
      // Reserve all 25 possible legacy slots until transfer completes.
      if(creation)return json({created:true},createHostedTree(this.db,body,Date.now(),this.ready?HOSTED_TREE_LIMIT:HOSTED_TREE_LIMIT-25));
      if(body.action==='photo')this.limit(ip,'photo',60);
      else if(body.action!=='read')this.limit(ip,'edit',60);
      if(body.action==='save'&&typeof body.photo==='string'&&body.photo.startsWith('data:'))this.limit(ip,'upload',16);
      const cookies=[];
      const wasShort=shortCode(body.manage)||shortCode(body.visit);
      const failures=this.rates.get('miss'+ip);
      if(wasShort&&failures?.end>Date.now()&&failures.n>=10)
        fail(429,'slow_down','Too many incorrect codes. Please wait a minute.');
      let access;
      try{access=resolveLink(this.db,body,cookie);}
      catch(e){if(wasShort)this.limit(ip,'miss',10);throw e;}
      const {tree,owner}=access;
      if(body.action==='ownerKey'||body.action==='session'||body.action==='rename'){
        if(!owner)fail(403,'owner_required','Use the private owner link.');
        if(body.action==='ownerKey')return json({key:body.manage});
        if(body.action==='session')return json({unlocked:true});
        setTitle(this.db,tree.id,nickname(body.nickname));
        body.action='read';
      }
      if(body.action==='rotateVisit')this.limit(ip,'rotate',12,3600000);
      const result=await actionForTree(this.db,{headers:{cookie}},body,cookies,Date.now,true,this.pending,true,normalizePhoto);
      decorateLinks(this.db,body,tree,result,cookies,wasShort);
      const response=result.binary?new Response(result.binary,{headers:{...security,'Content-Type':result.type}}):json(result);
      for(const item of cookies)response.headers.append('Set-Cookie',item);
      return response;
    }catch(e){return problem(e);}
  }
  async install(stream){
    try{
      const text=await bounded(stream,12*1024*1024),check=hash(text);
      const {trees,contributions,creations,root}=object(text);
      if(!Array.isArray(trees)||!trees.length||trees.length>25||!Array.isArray(contributions)||!Array.isArray(creations))return missing();
      const db=this.db;
      const receipt={accepted:true,check,trees:trees.length,contributions:contributions.length};
      const prior=db.prepare('SELECT checksum FROM installed').get();
      if(prior)return prior.checksum===check?json(receipt):missing();
      withTransaction(db,()=>{
        if(db.prepare('SELECT count(*) AS n FROM trees').get().n+trees.length>HOSTED_TREE_LIMIT)throw Error('Capacity');
        const offset=db.prepare('SELECT coalesce(max(id),0) AS n FROM contributions').get().n;
        for(const t of trees){
          if(hash(t.visit_key)!==t.visit_hash)throw Error('Invalid tree');
          db.prepare('INSERT INTO trees(id,visit_key,visit_hash,manage_hash,photos_allowed,created_at) VALUES(?,?,?,?,?,?)')
            .run(t.id,t.visit_key,t.visit_hash,t.manage_hash,t.photos_allowed,t.created_at);
        }
        db.prepare('INSERT INTO hosted_root(singleton,tree_id) VALUES(1,?)').run(root);
        for(const c of creations){
          if(c.tree_id===root)throw Error('Protected root');
          db.prepare('INSERT INTO creations(initial_digest,tree_id,created_at) VALUES(?,?,?)').run(c.initial_digest,c.tree_id,c.created_at);
        }
        for(const c of contributions){
          const photo=c.photo===null?null:Buffer.from(c.photo,'base64');
          db.prepare('INSERT INTO contributions(id,tree_id,slot,style,message,signature,audience,sender_hash,hidden,removed,photo,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(c.id+offset,c.tree_id,c.slot,c.style,c.message,c.signature,c.audience,c.sender_hash,c.hidden,c.removed,photo,c.updated_at);
        }
        db.prepare('INSERT INTO installed(singleton,checksum) VALUES(1,?)').run(check);
      });
      this.ready=true;
      return json(receipt);
    }catch(e){return problem(e);}
  }
}
export default {
  async fetch(request,env) {
    try{
      const u=new URL(request.url),h=request.headers;
      // The public site normally reaches the object through the Pages binding.
      // An existing HTTPS Worker can optionally redirect older invitations.
      const ORIGIN=env.WORKER_ORIGIN, PUBLIC_SITE=env.SITE_ORIGIN;
      if (u.origin===ORIGIN && (u.protocol!=='https:' || !PUBLIC_SITE || new URL(PUBLIC_SITE).protocol!=='https:')) return missing();
      if((u.origin!==ORIGIN&&u.origin!=='http://127.0.0.1:8978')||u.search)return missing();
      // Preserve existing fragments in the browser. Only the private transfer
      // and API remain at this host. Public invitations are issued on Pages.
      if(u.origin===ORIGIN && ['GET','HEAD'].includes(request.method) && u.pathname!=='/healthz' && u.pathname!=='/_move' && !u.pathname.startsWith('/api/')){
        return new Response(null,{status:302,headers:{...security,Location:PUBLIC_SITE}});
      }
      const tree=env.TREES.getByName('christmas-forest-v1');
      if(u.pathname==='/healthz'&&request.method==='GET')return tree.health();
      if(u.pathname==='/_move'){
        const auth=h.get('authorization')||'';
        if(request.method!=='POST'||!env.IMPORT_HASH||!(Date.now()<Number(env.IMPORT_UNTIL))||!/^Bearer [0-9a-f]{64}$/.test(auth)||hash(auth.slice(7))!==env.IMPORT_HASH)return missing();
        return tree.install(request.body);
      }
      if(u.origin==='http://127.0.0.1:8978'&&!u.pathname.startsWith('/api/'))return env.ASSETS.fetch(request);
      if(!['/api/tree','/api/trees'].includes(u.pathname))return missing();
      if(request.method!=='POST')fail(405,'method_not_allowed','Use POST.');
      if(h.get('origin')!==u.origin||!['same-origin','none',null].includes(h.get('sec-fetch-site')))fail(403,'origin','Open the original tree link.');
      if(!/^application\/json(?:\s*;|$)/i.test(h.get('content-type')||''))fail(415,'invalid_request','Use JSON.');
      const creation=u.pathname==='/api/trees';
      if(Number(h.get('content-length'))>(creation?512:730000))fail(413,'too_large','Try a smaller photo.');
      return await tree.serve(request.body,h.get('cookie')||'',hash(h.get('cf-connecting-ip')||'local'),creation);
    }catch(e){return problem(e);}
  }
};
