// Exercise the exact staged source on loopback with a temporary HTTPS edge.
// No changes to trusted roots, external DNS, public services or user profiles.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { request } from 'node:http';
import { createServer as https } from 'node:https';
import { join,resolve } from 'node:path';
import { mkdtemp, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright';
import { stage } from '../deploy/railway/prepare.mjs';
import sharp from 'sharp';
import { iconControl, editorControls } from './icon-controls.mjs';
import { downloadTree,difference } from './tree-picture.mjs';
const engine=process.argv.includes('--webkit')?webkit:chromium;
const runRoot=resolve('test-results');
await mkdir(runRoot,{recursive:true,mode:0o700});
const work=await mkdtemp(join(runRoot,'https-test-'));
const listen=server=>new Promise((yes,no)=>server.once('error',no).listen(0,'127.0.0.1',yes));
const stop=server=>server?.listening?new Promise(yes=>{server.close(yes);server.closeAllConnections();}):undefined;
let edge,app,browser;
const errors=[];
try {
  const release=await stage(work);
  const {createServer}=await import(pathToFileURL(join(release,'server/index.mjs')).href);
  const key=join(work,'loopback.key'),cert=join(work,'loopback.pem');
  execFileSync('/usr/bin/openssl',['req','-x509','-nodes','-newkey','rsa:2048','-subj','/CN=127.0.0.1',
    '-days','1','-keyout',key,'-out',cert],{stdio:'ignore'});
  const requests=[];
  edge=https({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
    const headers={...req.headers,'x-forwarded-host':req.headers.host,'x-forwarded-proto':'https','x-real-ip':'192.0.2.'+Number(req.headers['x-test-household']||7)};
    delete headers['x-test-household'];
    requests.push({path:req.url,method:req.method,origin:headers.origin});
    const forwarded=request({hostname:'127.0.0.1',port:app.address().port,path:req.url,method:req.method,headers},upstream=>{
      res.writeHead(upstream.statusCode,upstream.headers);
      upstream.pipe(res);
    });
    forwarded.on('error',()=>{res.writeHead(502);res.end();});
    req.pipe(forwarded);
  });
  await listen(edge);
  const origin='https://127.0.0.1:'+edge.address().port;
  const initialFixture='B'.repeat(43);
  const dbPath=join(work,'test.sqlite');
  app=createServer({railway:true,origin,dbPath,firstOwnerDigest:createHash('sha256').update(initialFixture).digest('hex')});
  await listen(app);
  const launch={headless:true};
  if(engine===webkit) {
    const cache=resolve('node_modules/.cache/test-browsers');
    const name=(await readdir(cache).catch(()=>[])).find(name=>name.startsWith('webkit-'));
    if(name) launch.executablePath=join(cache,name,'pw_run.sh');
  }
  browser=await engine.launch(launch);
  console.log('Checking isolated HTTPS with',engine.name(),browser.version());
  let nextHousehold=10;
  async function open(url,label,desktop=false) {
    const context=await browser.newContext({ignoreHTTPSErrors:true,isMobile:!desktop,hasTouch:!desktop,
      extraHTTPHeaders:{'x-test-household':String(++nextHousehold)},
      viewport:desktop?{width:1440,height:900}:{width:390,height:844},reducedMotion:'reduce',acceptDownloads:true});
    await context.route('**/*',route=>{
      const {protocol,origin:site}=new URL(route.request().url());
      if (['http:','https:'].includes(protocol) && site!==origin) {
        errors.push('External request blocked');
        return route.abort();
      }
      return route.continue();
    });
    const p=await context.newPage();
    p.setDefaultTimeout(9000);
    p.on('pageerror',err=>errors.push(err.name));
    p.on('response',res=>{if (res.status()>=400) console.log('Response',res.status(),new URL(res.url()).pathname);});
    await p.goto(url);
    if(desktop) await p.locator('#open').press('Enter');
    else await tap(p,'#open');
    // The initial caption can be in the DOM before the first visible scene frame.
    // A keyboard press must wait until the action is actually focusable.
    await visible(p,'#decorate');
    await text(p,'#decorate',label);
    return p;
  }
  const tap=(p,selector)=>p.locator(selector).tap();
  const text=(p,s,t)=>p.waitForFunction(([s,t])=>{
    const el=document.querySelector(s);
    return (el?.getAttribute('aria-label')||el?.textContent||'').includes(t);
  },[s,t]);
  const visible=(p,selector)=>p.locator(selector).waitFor({state:'visible'});
  const gone=(p,selector)=>p.locator(selector).waitFor({state:'hidden'});
  // Inspect the dormant local helper and reject a non-provider hostname.
  // No real owner link, provider account, API key or credential is created.
  const setup=await browser.newPage();
  setup.setDefaultTimeout(6000);
  setup.on('request',request=>{if(request.url().startsWith('http')) errors.push('Unexpected setup traffic');});
  await setup.goto(pathToFileURL(resolve('deploy/railway/owner-setup.html')).href);
  assert(!await setup.isVisible('#result'));
  assert.equal(await setup.locator('#secret').inputValue(),'');
  await setup.fill('#domain','tree.invalid');
  await setup.click('#prepare');
  await text(setup,'#error','exact generated hostname');
  assert.equal(await setup.locator('#digest').inputValue(),'');
  assert.equal(await setup.locator('#secret').inputValue(),'');
  await setup.close();
  const capture=async(p,name,masked=false)=>{
    if(engine!==chromium || !process.env.TREE_CAPTURE) return;
    const sub=join(runRoot,'self-service');
    await mkdir(sub,{recursive:true,mode:0o700});
    await p.screenshot({path:join(sub,name+'.png'),mask:masked?[p.locator('#visitLink'),p.locator('#manageLink')]:[],maskColor:'#f1e7d3'});
  };
  const checkTreeButton=async p=>{
    await visible(p,'#makeOwn');
    await iconControl(p,'#makeOwn','Create My Own Tree','make');
    await iconControl(p,'#exportTree','Save or share your tree','download');
    const button=await p.locator('#makeOwn').evaluate(node=>{
      const b=node.getBoundingClientRect();
      return b.height>=44 && b.width>=44 && b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight &&
        document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)?.closest('button')===node;
    });
    assert(button,'Tree creation button should have a clear target.');
  };
  const landing=await open(origin+'/','Create My Own Tree');
  assert.equal(requests.filter(r=>r.path==='/api/trees').length,0);
  await tap(landing,'#decorate');
  await text(landing,'#optionsTitle','A tree of your own');
  await visible(landing,'#create');
  await iconControl(landing,'#create','Create My Own Tree','check');
  assert(!await landing.isVisible('#exportTree'));
  assert(!await landing.isVisible('#invitation'));
  assert.equal(requests.filter(r=>r.path==='/api/trees').length,0);
  await tap(landing,'#create');await text(landing,'#optionsTitle','Your tree is ready');
  const rootOwner=landing.url(),rootVisit=await landing.inputValue('#visitLink');
  assert(rootOwner.startsWith(origin+'/#manage=') && rootVisit.startsWith(origin+'/#visit='));
  assert(!await landing.isVisible('#makeOwn'));
  assert(!await landing.inputValue('#manageLink').then(v=>v.includes('#manage')));
  await tap(landing,'#done');await tap(landing,'#more');await visible(landing,'#discard');
  await tap(landing,'#discard');await tap(landing,'#cancelConfirm');await gone(landing,'#confirm');
  assert.equal(landing.url(),rootOwner);
  await tap(landing,'#discard');await tap(landing,'#proceed');
  await landing.waitForURL(origin+'/');
  await landing.context().close();
  const owner=await open(origin+'/#manage='+initialFixture,'Hang a decoration');
  await tap(owner,'#more'); await visible(owner,'#ownerOptions');
  assert(!await owner.isVisible('#discard') && !await owner.isVisible('#newFromOptions'));
  const visit=await owner.locator('#visitLink').inputValue();
  assert(visit.startsWith(origin+'/#visit=') && !visit.includes(initialFixture));
  assert.equal(await owner.locator('#localWarning').isVisible(),false,'The hosted profile has no local-only disclaimer');
  await iconControl(owner,'#done','Back to the tree','back');
  await tap(owner,'#done');
  const desktop=await open(visit,'Hang a decoration',true);
  await checkTreeButton(desktop);
  await capture(desktop,'desktop');
  await iconControl(desktop,'#decorate','Hang a decoration','hang');
  const emptyPicture=await downloadTree(desktop,'#exportTree',true,'empty-export');
  await desktop.locator('#makeOwn').press('Enter');await visible(desktop,'#create');
  assert.equal(await desktop.evaluate(()=>document.activeElement.id),'create');
  await desktop.keyboard.press('Escape');await gone(desktop,'#options');
  assert.equal(desktop.url(),visit);
  await desktop.locator('#decorate').press('Enter');
  await iconControl(desktop,'#decorate','Cancel','cross');
  await desktop.locator('#decorate').press('Space');
  await text(desktop,'#decorate','Hang a decoration');
  await desktop.click('#decorate');
  await desktop.locator('[data-slot="8"]').press('Enter');
  await editorControls(desktop);
  const choice=()=>desktop.locator('#styles [aria-pressed="true"]').getAttribute('data-style');
  const before=await choice();
  await desktop.locator('#random').press('Space');
  assert.notEqual(await choice(),before);
  await desktop.fill('#message','Desktop keyboard fixture');
  await desktop.locator('#save').press('Enter');
  await gone(desktop,'#editor');
  await iconControl(desktop,'#decorate','Read your note','note');
  await gone(desktop,'#hint'); await text(desktop,'#status','on the tree');
  await desktop.keyboard.press('Enter');
  await text(desktop,'#words','Desktop keyboard fixture');
  await desktop.keyboard.press('Escape');
  await gone(desktop,'#reader');
  await desktop.locator('#more').press('Enter');
  await iconControl(desktop,'#done','Back to the tree','back');
  assert(!/in this browser only|this Mac|browser-only|on this device/.test(await desktop.locator('#options').innerText()));
  await desktop.locator('#done').press('Space');
  await gone(desktop,'#options');
  await desktop.context().close();
  const sender=await open(visit,'Hang a decoration');
  await tap(sender,'#decorate');
  await iconControl(sender,'#decorate','Cancel','cross');
  await gone(sender,'#hint'); await text(sender,'#status','Choose a branch');
  await tap(sender,'#decorate'); await text(sender,'#decorate','Hang a decoration');
  await tap(sender,'#decorate'); await tap(sender,'[data-slot="4"]');
  await editorControls(sender); await tap(sender,'#random');
  await tap(sender,'[data-style="stocking"]');
  await sender.fill('#message','Private synthetic note');
  await gone(sender,'#audienceHint');
  await sender.selectOption('#audience','owner');
  await visible(sender,'#audienceHint');
  const pixels=await sharp({create:{width:120,height:200,channels:3,background:'#ba5b47'}}).png().toBuffer();
  await sender.locator('#photoFile').setInputFiles({name:'swatch.png',mimeType:'image/png',buffer:pixels});
  await visible(sender,'#thumbnail');
  await tap(sender,'#save'); await gone(sender,'#editor');
  await text(sender,'#decorate','Read your note');
  await iconControl(sender,'#decorate','Read your note','note');
  const cookie=(await sender.context().cookies()).find(item=>item.name.startsWith('xmas_guest_'));
  assert(cookie?.secure && cookie?.httpOnly && cookie.sameSite==='Strict' && cookie.path==='/api/tree');
  assert(!await sender.evaluate(()=>document.cookie.includes('xmas_guest_')));
  const visitor=await open(visit,'Hang a decoration');
  await visible(visitor,'[data-slot="4"]');
  const guestPicture=await downloadTree(visitor,'#exportTree',false,'visible-export');
  assert(difference(guestPicture,emptyPicture)>.06,'Occupied ornaments appear in the image');
  await tap(visitor,'[data-slot="4"]');
  await text(visitor,'#readerTitle','private');
  assert(!await visitor.isVisible('#photoView'));
  assert(!await visitor.isVisible('#moderate'));
  assert(!await visitor.evaluate(()=>document.body.innerText.includes('Private synthetic note')));
  await tap(visitor,'#reader .close');
  const maker=await open(visit,'Hang a decoration');
  for(const [width,height] of [[320,568],[568,320],[430,932],[390,844]]){
    await maker.setViewportSize({width,height});
    await maker.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));
    await checkTreeButton(maker);
    await capture(maker,'visitor-'+width);
  }
  await tap(maker,'#more');await tap(maker,'#newFromOptions');
  await visible(maker,'#create');await capture(maker,'create');
  assert(!await maker.isVisible('#invitation'));
  await tap(maker,'#options .close');await gone(maker,'#options');
  await checkTreeButton(maker);
  await tap(maker,'#makeOwn');
  const requestsBefore=requests.filter(r=>r.path==='/api/trees').length;
  // Drop the first creation response only after SQLite committed. Recovery
  // must use the same in-memory key, with no duplicate or leaked starter URL.
  let intercepted=false;
  await maker.route('**/api/trees',async route=>{
    const body=route.request().postDataJSON();
    assert.deepEqual(Object.keys(body),['ownerDigest']);
    assert(/^[a-f0-9]{64}$/.test(body.ownerDigest));
    const response=await route.fetch();
    assert.equal(response.status(),201);
    intercepted=true;
    await route.abort('failed');
  },{times:1});
  await tap(maker,'#create');await text(maker,'#optionsTitle','Your tree is ready');
  assert(intercepted);
  assert.equal(requests.filter(r=>r.path==='/api/trees').length,requestsBefore+1);
  const privateOwn=maker.url(),share=await maker.inputValue('#visitLink');
  assert(privateOwn.startsWith(origin+'/#manage=') && share.startsWith(origin+'/#visit=') && share!==visit && privateOwn!==owner.url());
  assert.equal(await maker.locator('.occupied').count(),0);
  assert(!await maker.evaluate(()=>document.body.innerText.includes('Private synthetic note')));
  assert(!await maker.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}).includes('manage=')));
  await capture(maker,'new-owner',true);
  assert(await maker.locator('#copyManage').evaluate(el=>Boolean(el.compareDocumentPosition(document.getElementById('copyVisit')) & Node.DOCUMENT_POSITION_FOLLOWING)));
  await tap(maker,'#revealManage');assert.equal(await maker.inputValue('#manageLink'),privateOwn);
  await tap(maker,'#done');
  await maker.goBack();
  await visible(maker,'#open');await tap(maker,'#open');
  await visible(maker,'[data-slot="4"]');assert.equal(maker.url(),visit);
  await tap(maker,'#more');await visible(maker,'#visitLink');assert(!await maker.isVisible('#ownerOptions'));
  assert(await maker.inputValue('#visitLink')===visit,'Back should restore exactly the former invitation.');
  await maker.context().close();
  const friend=await open(share,'Hang a decoration',true);
  await friend.locator('#decorate').press('Enter');await friend.locator('[data-slot="4"]').press('Enter');
  await friend.fill('#message','Second tree, same branch');
  await friend.selectOption('#audience','owner');await friend.locator('#save').press('Enter');await gone(friend,'#editor');
  await friend.context().close();
  const otherOwner=await open(privateOwn,'Hang a decoration');
  await tap(otherOwner,'[data-slot="4"]');await text(otherOwner,'#words','Second tree, same branch');
  assert(!await otherOwner.isVisible('#photoView'));
  await tap(otherOwner,'#reader .close');await tap(otherOwner,'#more');await visible(otherOwner,'#ownerOptions');assert(!await otherOwner.isVisible('#discard'));
  await otherOwner.context().close();
  await tap(owner,'#more'); await visible(owner,'#ownerOptions');
  const ownerPicture=await downloadTree(owner,'#exportOption');
  assert(difference(guestPicture,ownerPicture)<.02,'An owner export contains no additional private content');
  await tap(owner,'#done');
  await tap(owner,'[data-slot="4"]');
  await visible(owner,'#photo');
  await text(owner,'#words','Private synthetic note');
  await tap(owner,'#remove');
  await iconControl(owner,'#cancelConfirm','Cancel','cross');
  await tap(owner,'#cancelConfirm'); await gone(owner,'#confirm');
  await visible(owner,'#photo');
  await tap(owner,'#hide'); await gone(owner,'#reader');
  const hiddenPicture=await downloadTree(owner);
  assert(difference(hiddenPicture,ownerPicture)>.03,'Owner export omits hidden ornaments');
  await tap(owner,'#more'); await tap(owner,'#hiddenItems button');
  await text(owner,'#hide','Restore');
  await tap(owner,'#hide'); await gone(owner,'#reader');
  const restoredPicture=await downloadTree(owner);
  assert(difference(restoredPicture,ownerPicture)<.02,'Restoring an ornament restores only its artwork');
  await stop(app);
  app=createServer({railway:true,origin,dbPath});
  await listen(app);
  await sender.reload(); await tap(sender,'#open'); await text(sender,'#decorate','Read your note');
  await tap(sender,'#decorate'); await visible(sender,'#photo'); await tap(sender,'#edit');
  await sender.fill('#message','Updated through HTTPS');
  await tap(sender,'#save'); await gone(sender,'#editor');
  await tap(owner,'[data-slot="4"]'); await text(owner,'#words','Updated through HTTPS'); await visible(owner,'#photo');
  await tap(owner,'#reader .close');
  await tap(owner,'#more'); await tap(owner,'#rotateVisit'); await tap(owner,'#proceed'); await gone(owner,'#confirm');
  const renewed=await owner.locator('#visitLink').inputValue();
  assert.notEqual(renewed,visit);
  await visitor.reload(); await tap(visitor,'#open'); await text(visitor,'#decorate','Try again');
  assert.equal(await visitor.locator('.spot').count(),0);
  assert(requests.filter(x=>x.method==='POST').every(x=>x.origin===origin && ['/api/tree','/api/trees'].includes(x.path)));
  assert(!requests.some(x=>/[?#]/.test(x.path)));
  assert.deepEqual(errors,[]);
  console.log('PASS. Self-service creation, lost response, browser back, tree isolation, cancellation, desktop and phone, cookies, private photo, moderation, restart, edits and revocation.');
} finally {
  if (browser) await browser.close();
  await stop(edge);await stop(app);
  await rm(work,{recursive:true,force:true});
}
