// All traffic uses a temporary loopback listener. The reserved .invalid
// hostname and fixtures never resolve over the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { mkdtemp, readFile, readdir, rm, stat, copyFile, mkdir, symlink, writeFile, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { createServer, HOSTED_TREE_LIMIT, TREE_APPLICATION_ID, hostedVersion } from '../server/index.mjs';
import { railwaySettings, exportSnapshot, dailySnapshot, snapshotMonitor, backupBeforeUpgrade } from '../server/railway.mjs';
import { stage, sources } from '../deploy/railway/prepare.mjs';

const host='tree.invalid';
const origin='https://'+host;
const fixture='A'.repeat(43);
const digest=value=>createHash('sha256').update(value).digest('hex');
const initial=digest(fixture);
const headers={host,origin,'x-forwarded-host':host,'x-forwarded-proto':'https','x-real-ip':'192.0.2.4'};
async function scratch(t){
  const dir=await mkdtemp(join(tmpdir(),'tree-railway-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
async function launch(path,firstOwnerDigest=undefined,options={}) {
  const server=createServer({railway:true,origin,dbPath:path,firstOwnerDigest,...options});
  await new Promise((done,no)=>server.once('error',no).listen(0,'127.0.0.1',done));
  const port=server.address().port;
  const send=(body,opts={})=>new Promise((done,no)=>{
    const payload=body?JSON.stringify(body):'';
    const custom={...headers,...opts.headers};
    if(body) Object.assign(custom,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)});
    for (const name in custom) if(custom[name]===null) delete custom[name];
    const req=request({host:'127.0.0.1',port,path:opts.path||'/api/tree',method:body?'POST':'GET',headers:custom},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('end',()=>{
        const bytes=Buffer.concat(chunks);
        const type=res.headers['content-type']||'';
        done({status:res.statusCode,headers:res.headers,cookie:res.headers['set-cookie']?.[0].split(';')[0],
          data:type.startsWith('application/json')?JSON.parse(bytes):type.startsWith('image/')?bytes:bytes.toString('utf8')});
      });
    });
    req.on('error',no);req.end(payload);
  });
  return {send,stop:()=>new Promise(done=>server.close(done))};
}
const read={action:'read',manage:fixture};
test('hosted entry requires the dedicated Railway domain, HTTPS-only service, assigned port and real volume mount',()=>{
  const env={RAILWAY_PUBLIC_DOMAIN:'unit-tree.up.railway.app',RAILWAY_PROJECT_ID:'test',
    RAILWAY_SERVICE_ID:'test',RAILWAY_VOLUME_NAME:'test',RAILWAY_VOLUME_MOUNT_PATH:'/data',PORT:'8080'};
  const mounted='40 31 8:99 / /data rw,nosuid - ext4 test rw\n';
  const config=railwaySettings(env,mounted);
  assert.equal(config.port,8080);
  assert.equal(config.options.dbPath,'/data/tree/trees.sqlite');
  assert(config.options.railway);
  assert.throws(()=>railwaySettings(env,''));
  for(const override of [{PORT:0},{RAILWAY_PUBLIC_DOMAIN:'tree.invalid'},{RAILWAY_PUBLIC_DOMAIN:'other.up.railway.app.invalid'},
    {RAILWAY_PROJECT_ID:''},{RAILWAY_VOLUME_MOUNT_PATH:'/wrong'},{RAILWAY_TCP_PROXY_DOMAIN:'blocked'},
    {XMAS_TREE_FIRST_OWNER_SHA256:fixture},{XMAS_TREE_EXPORT:'bad'}]) {
    assert.throws(()=>railwaySettings({...env,...override},mounted));
  }
});
test('staging copies only the runtime assets, with no source art, local state, credentials or previews',async t=>{
  const path=await stage(await scratch(t));
  const all=await readdir(path,{recursive:true});
  const files=[];
  for (const name of all) {
    if ((await stat(join(path,name))).isFile()) files.push(name);
  }
  assert.equal(files.length,sources.length);
  assert.equal(files.length,29);
  for (const name of files) {
    assert.match(name,/^(Dockerfile|package(-lock)?\.json|server\/(index|tree-core|railway)\.mjs|public\/[A-Za-z0-9/._-]+)$/);
    assert.doesNotMatch(name,/\.sqlite|\.env|\.key|\.pem|\.png|\.mp4|node_modules|docs|setup|test/);
    const data=await readFile(join(path,name));
    assert(data.equals(await readFile(name==='Dockerfile'?'deploy/railway/Dockerfile':name)));
  }
  assert.match(await readFile(join(path,'Dockerfile'),'utf8'),/server\/railway\.mjs/);
});
test('missing or unrelated volumes fail closed without taking over a local tree',async t=>{
  const dir=await scratch(t);
  const path=join(dir,'tree.sqlite');
  assert.throws(()=>createServer({railway:true,origin,dbPath:path}),/owner digest/);
  assert.throws(()=>createServer({railway:true,origin,dbPath:':memory:',firstOwnerDigest:initial}),/persistent/);
  assert.throws(()=>createServer({railway:true,dbPath:path,firstOwnerDigest:initial}),/HTTPS/);
  assert.deepEqual(await readdir(dir),[]);
  const local=new DatabaseSync(path);local.exec("CREATE TABLE unrelated (v TEXT); INSERT INTO unrelated VALUES ('kept')"); local.close();
  const before=await readFile(path);
  assert.throws(()=>createServer({railway:true,origin,dbPath:path,firstOwnerDigest:initial}),/dedicated/);
  assert.deepEqual(await readFile(path),before);
});
test('the hosted origin protects existing trees and only accepts explicit creation over same-origin HTTPS',async t=>{
  const dir=await scratch(t);
  const api=await launch(join(dir,'tree.sqlite'),initial);
  try {
    const check=await api.send(null,{path:'/healthz',headers:{host:'healthcheck.railway.app',origin:null,'x-real-ip':null,'x-forwarded-host':null,'x-forwarded-proto':null}});
    assert.deepEqual(check.data,{ok:true});
    assert.equal((await api.send(null,{path:'/healthz?extra=1',headers:{host:'healthcheck.railway.app'}})).status,403);
    const index=await api.send(null,{path:'/'});
    assert.equal(index.status,200);
    assert.match(index.data,/data-hosted/);
    assert.equal(index.headers['strict-transport-security'],'max-age=31536000');
    assert(!index.data.includes(fixture) && !index.data.includes(initial));
    assert.equal((await api.send({},{path:'/api/trees'})).status,400);
    assert.equal((await api.send({ownerDigest:digest(fixture)},{path:'/api/trees',headers:{origin:'https://other.invalid'}})).status,403);
    assert.equal((await api.send({ownerDigest:'x'.repeat(600)},{path:'/api/trees'})).status,413);
    for(const override of [{origin:null},{origin:'https://other.invalid'},{host:'other.invalid'},
      {'x-forwarded-host':null},{'x-forwarded-host':'other.invalid'},{'x-real-ip':null},{'x-forwarded-proto':'http'}]) {
      assert.equal((await api.send(read,{headers:override})).status,403);
    }
    const owner=await api.send(read);
    assert.equal(owner.status,200);
    assert.match(owner.headers['set-cookie'][0],/HttpOnly.*SameSite=Strict.*Secure/);
    const visit=owner.data.visit;
    const guest=await api.send({visit,action:'read'});
    assert.equal(guest.data.owner,false);
    assert(!JSON.stringify(guest.data).includes(fixture));
    assert.equal((await api.send({visit,action:'rotateManage'})).status,403);
    for(const path of ['/tree.sqlite','/data/tree/trees.sqlite','/server/railway.mjs','/api/export','/docs/previews/walkthrough.mp4']){
      assert.equal((await api.send(null,{path})).status,404);
    }
  } finally { await api.stop(); }
});
test('a hosted tree survives restart and a private online snapshot restores its notes, photos, edits and revoked links',async t=>{
  const dir=await scratch(t);
  const db=join(dir,'trees.sqlite');
  const id='20261225T000000Z';
  const api=await launch(db,initial);
  let visit,active,owner,cookie,stored;
  const record={action:'save',slot:2,style:'bell',message:'A private fixture',signature:'',audience:'owner'};
  try {
    visit=(await api.send(read)).data.visit;
    cookie=(await api.send({visit,action:'read'})).cookie;
    const image=await sharp({create:{width:11,height:19,channels:3,background:'#234737'}}).withMetadata().png().toBuffer();
    const result=await api.send({visit,...record,photo:'data:image/png;base64,'+image.toString('base64')},{headers:{cookie}});
    assert.equal(result.status,200);
    assert.deepEqual((await api.send({visit,action:'read'})).data.decorations,[{slot:2,style:'bell'}]);
    assert.equal((await api.send({visit,action:'photo',slot:2})).status,404);
    stored=(await api.send({manage:fixture,action:'photo',slot:2})).data;
    const metadata=await sharp(stored).metadata();
    assert.equal(metadata.exif,undefined);
    assert.equal(metadata.format,'webp');
    active=(await api.send({manage:fixture,action:'rotateVisit'})).data.visit;
    const {candidate}=(await api.send({manage:fixture,action:'prepareManage'})).data;
    owner=(await api.send({manage:fixture,action:'rotateManage',candidate})).data.rotated.manage;
    assert.notEqual(active,visit); assert.notEqual(owner,fixture);
    assert.equal(await exportSnapshot(db,id),'verified');
    assert.equal(await exportSnapshot(db,id),'already present');
    await assert.rejects(exportSnapshot(db,'20261225T000001Z'),/previous/);
    await assert.rejects(exportSnapshot(db,'invalid'),/label/);
    assert.equal((await stat(join(dir,'export-'+id+'.sqlite'))).mode&0o077,0);
    assert.equal((await api.send(null,{path:'/export-'+id+'.sqlite'})).status,404);
  } finally { await api.stop(); }
  const restore=join(dir,'restored');
  await mkdir(restore,{mode:0o700});
  const copy=join(restore,'trees.sqlite');
  await copyFile(join(dir,'export-'+id+'.sqlite'),copy);
  for (const [path,seed] of [[db,initial],[copy,undefined]]) {
    const restarted=await launch(path,seed);
    try {
      assert.equal((await restarted.send(read)).status,404,'An earlier startup digest cannot revive an owner link');
      assert.equal((await restarted.send({visit,action:'read'})).status,404);
      const current=(await restarted.send({manage:owner,action:'read'})).data;
      assert.equal(current.visit,active);
      assert.equal(current.decorations[0].message,record.message);
      assert.deepEqual((await restarted.send({manage:owner,action:'photo',slot:2})).data,stored);
      assert.equal((await restarted.send({visit:active,action:'photo',slot:2})).status,404);
      const edited=await restarted.send({...record,visit:active,message:'Edited after recovery',photo:'keep'},{headers:{cookie}});
      assert.equal(edited.data.mine,2); assert.equal(edited.data.decorations[0].photo,true);
    } finally { await restarted.stop(); }
  }
});

