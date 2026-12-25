import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { createServer } from '../server/index.mjs';

const headers = {'content-type':'application/json'};
const record = {slot:3,style:'snowflake',message:'An isolated test note',signature:'',audience:'owner',photo:null};
const asFile=(bytes,type='png')=>'data:image/'+type+';base64,'+bytes.toString('base64');

async function post(base,body,cookie='',path='/api/tree') {
  const response=await fetch(base+path,{method:'POST',headers:{...headers,cookie},body:JSON.stringify(body)});
  const data=response.headers.get('content-type').startsWith('image/') ? Buffer.from(await response.arrayBuffer()) : await response.json();
  return {status:response.status,data,cookie:response.headers.get('set-cookie')?.split(';',1)[0] || cookie};
}
async function fresh(base) {
  const result=await post(base,{},'','/api/trees');
  assert.equal(result.status,201);
  return result.data;
}
async function start(t,options={}) {
  const server=createServer({dbPath:':memory:',...options});
  await new Promise((yes,no)=>server.once('error',no).listen(0,'127.0.0.1',yes));
  t.after(()=>new Promise(done=>server.close(done)));
  return 'http://127.0.0.1:'+server.address().port;
}
async function startProcess(directory) {
  const child=spawn(process.execPath,[resolve('server/index.mjs')],{
    cwd:directory,env:{PORT:'0',XMAS_TREE_DATA_DIR:join(directory,'private')},stdio:['ignore','pipe','pipe']
  });
  const base=await new Promise((yes,no)=>{
    const timer=setTimeout(()=>{ child.kill('SIGTERM'); no(new Error('The test process failed to start.')); },10000);
    child.once('error',error=>{clearTimeout(timer);no(error);});
    child.once('exit',()=>{clearTimeout(timer);no(new Error('The test server ended while starting.'));});
    child.stdout.on('data',line=>{
      const address=line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if(address){clearTimeout(timer);yes(address);}
    });
  });
  return {base, async stop(){
    if (child.exitCode!==null || child.signalCode!==null) return;
    const stopped=once(child,'exit');
    child.kill('SIGTERM');
    await stopped;
  }};
}

test('a real process restart keeps notes, photos, capabilities and the original guest edit right', async t=>{
  const directory=await mkdtemp(join(tmpdir(),'xmas-process-'));
  let server=await startProcess(directory);
  t.after(async()=>{ await server.stop(); await rm(directory,{recursive:true,force:true}); });
  const {visit,manage}=await fresh(server.base);
  const guest=await post(server.base,{visit,action:'read'});
  const pixels=await sharp({create:{width:5,height:7,channels:3,background:'#467168'}}).png().toBuffer();
  const first=await post(server.base,{visit,action:'save',...record,photo:asFile(pixels)},guest.cookie);
  assert.equal(first.status,200);
  await server.stop();
  server=await startProcess(directory);
  const mode=(await stat(join(directory,'private','trees.sqlite'))).mode;
  assert.equal(mode & 0o077,0);
  const publicView=await post(server.base,{visit,action:'read'});
  assert.deepEqual(publicView.data.decorations,[{slot:3,style:'snowflake'}]);
  const owner=await post(server.base,{manage,action:'read'});
  assert.equal(owner.data.decorations[0].message,record.message);
  const photo=await post(server.base,{manage,action:'photo',slot:3});
  assert.equal((await sharp(photo.data).metadata()).width,5);
  const updated=await post(server.base,{visit,action:'save',...record,message:'Edited after restart',photo:'keep'},guest.cookie);
  assert.equal(updated.data.mine,3);
  assert.equal(updated.data.decorations[0].photo,true);
  assert.equal(updated.data.decorations[0].message,'Edited after restart');
});

