// Real browser interaction tests. Every run owns a temporary, isolated data
// directory. All photo fixtures are synthetic solids, never personal images.
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { chromium, webkit } from 'playwright';
import sharp from 'sharp';
import { iconControl, editorControls } from './icon-controls.mjs';
import { downloadTree, difference } from './tree-picture.mjs';
import { createServer } from '../server/index.mjs';

const engine = process.argv.includes('--webkit') ? webkit : chromium;
const directory = await mkdtemp(join(tmpdir(), 'xmas-visit-'));
const server = createServer({dbPath:join(directory,'synthetic.sqlite'),rateLimits:{
  request:{count:1000},mutation:{count:200}
}});
await new Promise((done,fail)=>server.once('error',fail).listen(0,'127.0.0.1',done));
const base = 'http://127.0.0.1:'+server.address().port+'/';
const offline = pathToFileURL(resolve('Christmas-Tree.html')).href;
const probe=new DatabaseSync(join(directory,'synthetic.sqlite'),{readOnly:true});
const errors=[];
const synthetic = await sharp({create:{width:180,height:130,channels:3,background:'#a84437'}}).png().toBuffer();
const sample={name:'paint-swatch.png',mimeType:'image/png',buffer:synthetic};
const options={headless:true};
if (engine===webkit) {
  const cache=resolve('node_modules/.cache/test-browsers');
  const dir=(await readdir(cache).catch(()=>[])).find(name=>name.startsWith('webkit-'));
  if(dir) options.executablePath=join(cache,dir,'pw_run.sh');
}
let browser;
let phase='starting';
function step(title) { phase=title; console.log('Checking',title); }
const wait = (p,selector) => p.locator(selector).first().waitFor({state:'visible'});
const off = (p,selector) => p.locator(selector).first().waitFor({state:'hidden'});
const text = (p,selector,match)=>p.waitForFunction(([s,expected])=>{
  const el=document.querySelector(s);
  return (el?.getAttribute('aria-label') || el?.textContent || '').includes(expected);
},[selector,match]);
const tap = (p,selector) => p.locator(selector).tap();
const touchSpot = (p,slot)=>tap(p,'.spot[data-slot="'+slot+'"]');
async function session({width=390,height=844,mobile=true,noGL=false,scale=1,motion='reduce'}={}) {
  const context=await browser.newContext({
    viewport:{width,height},deviceScaleFactor:scale,isMobile:mobile,hasTouch:mobile,
    reducedMotion:motion,acceptDownloads:true
  });
  await context.addInitScript(({noGL})=>{
    // Test copying without ever touching the system clipboard.
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async value=>{window.__testCopy=value;}
    }});
    if (noGL) {
      const get=HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext=function(name,...rest){
        return /webgl/.test(name)? null : get.call(this,name,...rest);
      };
    }
  },{noGL});
  const p=await context.newPage();
  p.setDefaultTimeout(8500);
  p.on('pageerror',e=>{ errors.push(e.message.slice(0,120)); console.error('Browser exception',e.message.slice(0,100)); });
  p.on('request',req=>{
    const link=new URL(req.url());
    if(['http:','https:'].includes(link.protocol)){
      if(link.origin!==new URL(base).origin) errors.push('External request');
      if(link.search || link.hash) errors.push('Capability or query in a request URL');
    }
  });
  return p;
}
async function enter(p,url,label='Hang a decoration'){
  if(url) await p.goto(url,{waitUntil:'load'});
  else await p.reload({waitUntil:'load'});
  await wait(p,'#open');
  await tap(p,'#open');
  await wait(p,'#decorate');
  if(label) await text(p,'#decorate',label);
}
async function compose(p,slot,id,message) {
  await tap(p,'#decorate');
  await wait(p,'.spot:not(.occupied)');
  await touchSpot(p,slot);
  await wait(p,'#editor');
  await tap(p,'[data-style="'+id+'"]');
  await p.fill('#message',message);
}
async function submit(p) {
  await tap(p,'#save');
  await off(p,'#editor');
  await text(p,'#decorate','Read your');
}
async function attach(p,file=sample){
  await p.locator('#photoFile').setInputFiles(file);
  await wait(p,'#thumbnail');
  await p.waitForFunction(()=>!document.querySelector('#save').disabled);
}
async function close(p,selector) {
  await tap(p,selector+' .close');
  await off(p,selector);
}
async function post(data, cookie='') {
  return fetch(base+'api/tree',{method:'POST',headers:{'content-type':'application/json',cookie},body:JSON.stringify(data)});
}
async function oneOff(visit,slot,style='bauble'){
  const read=await post({visit,action:'read'});
  assert.equal(read.status,200);
  const cookie=read.headers.get('set-cookie').split(';',1)[0];
  await read.json();
  const save=await post({visit,action:'save',slot,style,message:'Test wish '+(slot+1),signature:'',audience:'everyone',photo:null},cookie);
  assert.equal(save.status,200);
  await save.json();
}
async function fresh(){
  const result=await fetch(base+'api/trees',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  assert.equal(result.status,201);
  return result.json();
}
try {
  browser=await engine.launch(options);
  console.log(engine.name(),browser.version());
  step('single-file first visit, happy path, randomization, photos and anonymous signature');
  const p=await session({width:320,height:568,scale:2});
  await enter(p,offline);
  await tap(p,'#decorate');
  await iconControl(p,'#decorate','Cancel','cross');
  await tap(p,'#decorate');
  await text(p,'#decorate','Hang a decoration');
  assert.equal(await p.locator('.spot').count(),0);
  await tap(p,'#decorate');
  assert.equal(await p.locator('.spot').count(),12);
  const targets=await p.evaluate(()=>[...document.querySelectorAll('.spot')].map(el=>{
    const box=el.getBoundingClientRect(), x=box.x+box.width/2, y=box.y+box.height/2;
    return [box.width>=44,box.height>=44,document.elementFromPoint(x,y)?.closest('.spot')===el];
  }));
  assert(targets.flat().every(Boolean),'Every branch has an unobstructed center and a 44px tap target');
  await touchSpot(p,0);
  await editorControls(p);
  assert.equal(await p.locator('#styles button').count(),8);
  const chosen=()=>p.locator('#styles [aria-pressed="true"]').getAttribute('data-style');
  let previous=await chosen();
  for(let i=0;i<5;i++){
    await tap(p,'#random'); const next=await chosen();
    assert.notEqual(next,previous);previous=next;
  }
  await tap(p,'[data-style="horse"]');
  await p.fill('#message','   ');
  await tap(p,'#save');
  await text(p,'#editorError','Write a note');
  await p.fill('#message','Synthetic winter wish ❄');
  await p.locator('#photoFile').setInputFiles({name:'bad.jpg',mimeType:'image/jpeg',buffer:Buffer.from('not a photo')});
  await text(p,'#photoError','Choose');
  await p.locator('#photoFile').setInputFiles({name:'large.png',mimeType:'image/png',buffer:Buffer.alloc(5*1024*1024+1)});
  await text(p,'#photoError','5 MB');
  await attach(p);
  await submit(p);
  await enter(p,null,'Read your note');
  await iconControl(p,'#decorate','Read your note','note');
  await touchSpot(p,0);
  await wait(p,'#reader');
  await text(p,'#signed','Anonymous');
  await text(p,'#words','Synthetic winter wish');
  await wait(p,'#photo');
  await tap(p,'#edit');
  await wait(p,'#editor');
  assert.equal(await chosen(),'horse');
  await tap(p,'#removePhoto');
  await tap(p,'[data-style="bell"]');
  await p.fill('#signature','Fixture');
  await p.fill('#message','A new note');
  await submit(p);
  await tap(p,'#decorate');
  await text(p,'#signed','Fixture');
  await text(p,'#words','A new note');
  assert(!await p.isVisible('#photo'));
  await close(p,'#reader');
  await tap(p,'#more');
  await text(p,'#optionsIntro','saves your ornament in this browser');
  await iconControl(p,'#done','Back to the tree','back');
  await tap(p,'#showcase');
  await text(p,'#decorate','Back to my tree');
  await iconControl(p,'#decorate','Back to my tree','back');
  const sampleArt=await downloadTree(p,'#exportTree',false,'sample-art');
  await tap(p,'#more');
  await iconControl(p,'#showcase','Back to my tree','back');
  assert(!await p.isVisible('#done'));
  await close(p,'#options');
  assert.equal(await p.locator('.spot.occupied').count(),8);
  await touchSpot(p,2);
  await text(p,'#readerTitle','sample');
  assert(!await p.isVisible('#edit'));
  await close(p,'#reader');
  await tap(p,'#decorate');
  await text(p,'#decorate','Read your note');
  assert.equal(await p.locator('.spot.occupied').count(),1);
  await touchSpot(p,0);
  await text(p,'#words','A new note');
  await close(p,'#reader');
  await tap(p,'#replay');
  await wait(p,'#open');
  await tap(p,'#open');
  await text(p,'#decorate','Read your note');
  assert.equal(await p.locator('.spot.occupied').count(),1);
  await p.context().close();

  step('preserving a previous prototype note and the painted no-WebGL fallback');
  const legacy=await session({noGL:true});
  await legacy.goto(offline);
  await legacy.evaluate(()=>localStorage.setItem('xmas-tree.prototype.note.v1',JSON.stringify({
    slot:9,style:'letter',message:'Preserved note',signature:'',audience:'owner'
  })));
  await enter(legacy,null,'Read your note');
  await wait(legacy,'.spot.occupied .pendant img');
  assert(!await legacy.isVisible('#room canvas'));
  const painted=await downloadTree(legacy);
  assert(difference(painted,sampleArt)>.1,'The painted file includes its own decorations');
  await touchSpot(legacy,9);
  await text(legacy,'#words','Preserved note');
  await tap(legacy,'#edit');
  assert.equal(await legacy.locator('#audience').inputValue(),'owner');
  await tap(legacy,'[data-style="cottage"]');
  await submit(legacy);
  await legacy.context().close();

  step('rotation, short keyboard viewport, local storage capacity error and draft recovery');
  const rotated=await session({width:568,height:320});
  await enter(rotated,offline);
  await tap(rotated,'#decorate');
  for(const [width,height] of [[568,320],[844,390],[390,844]]) {
    await rotated.setViewportSize({width,height});
    await rotated.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,[width,height]);
    const layout=await rotated.evaluate(()=>({
      fits: document.documentElement.scrollWidth<=innerWidth && document.documentElement.scrollHeight<=innerHeight,
      covered: [...document.querySelectorAll('#actions button,.spot')].filter(el=>{
        const r=el.getBoundingClientRect();
        return r.width<44 || r.height<44 || r.left<0 || r.right>innerWidth || r.top<0 || r.bottom>innerHeight ||
          document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')!==el;
      }).map(el=>el.id||el.dataset.slot)
    }));
    assert.deepEqual(layout,{fits:true,covered:[]},'The whole tree remains reachable at '+width+'x'+height);
  }
  await touchSpot(rotated,11);
  await tap(rotated,'[data-style="cottage"]');
  await rotated.fill('#message','Keep this through rotation');
  await rotated.setViewportSize({width:844,height:390});
  await rotated.fill('#signature','Winter');
  await rotated.setViewportSize({width:390,height:356});
  await rotated.evaluate(()=>{
    const setItem=Storage.prototype.setItem;
    Storage.prototype.setItem=function(...args) {
      Storage.prototype.setItem=setItem;
      throw new DOMException('Synthetic storage error','QuotaExceededError');
    };
  });
  await tap(rotated,'#save');
  await text(rotated,'#editorError','Free some storage');
  assert.equal(await rotated.locator('#message').inputValue(),'Keep this through rotation');
  assert.equal(await rotated.locator('[aria-pressed=true]').getAttribute('data-style'),'cottage');
  await submit(rotated);
  await rotated.setViewportSize({width:390,height:844});
  await touchSpot(rotated,11);
  await text(rotated,'#signed','Winter');
  await text(rotated,'#words','Keep this through rotation');
  await rotated.context().close();

  step('keyboard-only entry, branch choice, form, edit and Escape');
  const k=await session({mobile:false,width:1366,height:768,motion:'no-preference'});
  await k.goto(offline);
  // WebKit on macOS uses Option-Tab for all controls when Full Keyboard
  // Access is off. Exercise that behavior without changing system settings.
  const nextKey=engine===webkit?'Alt+Tab':'Tab';
  await k.keyboard.press(nextKey);
  assert.equal(await k.evaluate(()=>document.activeElement.id),'open');
  await k.keyboard.press('Enter'); await wait(k,'#decorate');
  await k.keyboard.press('Enter'); await wait(k,'.spot');
  await iconControl(k,'#decorate','Cancel','cross');
  assert.equal(await k.evaluate(()=>document.activeElement.dataset.slot),'0');
  await k.keyboard.press(nextKey); await k.keyboard.press('Space');
  await wait(k,'#editor');
  await editorControls(k);
  await k.keyboard.press(nextKey); await k.keyboard.press('Space');
  assert.equal(await k.locator('[aria-pressed="true"]').getAttribute('data-style'),'horse');
  for(let i=0;i<7;i++) await k.keyboard.press(nextKey);
  assert.equal(await k.evaluate(()=>document.activeElement.id),'random');
  await k.keyboard.press('Space');
  assert.notEqual(await k.locator('[aria-pressed="true"]').getAttribute('data-style'),'horse');
  await k.keyboard.press(nextKey);
  assert.equal(await k.evaluate(()=>document.activeElement.id),'message');
  await k.keyboard.type('A note by keyboard');
  for(let i=0;i<3;i++) await k.keyboard.press(nextKey);
  assert.equal(await k.evaluate(()=>document.activeElement.id),'save');
  await k.keyboard.press('Enter'); await off(k,'#editor');
  await iconControl(k,'#decorate','Read your note','note');
  await k.keyboard.press('Enter'); await wait(k,'#reader');
  await k.keyboard.press(nextKey); await k.keyboard.press('Enter');
  await wait(k,'#editor');
  await k.keyboard.press('Escape'); await off(k,'#editor');
  await k.locator('#more').press('Enter');
  await iconControl(k,'#done','Back to the tree','back');
  await k.locator('#showcase').press('Enter');
  await iconControl(k,'#decorate','Back to my tree','back');
  await k.keyboard.press('Space');
  await iconControl(k,'#decorate','Read your note','note');
  await k.context().close();

  step('owner creation, distinct capabilities, copy controls and zero automatic creation');
  const owner=await session({width:430,height:932});
  await enter(owner,base,'Create a tree');
  assert.equal(probe.prepare('SELECT count(*) n FROM trees').get().n,0);
  await tap(owner,'#decorate'); await wait(owner,'#create');
  await tap(owner,'#create'); await wait(owner,'#ownerOptions');
  await text(owner,'#optionsTitle','ready');
  const visitURL=await owner.locator('#visitLink').inputValue();
  const manageURL=owner.url();
  const visit=new URL(visitURL).hash.slice('#visit='.length);
  assert(/^#manage=[a-zA-Z0-9_-]{43}$/.test(new URL(manageURL).hash));
  assert(/^#visit=[a-zA-Z0-9_-]{43}$/.test(new URL(visitURL).hash));
  assert.notEqual(manageURL,visitURL);
  assert(!visitURL.includes('manage'));
  await tap(owner,'#copyVisit'); await text(owner,'#optionsStatus','Visit link copied');
  assert(await owner.evaluate(url=>window.__testCopy===url,visitURL));
  await tap(owner,'#copyManage'); await text(owner,'#optionsStatus','Private link copied');
  assert(await owner.evaluate(url=>window.__testCopy===url,manageURL));
  await owner.evaluate(()=>{ navigator.clipboard.writeText=async()=>{throw new Error('Copy disabled');}; });
  await tap(owner,'#copyVisit'); await text(owner,'#optionsStatus','highlighted');
  assert.equal(await owner.locator('#visitLink').evaluate(el=>el.selectionEnd-el.selectionStart),visitURL.length);
  assert(!await owner.locator('#manageLink').evaluate(el=>el.value.includes('manage=')));
  await tap(owner,'#done');
  await off(owner,'#options');
  await owner.waitForFunction(()=>document.getElementById('manageLink').value==='');

  step('two guests choosing the same branch, private note and photo, preserved second draft');
  const a=await session({width:375,height:667}), b=await session();
  await enter(a,visitURL);
  await enter(b,visitURL);
  await compose(a,4,'stocking','Only the owner can read this fixture');
  await a.selectOption('#audience','owner');
  await attach(a);
  await compose(b,4,'drop','Keep my unfinished note');
  await b.fill('#signature','Fixture B');
  await attach(b);
  await submit(a);
  await tap(b,'#save'); await wait(b,'#retryBranch');
  await iconControl(b,'#retryBranch','Choose a different branch','hang');
  await b.route('**/api/tree',route=>route.abort('failed'));
  await tap(b,'#retryBranch');
  await text(b,'#editorError','Check the connection');
  assert.equal(await b.locator('#message').inputValue(),'Keep my unfinished note');
  assert(await b.isVisible('#thumbnail'));
  await b.unroute('**/api/tree');
  await tap(b,'#retryBranch'); await off(b,'#editor');
  await touchSpot(b,7); await wait(b,'#editor');
  assert.equal(await b.locator('#message').inputValue(),'Keep my unfinished note');
  assert.equal(await b.locator('#signature').inputValue(),'Fixture B');
  assert.equal(await b.locator('[aria-pressed="true"]').getAttribute('data-style'),'drop');
  assert(await b.isVisible('#thumbnail'));
  let failOnce=true;
  await b.route('**/api/tree',async route=>{
    if(failOnce && route.request().postDataJSON().action==='save'){
      failOnce=false;
      return route.fulfill({status:400,json:{error:{code:'invalid_image',message:'Test upload failure'}}});
    }
    return route.continue();
  });
  await tap(b,'#save'); await text(b,'#editorError','Test upload failure');
  assert.equal(await b.locator('#message').inputValue(),'Keep my unfinished note');
  assert(await b.isVisible('#thumbnail'));
  await b.unroute('**/api/tree');
  let loseResponse=true;
  await b.route('**/api/tree',async route=>{
    if (loseResponse && route.request().postDataJSON().action==='save'){
      loseResponse=false;
      const committed=await route.fetch();
      assert.equal(committed.status(),200);
      return route.abort('failed');
    }
    return route.continue();
  });
  await tap(b,'#save'); await text(b,'#editorError','try again');
  assert.equal(await b.locator('#message').inputValue(),'Keep my unfinished note');
  await b.unroute('**/api/tree');
  await submit(b);
  assert.equal(probe.prepare('SELECT count(*) n FROM contributions').get().n,2);
  await touchSpot(b,4); await text(b,'#readerTitle','private');
  assert(!await b.isVisible('#photoView'));
  assert(!await b.isVisible('#edit'));
  assert(!await b.isVisible('#moderate'));
  assert(!(await b.locator('body').textContent()).includes('Only the owner can read this fixture'));
  await close(b,'#reader');
  await enter(a,null,'Read your note');
  await touchSpot(a,4); await wait(a,'#photo'); await text(a,'#signed','Anonymous');
  await tap(a,'#edit'); await wait(a,'#editor'); await wait(a,'#thumbnail');
  await a.fill('#message','Updated private note');
  await tap(a,'[data-style="snowflake"]'); await submit(a);

  step('owner access, hidden reservation, restoration, switching photos off and removal');
  await enter(owner,null); await wait(owner,'.spot[data-slot="4"]');
  await touchSpot(owner,4); await text(owner,'#words','Updated private note'); await wait(owner,'#photo');
  assert(!await owner.isVisible('#edit'));
  await tap(owner,'#hide'); await off(owner,'#reader');
  assert.equal(await owner.locator('.spot[data-slot="4"]').count(),0);
  await enter(b,null,'Read your note');
  assert.equal(await b.locator('.spot[data-slot="4"]').count(),0);
  await tap(owner,'#more'); await wait(owner,'#hiddenItems button');
  await tap(owner,'#allowPhotos'); await text(owner,'#optionsStatus','off');
  await tap(owner,'#hiddenItems button'); await wait(owner,'#reader');
  await text(owner,'#hide','Restore'); await tap(owner,'#hide'); await off(owner,'#reader');
  await enter(b,null,'Read your note'); await touchSpot(b,4); await text(b,'#readerTitle','private');
  await close(b,'#reader');
  await enter(a,null,'Read your note'); await tap(a,'#decorate'); await wait(a,'#photo');
  await tap(a,'#edit'); await wait(a,'#thumbnail');
  assert(!await a.isVisible('#addPhoto')); assert(!await a.isVisible('#removePhoto'));
  await a.fill('#message','Still private with a photo'); await submit(a);
  await touchSpot(owner,4); await text(owner,'#words','Still private'); await wait(owner,'#photo');
  await tap(owner,'#remove'); await wait(owner,'#confirm');
  await iconControl(owner,'#cancelConfirm','Cancel','cross');
  await tap(owner,'#cancelConfirm');
  assert(await owner.isVisible('#reader'));
  await tap(owner,'#remove'); await tap(owner,'#proceed'); await off(owner,'#reader');
  await enter(a,null,'Tree information');
  await tap(a,'#decorate'); await text(a,'#optionsIntro','removed'); await close(a,'#options');
  assert.equal(await owner.locator('.spot[data-slot="4"]').count(),0);

  step('full tree, every occupied target and continuing to edit the sender’s existing note');
  for(let i=0;i<24;i++) if(i!==7) await oneOff(visit,i,i%2?'bauble':'bell');
  const guest=await session({width:320,height:568});
  await enter(guest,visitURL,'Tree is full');
  for(let slot=0;slot<24;slot++){
    if(slot===12)await tap(guest,'#turn');
    await touchSpot(guest,slot); await wait(guest,'#reader');
    await text(guest,'#words',slot===7?'Keep my unfinished note':'Test wish '+(slot+1));
    await close(guest,'#reader');
  }
  await tap(guest,'#turn');
  await enter(b,null,'Read your note');
  await tap(b,'#decorate'); await tap(b,'#edit');
  await b.fill('#message','A change on a full tree'); await submit(b);
  await touchSpot(guest,7); await text(guest,'#words','A change on a full tree'); await close(guest,'#reader');

  step('same-browser owner isolation, two trees, invalidated visit and manage links');
  const sameBrowser=await owner.context().newPage();
  sameBrowser.setDefaultTimeout(8500);
  await enter(sameBrowser,visitURL,'Tree is full');
  await tap(sameBrowser,'#more'); await wait(sameBrowser,'#invitation');
  assert(!await sameBrowser.isVisible('#ownerOptions'));
  assert.equal(await sameBrowser.locator('#manageLink').inputValue(),'');
  await sameBrowser.close();
  const other=await fresh(); assert.notEqual(other.visit,visit);
  await enter(a,base+'#visit='+other.visit,'Hang a decoration');
  await compose(a,7,'cottage','Independent second tree'); await submit(a);
  await tap(owner,'#more'); await wait(owner,'#rotateVisit');
  await tap(owner,'#rotateVisit'); await tap(owner,'#proceed'); await off(owner,'#confirm');
  const renewedVisit=await owner.locator('#visitLink').inputValue();
  assert.notEqual(renewedVisit,visitURL);
  await enter(guest,null,'Try again');
  assert.equal(await guest.locator('.spot').count(),0);
  await enter(guest,renewedVisit,'Tree is full');
  let dropRotationResponse=true;
  await owner.route('**/api/tree', async route=>{
    if(dropRotationResponse && route.request().postDataJSON().action==='rotateManage') {
      dropRotationResponse=false;
      const committed = await route.fetch();
      assert.equal(committed.status(),200);
      return route.abort('failed');
    }
    return route.continue();
  });
  await tap(owner,'#rotateManage'); await tap(owner,'#proceed'); await off(owner,'#confirm');
  await owner.unroute('**/api/tree');
  assert(!dropRotationResponse,'Simulated loss of the owner rotation response');
  assert.notEqual(owner.url(),manageURL);
  const secondOwner=await session();
  await enter(secondOwner,manageURL,'Try again');
  assert.equal(await secondOwner.locator('.spot').count(),0);
  await enter(secondOwner,owner.url(),'Tree is full');
  await tap(secondOwner,'#more'); await wait(secondOwner,'#ownerOptions');
  assert((await secondOwner.locator('#visitLink').inputValue())===renewedVisit);
  step('an open owner removal confirmation is dismissed when another guest takes the branch');
  const race=await fresh();
  await oneOff(race.visit,2,'horse');
  const manager=await session();
  await enter(manager,base+'#manage='+race.manage);
  await wait(manager,'.spot.occupied');
  await touchSpot(manager,2);
  await tap(manager,'#remove');
  await wait(manager,'#confirm');
  const current=await (await post({manage:race.manage,action:'read'})).json();
  const removed=await post({manage:race.manage,action:'remove',slot:2,entry:current.decorations[0].entry});
  assert.equal(removed.status,200); await removed.json();
  await oneOff(race.visit,2,'bell');
  await manager.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await off(manager,'#confirm'); await off(manager,'#reader');
  await text(manager,'#status','ornament changed');
  await touchSpot(manager,2);
  await wait(manager,'#reader');
  assert.equal(await manager.locator('#keepsake img').getAttribute('src'),'assets/ornaments/bell.webp');
  assert.equal((await (await post({manage:race.manage,action:'read'})).json()).decorations.length,1);
  await manager.context().close();

  assert.deepEqual(errors,[]);
  console.log('PASS',engine.name(),'— offline, touch, keyboard, storage, guest, privacy, owner, two trees, all slots, upload and retry paths.');
} catch(error) {
  console.error('Failure during',phase);
  throw error;
} finally {
  probe.close();
  if(browser) await browser.close();
  await new Promise(done=>server.close(done));
  await rm(directory,{recursive:true,force:true});
}