test('rolling private SQLite copies include new WAL changes, skip idle writes and expire after six UTC dates',async t=>{
  const dir=await scratch(t);
  const db=join(dir,'trees.sqlite');
  const api=await launch(db,initial);
  const day=86400000;
  let now=Date.UTC(2026,11,25,19);
  const monitor=snapshotMonitor(db,()=>now);
  const folder=join(dir,'daily'), first=join(folder,'tree-2026-12-25.sqlite');
  try {
    const pair=await Promise.all([monitor.check(),monitor.check()]);
    assert.deepEqual(pair[0],pair[1]);assert.equal(pair[0].count,1);
    assert.equal(await monitor.check(),undefined);
    assert.equal((await stat(folder)).mode&0o077,0);
    assert.equal((await stat(first)).mode&0o077,0);
    const {visit}=(await api.send(read)).data;
    const cookie=(await api.send({visit,action:'read'})).cookie;
    const image=await sharp({create:{width:15,height:18,channels:3,background:'#713728'}}).png().toBuffer();
    const saved=await api.send({visit,action:'save',slot:3,style:'bell',signature:'',audience:'owner',
      message:'Private backup check',photo:'data:image/png;base64,'+image.toString('base64')},{headers:{cookie}});
    assert.equal(saved.status,200);
    assert.equal((await monitor.check()).count,1);
    assert.equal(await monitor.check(),undefined);
    assert.equal((await api.send(null,{path:'/daily/tree-2026-12-25.sqlite'})).status,404);
    const restored=join(dir,'restored.sqlite');
    await copyFile(first,restored);
    const copy=await launch(restored);
    try {
      const snap=await copy.send(read);
      assert.equal(snap.data.decorations[0].message,'Private backup check');
      assert.equal((await copy.send({visit,action:'photo',slot:3})).status,404);
      assert.equal((await copy.send({visit,action:'photo',slot:3},{headers:{cookie}})).status,200);
    } finally {await copy.stop()}
    const unrelated=join(folder,'keep.txt');
    await writeFile(unrelated,'untouched');
    for(let i=0;i<7;i++){
      now+=day;
      assert.equal((await monitor.check()).count,Math.min(i+2,6));
    }
    assert.equal((await readdir(folder)).filter(f=>f.endsWith('.sqlite')).length,6);
    await assert.rejects(stat(first),{code:'ENOENT'});
    const latest=join(folder,'tree-2027-01-01.sqlite');
    await truncate(latest,128*1024*1024);
    now+=day;
    // Jan 2 excludes Dec 27 by age and the simulated Jan 1 copy by size.
    const trimmed=await monitor.check();
    assert.equal(trimmed.count,5);
    assert(trimmed.bytes<=128*1024*1024);
    await assert.rejects(stat(latest),{code:'ENOENT'});
    assert.deepEqual((await readdir(folder)).filter(f=>f.endsWith('.sqlite')).sort(),[
      'tree-2026-12-28.sqlite','tree-2026-12-29.sqlite','tree-2026-12-30.sqlite',
      'tree-2026-12-31.sqlite','tree-2027-01-02.sqlite']);

    now+=day*14;
    assert.equal((await monitor.check()).count,1);
    assert.equal(await readFile(unrelated,'utf8'),'untouched');
    assert.equal(await exportSnapshot(db,'20270116T120000Z'),'verified');
  }finally{monitor.close();await api.stop()}
});

