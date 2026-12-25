import {chromium,webkit} from 'playwright';
import {request} from 'node:http';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const temp=await mkdtemp(resolve('.cf-test/https-'));
const key=join(temp,'key.pem'),cert=join(temp,'cert.pem');
execFileSync('/usr/bin/openssl',['req','-x509','-nodes','-newkey','rsa:2048','-subj','/CN=127.0.0.1','-days','1','-keyout',key,'-out',cert],{stdio:'ignore'});
const edge=createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
  const headers={...req.headers,host:'127.0.0.1:8978',origin:'http://127.0.0.1:8978','cf-connecting-ip':'192.0.2.'+process.pid%240};
  const f=request({host:'127.0.0.1',port:8978,path:req.url,method:req.method,headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res)});
  f.on('error',()=>{res.writeHead(502);res.end()});
  req.pipe(f);
});
await new Promise(done=>edge.listen(0,'127.0.0.1',done));
const base='https://127.0.0.1:'+edge.address().port;
let browser;
try{
 const engine=process.argv.includes('--webkit')?webkit:chromium;
 const launch={headless:true};
 if(engine===webkit){
  const folder=resolve('../../node_modules/.cache/test-browsers');
  const name=(await readdir(folder).catch(()=>[])).find(name=>name.startsWith('webkit-'));
  if(name)launch.executablePath=join(folder,name,'pw_run.sh');
 }
 browser=await engine.launch(launch);
 async function page(url,mobile=true){
  const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:mobile?{width:390,height:844}:{width:1280,height:800},hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce'});
  const p=await ctx.newPage();
  p.setDefaultTimeout(6500);
  p.on('pageerror',e=>console.log('page error',e.message.slice(0,85)));
  await p.goto(url);
  await p.click('#open');
  await p.waitForSelector('#actions');
  return p;
 }
 const p=await page(base);
 await p.click('#decorate');
 await p.fill('#nickname','Leah');
 await p.click('#create');
 await p.waitForSelector('#manageLink');
 const owner=await p.inputValue('#manageLink'),visit=await p.inputValue('#visitLink');
 assert.match(owner,/#manage=[a-zA-Z0-9]{6}$/);
 assert.equal(owner.replace('#manage=','#visit='),visit);
 assert.equal(p.url(),owner);
 await p.click('#revealManage');
 await p.waitForFunction(()=>document.querySelector('#manageLink').value.split('=')[1]?.length===43);
 const recovery=await p.inputValue('#manageLink');
 await p.click('#done');
 await p.waitForSelector('#treeTitle');
 assert.equal(await p.textContent('#treePossessive'),'Leah’s');
 await p.screenshot({path:'.cf-test/named-'+engine.name()+'.png'});
 const guest=await page(visit,false);
 await guest.waitForSelector('#treeTitle');
 await guest.click('#more');
 assert.ok(!await guest.isVisible('#ownerOptions'));
 await guest.click('#done');
 await guest.goto(owner);
 await guest.waitForSelector('#open');
 await guest.click('#open');
 await guest.waitForFunction(()=>document.querySelector('#status').textContent.includes('private link'));
 await guest.goto(recovery);
 await guest.waitForURL(owner);
 await guest.click('#open');
 await guest.click('#more');
 await guest.fill('#nickname','');
 await guest.click('#saveName');
 await guest.waitForSelector('#treeTitle',{state:'hidden'});
 console.log(engine.name(),'matching links, owner cookie, private recovery, guest lockout, mobile nickname and clearing passed.');
}finally{
 await browser?.close();
 edge.close();edge.closeAllConnections();
 await rm(temp,{recursive:true,force:true});
}