test('oversize dimensions, mismatched MIME, animation and invalid replacements preserve the existing private photo',async t=>{
  const base=await start(t);
  const {visit,manage}=await fresh(base);
  const {cookie}=await post(base,{visit,action:'read'});
  const fixture=sharp({create:{width:64,height:36,channels:3,background:'#be6557'}});
  const image=await fixture.clone().withMetadata().jpeg().toBuffer();
  const original=await post(base,{visit,action:'save',...record,photo:asFile(image,'jpeg')},cookie);
  assert.equal(original.status,200);
  const normalized=await post(base,{manage,action:'photo',slot:record.slot});
  const details=await sharp(normalized.data).metadata();
  assert.equal(details.format,'webp');
  assert.equal(details.exif,undefined);
  assert.equal(details.icc,undefined);
  const pixels=Buffer.from([255,0,0,0,0,255,0,0,255,255,0,0]);
  const animation=await sharp(pixels,{raw:{width:2,height:2,channels:3,pageHeight:1}}).webp({delay:[100,100],loop:1}).toBuffer();
  assert.equal((await sharp(animation).metadata()).pages,2);
  const large=await sharp({create:{width:4097,height:4096,channels:3,background:'#3b535a'}}).png().toBuffer();
  for(const [photo,status] of [[asFile(image,'png'),415],[asFile(animation,'webp'),415],[asFile(large),400],[asFile(image.subarray(0,9),'jpeg'),400]]){
    const result=await post(base,{visit,action:'save',...record,message:'Must not replace existing note',photo},cookie);
    assert.equal(result.status,status);
  }
  const current=await post(base,{manage,action:'read'});
  assert.equal(current.data.decorations[0].message,record.message);
  assert.deepEqual((await post(base,{manage,action:'photo',slot:3})).data,normalized.data);
  assert.equal((await post(base,{visit,action:'photo',slot:3})).status,404);
});

test('stale owner actions cannot remove a different guest who later takes the same branch',async t=>{
  const base=await start(t);
  const {visit,manage}=await fresh(base);
  const a=await post(base,{visit,action:'read'});
  const b=await post(base,{visit,action:'read'});
  await post(base,{visit,action:'save',...record},a.cookie);
  const old=(await post(base,{manage,action:'read'})).data.decorations[0];
  assert.equal((await post(base,{manage,action:'remove',slot:3,entry:old.entry})).status,200);
  await post(base,{visit,action:'save',...record,message:'Different guest'},b.cookie);
  for (const action of ['hide','restore','remove']) {
    const missing=await post(base,{manage,action,slot:3});
    assert.equal(missing.status,409);
    assert.equal(missing.data.error.code,'decoration_changed');
    const stale=await post(base,{manage,action,slot:3,entry:old.entry});
    assert.equal(stale.status,409);
    assert.equal(stale.data.error.code,'decoration_changed');
  }
  const current=await post(base,{manage,action:'read'});
  assert.equal(current.data.decorations[0].message,'Different guest');
  assert.notEqual(current.data.decorations[0].entry,old.entry);
});

test('a link prepared for replacement is inert until explicitly approved and expires if abandoned',async t=>{
  let now=100;
  const base=await start(t,{clock:()=>now});
  const {visit,manage}=await fresh(base);
  assert.equal((await post(base,{visit,action:'prepareManage'})).status,403);
  const {candidate}=(await post(base,{manage,action:'prepareManage'})).data;
  assert.equal((await post(base,{manage:candidate,action:'read'})).status,404);
  now+=300001;
  assert.equal((await post(base,{manage,action:'rotateManage',candidate})).status,409);
  assert.equal((await post(base,{manage,action:'read'})).status,200);
});

test('the optional HTTPS reverse-proxy configuration requires one exact site and secure guest cookies',async t=>{
  assert.throws(()=>createServer({dbPath:':memory:',origin:'http://tree.invalid'}));
  const base=await start(t,{origin:'https://tree.invalid'});
  const send=extras=>new Promise((yes,no)=>{
    const req=request(base+'/api/trees',{method:'POST',headers:{
      ...headers,host:'tree.invalid',origin:'https://tree.invalid','x-forwarded-proto':'https','x-real-ip':'192.0.2.15',...extras
    }},res=>{res.resume();res.on('end',()=>yes({status:res.statusCode,cookie:res.headers['set-cookie']?.[0]}));});
    req.on('error',no);req.end('{}');
  });
  const valid=await send({});
  assert.equal(valid.status,201);
  assert.match(valid.cookie,/; Secure/);
  assert.match(valid.cookie,/Path=\/api\/tree;/);
  assert.equal((await send({host:'other.invalid'})).status,403);
  assert.equal((await send({origin:'https://other.invalid'})).status,403);
  assert.equal((await send({'x-forwarded-proto':'http'})).status,403);
  assert.equal((await send({'x-real-ip':''})).status,403);
});