test('private recovery never follows a foreign directory or file, and leaves the database usable',async t=>{
  const dir=await scratch(t),path=join(dir,'tree.sqlite');
  const active=await launch(path,initial);
  try{
    const now=Date.UTC(2026,11,25);
    const elsewhere=join(dir,'private'),folder=join(dir,'daily');
    await mkdir(elsewhere,{mode:0o700});await symlink(elsewhere,folder,'dir');
    await assert.rejects(dailySnapshot(path,now),/Unsafe recovery directory/);
    assert.deepEqual(await readdir(elsewhere),[]);
    await rm(folder);await mkdir(folder,{mode:0o700});
    const before=await readFile(path);
    await symlink(path,join(folder,'tree-2026-12-25.sqlite'));
    await assert.rejects(dailySnapshot(path,now),/Unsafe recovery file/);
    assert.deepEqual(await readFile(path),before);
    assert.equal((await active.send(read)).status,200);
  }finally{await active.stop()}
});

const createTree=(api,manage,address='192.0.2.9')=>api.send({ownerDigest:digest(manage)},
  {path:'/api/trees',headers:{'x-real-ip':address}});
const selfOwner='D'.repeat(43);
const liveNote={action:'save',slot:3,style:'horse',signature:'',audience:'owner',message:'Private fixture'};
const dispose={action:'discardEmpty',confirm:true};

