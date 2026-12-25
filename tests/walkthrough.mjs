// Capture a real browser visit. The fixed-step clock keeps the exported
// camera and pendulum timing independent of the host's screenshot speed.
import { chromium } from 'playwright';
import { createServer } from '../server/index.mjs';
import { mkdtemp, mkdir, rm, copyFile, writeFile } from 'node:fs/promises';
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
  for(const [slot,style] of [[0,'bauble'],[3,'snowflake'],[4,'stocking'],[6,'cottage'],[7,'bell'],[10,'drop'],[11,'letter']]){
    const read=await post({visit,action:'read'});
    const cookie=read.headers.get('set-cookie').split(';')[0];
    await read.json();
    const save=await post({visit,action:'save',slot,style,signature:'',audience:'everyone',message:'Happy Christmas!'},cookie);
    assert.equal(save.status,200); await save.json();
  }
  browser=await chromium.launch();
  const p=await browser.newPage({viewport:{width:390,height:844},deviceScaleFactor:2,hasTouch:true,isMobile:true});
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.setDefaultTimeout(9000);
  await p.clock.install({time:new Date('2026-12-25T00:00:00Z')});
  await p.clock.pauseAt(new Date('2026-12-25T00:00:01Z'));
  await p.goto(base+'#visit='+visit);
  await p.waitForFunction(()=>document.body.classList.contains('webgl-pendants') &&
    document.querySelectorAll('.spot.occupied').length===7,null,{polling:50});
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
  await snap(22);
  console.log('Recording the curtain reveal');
  await tap('#open');
  await sequence(45);
  await snap(27);
  await tap('#decorate'); await p.locator('.spot:not(.occupied)').first().waitFor();
  await snap(23);
  await tap('[data-slot="5"]'); await animateDialog('#editor');
  await snap(19);
  await tap('[data-style="horse"]');
  await snap(15);
  console.log('Recording a guest choosing and hanging the rocking horse');
  const wish='May every little wish find its way home.';
  const type=async(selector,value)=>{
    await p.locator(selector).focus();
    for(let i=1;i<=value.length;i+=2) {
      await p.locator(selector).fill(value.slice(0,i+1));
      await snap(2);
    }
    await p.locator(selector).blur();
  };
  await type('#message',wish); await type('#signature','A friend');
  await snap(17);
  await tap('#save');
  await p.locator('#editor').waitFor({state:'hidden'});
  await sequence(41);
  await snap(26);
  await tap('#decorate');
  await animateDialog('#reader');
  assert.equal(await p.locator('#words').textContent(),wish);
  await snap(53);
  await tap('#reader .close');
  await snap(25);
  await tap('#exportTree');
  await p.waitForSelector('#cardPreview:not([hidden])');
  await animateDialog('#exportCard');
  await snap(23);
  const [download]=await Promise.all([p.waitForEvent('download'),tap('#savePng')]);
  assert.equal(download.suggestedFilename(),'Christmas-Tree.png');
  await p.locator('#savePng use[href="#i-check"]').waitFor({state:'attached'});
  await snap(33);
  await advance(25);
  await snap(18);
  assert.deepEqual(errors,[]);
  await browser.close();
  browser=null;
  await writeFile(join(folder,'frames.txt'),frames.join('\n')+'\n');
  console.log('Encoding',frames.length,'frames');
  execFileSync('swift',['-module-cache-path',join(folder,'modules'),'tests/encode-preview.swift',folder],{
    stdio:'inherit',timeout:120000
  });
  await mkdir(out,{recursive:true});
  await copyFile(join(folder,'walkthrough.mp4'),join(out,'walkthrough.mp4'));
} finally {
  if(browser) await browser.close();
  await new Promise(done=>server.close(done));
  await rm(folder,{force:true,recursive:true});
}
