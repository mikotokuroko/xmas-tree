// Capture a real browser visit. The fixed-step clock keeps the exported
// camera and pendulum timing independent of the host's screenshot speed.
import { webkit } from 'playwright';
import { createServer } from '../server/index.mjs';
import { readdir, mkdtemp, mkdir, rm, copyFile, writeFile } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const folder=await mkdtemp(join(tmpdir(),'tree-film-'));
const out=resolve(process.env.PREVIEW_DIR || 'docs/previews');
const server=createServer({dbPath:':memory:'});
await new Promise((yes,no)=>server.once('error',no).listen(0,'127.0.0.1',yes));
const base='http://127.0.0.1:'+server.address().port+'/';
const post=(data,cookie='',path='api/tree')=>fetch(base+path,{
  method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(data)
});
let browser;
try {
  const {visit}=await (await post({},'','api/trees')).json();
  const set=['bauble','horse','bell','drop','stocking','snowflake','cottage','letter'];
  for(let slot=0;slot<24;slot++){
    const style=set[slot%set.length];
    const read=await post({visit,action:'read'});
    const cookie=read.headers.get('set-cookie').split(';')[0];
    await read.json();
    const save=await post({visit,action:'save',slot,style,signature:'',audience:'everyone',message:'Happy Christmas!'},cookie);
    assert.equal(save.status,200); await save.json();
  }
  const webkitPath=resolve('node_modules/.cache/test-browsers');
  const bundle=(await readdir(webkitPath).catch(()=>[])).find(f=>f.startsWith('webkit-'));
  browser=await webkit.launch(bundle?{executablePath:join(webkitPath,bundle,'pw_run.sh')}:{});
  const p=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,hasTouch:true,isMobile:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(9000);
  await p.clock.install({time:new Date('2026-12-25T00:00:00Z')});
  await p.clock.pauseAt(new Date('2026-12-25T00:00:01Z'));
  await p.goto(base+'#visit='+visit);
  await p.waitForFunction(()=>document.body.classList.contains('webgl-pendants') &&
    document.querySelectorAll('.spot.occupied').length===12,null,{polling:50});
  await p.evaluate(()=>Promise.all([...document.images].map(img=>img.decode().catch(()=>{}))));
  const frames=[];
  let index=0,time=0;
  const advance=async n=>{
    const next=index+n;
    const end=Math.round(next*1000/30);
    await p.clock.runFor(end-time);
    time=end; index=next;
  };
  const snap=async(n=1)=>{
    const file='frame-'+index+'.png';
    await p.screenshot({path:join(folder,file),caret:'hide',timeout:15000});
    for(let i=0;i<n;i++) frames.push(file);
    await advance(n);
  };
  const sequence=async n=>{for(let i=0;i<n;i++) await snap();};
  const tap=selector=>p.locator(selector).tap({timeout:6000});
  const animateDialog=async id=>{
    await p.locator(id).waitFor();
    await p.evaluate(id=>{for(const a of document.querySelector(id).getAnimations()) {a.pause();a.currentTime=0;}},id);
    for(let i=1;i<=8;i++) {
      await p.evaluate(([id,t])=>{for(const a of document.querySelector(id).getAnimations()) a.currentTime=t;},[id,i*1000/30]);
      await snap();
    }
    await p.evaluate(id=>{for(const a of document.querySelector(id).getAnimations()) a.finish();},id);
  };
  await tap('#open');
  await advance(50);
  await snap(32);
  await tap('#turn');
  await sequence(27);
  await snap(30);
  await tap('#turn');
  await sequence(27);
  await snap(22);
  await tap('#exportTree');
  await p.locator('#cardPreview:not([hidden])').waitFor();
  await animateDialog('#exportCard');
  await snap(59);
  assert.equal(await p.evaluate(()=>document.querySelector('#cardPreview').naturalWidth),2136);
  await p.screenshot({path:join(out,'tree-card.png')});
  const [image]=await Promise.all([p.waitForEvent('download'),tap('#savePng')]);
  await image.saveAs(join(out,'all-24-ornaments.png'));
  assert.deepEqual(errors,[]);
  await browser.close();
  browser=null;
  await writeFile(join(folder,'frames.txt'),frames.join('\n')+'\n');
  console.log('Encoding',frames.length,'frames');
  execFileSync('swift',['-module-cache-path',join(folder,'modules'),'tests/encode-preview.swift',folder],{
    stdio:'inherit',timeout:120000
  });
  await mkdir(out,{recursive:true});
  await copyFile(join(folder,'walkthrough.mp4'),join(out,'turning-tree.mp4'));
} finally {
  if(browser) await browser.close();
  await new Promise(done=>server.close(done));
  await rm(folder,{force:true,recursive:true});
}