test('migration preserves original links, private photo and edit cookie across creation, restart and restores',async t=>{
  const dir=await scratch(t), db=join(dir,'trees.sqlite');
  // Represent the deployed v0 schema exactly, including its application ID.
  const legacy=createServer({dbPath:db});
  await new Promise((ok,no)=>legacy.once('error',no).listen(0,'127.0.0.1',ok));
  const url='http://127.0.0.1:'+legacy.address().port;
  const oldPost=(path,body,cookie='')=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(body)});
  const creation=await oldPost('/api/trees',{});
  const {visit,manage}=await creation.json();
  const cookie=creation.headers.get('set-cookie').split(';')[0];
  const pixels=await sharp({create:{width:5,height:9,channels:3,background:'#af625b'}}).png().toBuffer();
  const saved=await oldPost('/api/tree',{...liveNote,visit,photo:'data:image/png;base64,'+pixels.toString('base64')},cookie);
  assert.equal(saved.status,200);await saved.json();
  await new Promise(ok=>legacy.close(ok));
  const old=new DatabaseSync(db);
  old.exec('PRAGMA application_id='+TREE_APPLICATION_ID);
  assert.equal(hostedVersion(old),0);
  old.close();
  const now=Date.UTC(2026,11,25);
  assert.equal(await backupBeforeUpgrade(db,now),true);
  const before=join(dir,'daily','tree-2026-12-25-before-upgrade.sqlite');
  assert.equal((await stat(before)).mode&0o077,0);
  const legacyCopy=new DatabaseSync(before,{readOnly:true});
  assert.equal(hostedVersion(legacyCopy),0);
  assert.equal(legacyCopy.prepare('SELECT count(photo) AS n FROM contributions').get().n,1);
  legacyCopy.close();
  const api=await launch(db);
  let newVisit,originalImage;
  try{
    const original=(await api.send({action:'read',manage})).data;
    assert.equal(original.visit,visit);assert.equal(original.decorations[0].message,liveNote.message);
    assert.equal(original.canDiscard,undefined);
    originalImage=(await api.send({action:'photo',slot:3,manage})).data;
    assert(Buffer.isBuffer(originalImage));
    const created=await createTree(api,selfOwner);
    assert.deepEqual(created.data,{created:true});assert.equal(created.status,201);assert.equal(created.cookie,undefined);
    assert.equal((await createTree(api,selfOwner)).status,200);
    assert.equal((await createTree(api,visit)).status,409);
    assert.equal((await createTree(api,manage)).status,409);
    const self=await api.send({action:'read',manage:selfOwner},{headers:{cookie}});
    assert(self.data.owner&&self.data.canDiscard);
    assert.equal(self.data.mine,null);assert.equal(self.data.decorations.length,0);
    newVisit=self.data.visit;assert.notEqual(newVisit,visit);
    assert.equal((await api.send({action:'read',visit:newVisit,manage})).status,403);
    assert.equal((await api.send({action:'photo',slot:3,manage:selfOwner})).status,404);
    assert.equal((await api.send({action:'photo',slot:3,visit,manage:selfOwner})).status,403);
    assert.equal((await api.send({...dispose,manage})).status,403);
    const joiner=await api.send({action:'read',visit:newVisit},{headers:{cookie}});
    assert.equal(joiner.data.owner,false);
    const newNote=await api.send({...liveNote,visit:newVisit,message:'Other tree'},{headers:{cookie:joiner.cookie}});
    assert.equal(newNote.data.mine,3);
    assert.equal((await api.send({action:'read',visit:newVisit},{headers:{cookie}})).data.decorations[0].message,undefined);
    for(const action of ['remove','restore','hide','rotateVisit','prepareManage','rotateManage','photos','discardEmpty']){
      assert.equal((await api.send({action,slot:3,entry:original.decorations[0].entry,visit,manage:selfOwner})).status,403);
    }
    assert.equal((await api.send({action:'remove',slot:3,entry:original.decorations[0].entry,manage:selfOwner})).status,409);
    assert.equal((await api.send({...dispose,manage:selfOwner})).status,409);
    assert.equal(await backupBeforeUpgrade(db,now),false);
    assert.equal((await dailySnapshot(db,now)).count,2);
    assert.equal(await exportSnapshot(db,'20261225T032455Z'),'verified');
  }finally{await api.stop();}
  for(const [idx,file] of [db,before,join(dir,'daily','tree-2026-12-25.sqlite'),join(dir,'export-20261225T032455Z.sqlite')].entries()){
    const dest=join(dir,'restored-'+idx+'.sqlite');await copyFile(file,dest);
    const copy=await launch(dest);
    try{
      assert.equal((await copy.send({action:'read',manage})).data.visit,visit);
      assert.deepEqual((await copy.send({action:'photo',slot:3,manage})).data,originalImage);
      assert.equal((await copy.send({action:'photo',slot:3,visit})).status,404);
      const edit=await copy.send({...liveNote,message:'Edited original',visit},{headers:{cookie}});
      assert.equal(edit.data.decorations[0].message,'Edited original');
      if(idx===1) assert.equal((await copy.send({action:'read',visit:newVisit})).status,404);
      else {
        const own=await copy.send({action:'read',manage:selfOwner});
        assert.equal(own.data.decorations[0].message,'Other tree');
        assert.equal(own.data.visit,newVisit);
        assert.equal((await copy.send({action:'read',visit:newVisit})).data.decorations[0].message,undefined);
      }
    }finally{await copy.stop();}
  }
});

