// Synthetic capacity check, scoped to a separate loopback process. CPU and peak
// RSS are observations from this machine, not a prediction of a provider bill.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash,randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, stat, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createServer } from '../server/index.mjs';
import { dailySnapshot, exportSnapshot } from '../server/railway.mjs';

const host='capacity.invalid', origin='https://'+host;
const owner='C'.repeat(43);
const maxFileBytes=5*1024*1024;
if (process.argv[2]==='--child' && process.send) {
  sharp.concurrency(1);sharp.cache({memory:12,files:0,items:24});
  const service=createServer({railway:true,origin,dbPath:process.argv[3],
    firstOwnerDigest:createHash('sha256').update(owner).digest('hex')});
  service.listen(0,'127.0.0.1',()=>process.send({port:service.address().port}));
  process.on('message',async command=>{
    if (command==='snapshots') {
      let copies;
      for(let date=18;date<=25;date++) copies=await dailySnapshot(process.argv[3],Date.UTC(2026,11,date));
      await exportSnapshot(process.argv[3],'20261225T120000Z');
      process.send(copies);
      return;
    }
    if (command==='stop') {
      service.close(()=>{
        const {maxRSS,userCPUTime,systemCPUTime}=process.resourceUsage();
        process.send({peakBytes:maxRSS*1024,cpuSeconds:(userCPUTime+systemCPUTime)/1e6});
        process.disconnect();
      });
      service.closeIdleConnections();
    }
  });
  process.on('disconnect',()=>{if(service.listening) service.close();});
} else {
  const dir=await mkdtemp(join(tmpdir(),'tree-capacity-'));
  const dbPath=join(dir,'trees.sqlite');
  const child=fork(fileURLToPath(import.meta.url),['--child',dbPath],{
    env:{MALLOC_ARENA_MAX:'2'},execArgv:['--max-old-space-size=192'],stdio:['ignore','ignore','inherit','ipc']
  });
  try {
    const [{port}]=await once(child,'message',{signal:AbortSignal.timeout(10000)});
    const submit=(body,cookie='')=>new Promise((resolve,reject)=>{
      const payload=JSON.stringify(body);
      const req=request({host:'127.0.0.1',port,method:'POST',path:'/api/tree',headers:{
        host,cookie,origin,'x-forwarded-host':host,'x-forwarded-proto':'https','x-real-ip':'192.0.2.9',
        'content-type':'application/json','content-length':Buffer.byteLength(payload)
      }},res=>{
        const mix=[];res.on('data',data=>mix.push(data));
        res.on('end',()=>{
          if(res.statusCode!==200) return reject(new Error('Capacity response '+res.statusCode));
          resolve({data:JSON.parse(Buffer.concat(mix)),cookie:res.headers['set-cookie']?.[0].split(';')[0]});
        });
      });
      req.on('error',reject);req.end(payload);
    });
    const {visit}=(await submit({manage:owner,action:'read'})).data;
    const wide=await sharp({create:{width:4096,height:4096,channels:3,background:'#2c5553'}}).png().toBuffer();
    const dense=await sharp(randomBytes(1280*1344*3),{raw:{width:1280,height:1344,channels:3}}).png({compressionLevel:0}).toBuffer();
    assert(dense.length>maxFileBytes*.97 && dense.length<=maxFileBytes);
    let maxDisk=0;
    for (let slot=0;slot<12;slot++) {
      const {cookie}=await submit({visit,action:'read'});
      const bytes=slot===0?wide:dense;
      const result=await submit({visit,action:'save',slot,style:'horse',message:'Capacity fixture',signature:'',
        audience:'owner',photo:'data:image/png;base64,'+bytes.toString('base64')},cookie);
      assert.equal(result.data.mine,slot);
      const sizes=await Promise.all((await readdir(dir)).map(async name=>(await stat(join(dir,name))).size));
      maxDisk=Math.max(maxDisk,sizes.reduce((x,y)=>x+y,0));
    }
    const visitor=await submit({visit,action:'read'});
    assert.equal(visitor.data.decorations.length,12);
    assert(visitor.data.decorations.every(item=>Object.keys(item).length===2));
    const made=once(child,'message',{signal:AbortSignal.timeout(30000)});
    child.send('snapshots');
    const [copies]=await made;
    assert(copies.count>0&&copies.count<=6&&copies.bytes<=128*1024*1024);
    const snapshot=join(dir,'daily','tree-2026-12-25.sqlite');
    const latest=new DatabaseSync(snapshot,{readOnly:true});
    assert.equal(latest.prepare('SELECT count(photo) AS count FROM contributions').get().count,12);
    latest.close();
    const diskWithRecovery=(await Promise.all((await readdir(dir)).map(async file=>(await stat(join(dir,file))).size))).reduce((n,v)=>n+v,0)+copies.bytes;
    assert(diskWithRecovery+96*1024*1024+32*1024*1024<500_000_000);
    console.log('Recovery within volume budget',{...copies,diskWithRecovery});
    const report=once(child,'message',{signal:AbortSignal.timeout(20000)});
    const exit=once(child,'exit');
    child.send('stop');
    const [stats]=await report;
    await exit;
    const probe=new DatabaseSync(dbPath,{readOnly:true});
    const stored=probe.prepare('SELECT count(photo) AS n, sum(length(photo)) AS bytes FROM contributions').get();
    probe.close();
    assert.equal(stored.n,12);
    assert(stats.peakBytes<500_000_000);
    assert(maxDisk<250_000_000);
    console.log('PASS. 12 private attachments with 1 maximum-resolution and 11 near-limit input files.');
    console.log({platform:process.platform,architecture:process.arch,inputBytes:dense.length,
      peakAppBytes:stats.peakBytes,appCPUSeconds:stats.cpuSeconds,peakVolumeBytes:maxDisk,storedPhotoBytes:stored.bytes});
  } finally {
    if (child.exitCode===null && child.signalCode===null) child.kill('SIGTERM');
    await rm(dir,{recursive:true,force:true});
  }
}
