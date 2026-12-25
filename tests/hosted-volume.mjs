// All inputs are generated locally, in a fresh temporary SQLite database.
// With no arguments, exercise the working service across a restart. Supply two
// staged directories to rehearse the migration from the original one-tree build.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,statSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import { request } from 'node:http';
import sharp from 'sharp';
import {fileURLToPath} from 'node:url';
assert([2,4].includes(process.argv.length),'Supply either no arguments or two clean staged directories.');
const staged=process.argv[3]?resolve(process.argv[3]):fileURLToPath(new URL('../',import.meta.url));
const prior=await import(join(process.argv[2]?resolve(process.argv[2]):staged,'server/index.mjs'));
const current=await import(join(staged,'server/index.mjs'));
const archive=await import(join(staged,'server/railway.mjs'));
const dir=mkdtempSync(join(tmpdir(),'trees-legacy-smoke-')),dbPath=join(dir,'trees.sqlite');
const digest=v=>createHash('sha256').update(v).digest('hex');
const owner=randomBytes(32).toString('base64url');
const host='preview.invalid',origin='https://'+host;
let now=Date.UTC(2026,11,25),app;
const runServer=async(module,settings={})=>{
  app=module.createServer({dbPath,origin,railway:true,clock:()=>now,...settings});
  await new Promise((y,n)=>app.once('error',n).listen(0,'127.0.0.1',y));
};
const stop=async()=>{if(app?.listening)await new Promise(done=>app.close(done));};
const submit=(body,route='/api/tree',cookie='',ip=1)=>new Promise((resolve,reject)=>{
  const data=JSON.stringify(body);
  const req=request({host:'127.0.0.1',port:app.address().port,method:'POST',path:route,headers:{
    host,cookie,origin,'x-forwarded-host':host,'x-forwarded-proto':'https','x-real-ip':'192.0.2.'+ip,
    'content-type':'application/json','content-length':Buffer.byteLength(data)
  }},res=>{
    const parts=[];res.on('data',s=>parts.push(s));res.on('end',()=>{
      const bytes=Buffer.concat(parts);
      resolve({status:res.statusCode,body:res.headers['content-type'].includes('image/')?bytes:JSON.parse(bytes),cookie:res.headers['set-cookie']?.[0].split(';')[0]});
    });
  });req.on('error',reject);req.end(data);
});
try{
  await runServer(prior,{firstOwnerDigest:digest(owner)});
  const visit=(await submit({manage:owner,action:'read'})).body.visit;
  const sender=(await submit({visit,action:'read'})).cookie;
  const sample=await sharp({create:{width:16,height:23,channels:3,background:'#a12b32'}}).png().toBuffer();
  const record={visit,slot:0,style:'horse',action:'save',message:'Private example',audience:'owner'};
  assert.equal((await submit({...record,photo:'data:image/png;base64,'+sample.toString('base64')},'/api/tree',sender)).status,200);
  const original=await submit({manage:owner,slot:0,action:'photo'});
  assert(Buffer.isBuffer(original.body));await stop();
  assert.equal(await archive.backupBeforeUpgrade(dbPath,now),Boolean(process.argv[2]));
  await runServer(current);
  const confirm=await submit({manage:owner,action:'read'});
  assert(confirm.body.visit===visit && confirm.body.owner && confirm.body.decorations[0].message===record.message);
  assert.deepEqual((await submit({manage:owner,slot:0,action:'photo'})).body,original.body);
  assert.equal((await submit({visit,slot:0,action:'photo'})).status,404);
  assert.equal((await submit({...record,message:'Still mine'},'/api/tree',sender)).body.mine,0);
  for(let i=1;i<current.HOSTED_TREE_LIMIT;i++){
    if(i%9===0) now+=3600001;
    const next=randomBytes(32).toString('base64url');
    assert.equal((await submit({ownerDigest:digest(next)},'/api/trees','',i+2)).status,201);
    const own=await submit({action:'read',manage:next});
    assert(own.body.owner && own.body.decorations.length===0 && own.body.visit!==visit && own.body.canDiscard);
    assert.equal((await submit({action:'read',manage:next,visit})).status,403);
  }
  assert.equal((await submit({ownerDigest:digest('extra')},'/api/trees','',100)).body.error.code,'trees_full');
  await stop();
  console.log('PASS. Original permissions, private photo and edit rights retained. 25 trees isolated.');
  // Synthetic byte reservations only. Never send the manufactured blobs to a browser.
  const db=new DatabaseSync(dbPath);
  db.exec('PRAGMA max_page_count=24576; PRAGMA journal_size_limit=8388608; PRAGMA wal_autocheckpoint=512; PRAGMA secure_delete=ON;');
  const root=db.prepare('SELECT tree_id FROM hosted_root').get().tree_id;
  const trees=db.prepare('SELECT id FROM trees').all();
  const pad=db.prepare("INSERT INTO contributions(tree_id,slot,style,message,signature,audience,sender_hash,removed,photo,updated_at) VALUES(?,?,'bell',?,?,'owner',?,0,zeroblob(?),?)");
  const tomb=db.prepare('INSERT INTO contributions(tree_id,slot,sender_hash,removed,updated_at) VALUES(?,0,?,1,?)');
  db.exec('DELETE FROM contributions');
  for(const {id} of trees) {
    for(let i=0;i<12;i++)pad.run(id,i,'🌲'.repeat(1000),'🌲'.repeat(60),digest(id+i),id===root?5*1024*1024:96*1024,now);
    db.exec('BEGIN');
    for(let i=12;i<256;i++)tomb.run(id,digest(id+i),now);
    db.exec('COMMIT');
  }
  const m=db.prepare('SELECT count(*) AS rows, count(photo) AS occupied, sum(length(photo)) AS bytes FROM contributions').get();
  assert.equal(m.rows,6400);assert.equal(m.occupied,300);assert.equal(m.bytes,87*1024*1024);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close();
  const bytes=statSync(dbPath).size;assert(bytes<96*1024*1024);
  await archive.dailySnapshot(dbPath,now);const history=await archive.dailySnapshot(dbPath,now+86400000);
  assert.equal(await archive.exportSnapshot(dbPath,'20261226T122000Z'),'verified');
  const size=d=>readdirSync(d,{withFileTypes:true}).reduce((sum,item)=>sum+(item.isFile()?statSync(join(d,item.name)).size:size(join(d,item.name))),0);
  const total=size(dir);
  const peak=total+96*1024*1024+32*1024*1024;
  assert(peak<500000000);
  await runServer(current);
  assert.equal((await submit({manage:owner,action:'read'})).body.decorations.length,12);
  assert.equal((await submit({visit,action:'read'})).body.decorations.length,12);
  console.log('PASS worst-case synthetic bytes, recovery and restart',{...m,database:bytes,volume:total,history:history.bytes,peakWithReserve:peak});
}finally{await stop();rmSync(dir,{recursive:true,force:true});}