test('only the new owner can undo empty creation, and new or rotated links never grant access to other trees',async t=>{
  const dir=await scratch(t), db=join(dir,'tree.sqlite');
  const api=await launch(db,initial);
  try {
    const original=(await api.send(read)).data.visit;
    assert.equal((await api.send({...dispose,manage:fixture})).status,403);
    assert.equal((await createTree(api,selfOwner)).status,201);
    const visit=(await api.send({action:'read',manage:selfOwner})).data.visit;
    assert.equal((await api.send({...dispose,visit})).status,403);
    assert.equal((await api.send({action:'discardEmpty',manage:selfOwner})).status,403);
    const rotated=await api.send({action:'rotateManage',manage:selfOwner});
    const replacement=rotated.data.rotated.manage;
    assert.equal((await createTree(api,selfOwner)).status,409);
    assert.equal((await api.send({...dispose,manage:selfOwner})).status,404);
    assert.equal((await api.send({...dispose,manage:replacement})).status,200);
    assert.equal((await api.send({action:'read',visit})).status,404);
    assert.equal((await api.send({action:'read',manage:replacement})).status,404);
    assert.equal((await createTree(api,selfOwner)).status,409);
    assert.equal((await api.send(read)).data.visit,original);
    await dailySnapshot(db);
  }finally{await api.stop();}
});

