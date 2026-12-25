import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {expandBranches,treeSchema} from '../../../server/tree-core.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const base='http://127.0.0.1:8978';
test('upgrade the original 12 positions without copying user data',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec(treeSchema.replace(/face INTEGER NOT NULL DEFAULT 0 CHECK\(face IN \(0,1\)\),/,'').replace('one_active_branch_per_face','one_active_contribution_per_slot').replace('slot, face)','slot)'));
 db.exec("INSERT INTO trees VALUES('t','guest','visitHash','ownerHash',1,1)");
 db.exec("INSERT INTO contributions(id,tree_id,slot,sender_hash,updated_at,photo,message) VALUES(17,'t',0,'A',1,x'00FF','unchanged')");
 expandBranches(db);expandBranches(db);db.exec(treeSchema);
 const old=db.prepare('SELECT * FROM contributions').get();
 assert.equal(old.id,17);assert.equal(old.message,'unchanged');assert.equal(old.face,0);assert.deepEqual([...old.photo],[0,255]);
 db.exec("INSERT INTO contributions(tree_id,slot,face,sender_hash,updated_at) VALUES('t',0,1,'B',1)");
 assert.throws(()=>db.exec("INSERT INTO contributions(tree_id,slot,face,sender_hash,updated_at) VALUES('t',0,1,'C',1)"));
 db.close();
});
async function call(data,cookie='',status=200){
 const r=await fetch(base+(data.ownerDigest?'/api/trees':'/api/tree'),{redirect:'error',method:'POST',body:JSON.stringify(data),headers:{origin:base,'content-type':'application/json',cookie}});
 if(r.status!==status)throw Error('HTTP '+r.status+' expected '+status+' for '+(data.action||'create')+' '+(await r.text()).slice(0,128));
 if(data.action==='photo'&&status===200)return Buffer.from(await r.arrayBuffer());
 return {...await r.json(),cookie:r.headers.getSetCookie()[0]?.split(';')[0]};
}
test('24 unique branches, single guest rule, photo access, edits, hiding and removal',async()=>{
 const manage=randomBytes(32).toString('base64url');
 await call({ownerDigest:createHash('sha256').update(manage).digest('hex')},'',201);
 const {visit}=await call({action:'read',manage});
 const guest=async()=> (await call({visit,action:'read'})).cookie;
 const cookies=[];
 const photo='data:image/webp;base64,'+(await readFile('../../public/assets/ornaments/bell.webp')).toString('base64');
 const save=slot=>({visit,slot,action:'save',message:'Note '+slot,audience:slot===12?'owner':'everyone',signature:'',style:'bell'});
 for(let slot=0;slot<24;slot++){
  cookies[slot]=await guest();
  const result=await call({...save(slot),...(slot===12?{photo}:{})},cookies[slot]);
  assert.equal(result.mine,slot);
 }
 await call(save(24),cookies[0],400);await call(save(12),cookies[0],409);
 await call(save(23),await guest(),409);
 const list=(await call({action:'read',manage})).decorations;
 assert.deepEqual(list.map(n=>n.slot),Array.from({length:24},(_,i)=>i));
 assert.equal((await call({action:'read',visit})).decorations[12].message,undefined);
 await call({visit,slot:12,action:'photo'},cookies[0],404);
 assert.ok((await call({manage,slot:12,action:'photo'})).length);
 await call({...save(12),message:'Back only',photo:'keep'},cookies[12]);
 await call({manage,slot:12,action:'hide',entry:list[12].entry});
 const result=await call({manage,action:'read'});
 assert.equal(result.decorations[12].message,'Back only');assert.equal(result.decorations[12].hidden,true);assert.equal(result.decorations[0].message,'Note 0');
 await call({manage,slot:12,action:'remove',entry:list[12].entry});
 assert.equal((await call({manage,action:'read'})).decorations.length,23);
 assert.equal((await call(save(12),await guest())).mine,12);
});