test('creation limits survive a restart, serialize races for the last place and keep the original usable',async t=>{
  const dir=await scratch(t), db=join(dir,'tree.sqlite');
  let now=Date.UTC(2026,11,25);
  const clock=()=>now;
  const key=n=>createHash('sha256').update('controlled fixture '+n).digest('base64url');
  let api=await launch(db,initial,{clock});
  try {
    for(let i=0;i<4;i++) assert.equal((await createTree(api,key(i))).status,201);
    const paused=await createTree(api,key(5));assert.equal(paused.status,429);assert.equal(paused.headers['retry-after'],'600');
    for(let i=4;i<10;i++)assert.equal((await createTree(api,key(i),'192.0.2.'+(i+10))).status,201);
    await api.stop();api=await launch(db,undefined,{clock});
    const global=await createTree(api,key(10));
    assert.equal(global.status,429);assert.equal(global.headers['retry-after'],'3600');
    assert.equal((await createTree(api,key(1))).status,200);
    for(let i=10;i<HOSTED_TREE_LIMIT-2;i++) {
      if(i%10===0) now+=3600001;
      assert.equal((await createTree(api,key(i),'192.0.2.'+(i+10))).status,201);
    }
    const race=await Promise.all([createTree(api,key(100)),createTree(api,key(101))]);
    assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
    assert.equal(race.find(r=>r.status===409).data.error.code,'trees_full');
    const active=await api.send(read);assert.equal(active.status,200);
    assert.equal((await api.send({...liveNote,visit:active.data.visit},{headers:{cookie:active.cookie}})).status,200);
    const c=new DatabaseSync(db,{readOnly:true});
    assert.equal(c.prepare('SELECT count(*) AS n FROM trees').get().n,HOSTED_TREE_LIMIT);
    assert.equal(hostedVersion(c),1);c.close();
  } finally {await api.stop();}
});

test('compact private images on a new tree stay in budget and only the sender or its owner can read them',async t=>{
  const dir=await scratch(t),api=await launch(join(dir,'tree.sqlite'),initial);
  try{
    await createTree(api,selfOwner);
    const own=await api.send({action:'read',manage:selfOwner});
    const visit=own.data.visit;
    const guest=await api.send({action:'read',visit});
    const noise=Buffer.alloc(900*900*3);let n=13;
    for(let i=0;i<noise.length;i++){n=(n*1664525+1013904223)>>>0;noise[i]=n>>>24;}
    const dense=await sharp(noise,{raw:{width:900,height:900,channels:3}}).withMetadata().png().toBuffer();
    const save=await api.send({...liveNote,visit,photo:'data:image/png;base64,'+dense.toString('base64')},{headers:{cookie:guest.cookie}});
    assert.equal(save.status,200);
    assert.equal((await api.send({...dispose,manage:selfOwner})).status,409);
    const image=await api.send({action:'photo',slot:3,manage:selfOwner});
    assert.equal(image.status,200);assert(image.data.length<=96*1024);
    assert.equal((await sharp(image.data).metadata()).exif,undefined);
    assert.equal((await api.send({action:'photo',slot:3,visit})).status,404);
    assert.equal((await api.send({action:'photo',slot:3,manage:fixture})).status,404);
    assert.deepEqual((await api.send({action:'photo',slot:3,visit},{headers:{cookie:guest.cookie}})).data,image.data);
  }finally{await api.stop();}
});
