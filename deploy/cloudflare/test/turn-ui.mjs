import {chromium,webkit} from 'playwright';
import sharp from 'sharp';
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
 async function page(url,mobile=true,locale="zh-CN"){
  const ctx=await browser.newContext({locale,ignoreHTTPSErrors:true,viewport:mobile?{width:390,height:844}:{width:1280,height:800},hasTouch:mobile,isMobile:mobile,reducedMotion:'reduce'});
  const p=await ctx.newPage();
  p.setDefaultTimeout(8500);p.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,160))});
  p.on('pageerror',e=>console.log('page error',e.message.slice(0,85)));
  await p.goto(url);
  await p.click('#open');
  await p.waitForSelector('#actions');
  return p;
 }

 const p=await page(base);
 assert.equal(await p.locator('html').getAttribute('lang'),'zh-CN');
 await p.click('#decorate');await p.fill('#nickname','安安');await p.click('#create');await p.waitForSelector('#manageLink');
 const visit=await p.inputValue('#visitLink');
 await p.click('#done');await p.waitForSelector('#treeTitle');
 assert.equal(await p.textContent('#treePossessive'),'安安的');
 assert.equal(await p.textContent('#treeTitle span'),'圣诞树');
 await p.evaluate(async()=>{await document.fonts.ready});
 console.log(engine.name(),await p.evaluate(()=>({lang:document.documentElement.lang,loaded:document.fonts.check('16px "LXGW WenKai"','圣诞树'),gl:!!document.querySelector('#room canvas'),turn:document.querySelector('#turn').title})));
 await p.screenshot({path:'.cf-test/zh-front-'+engine.name()+'.png'});
 await p.click('#decorate');await p.waitForSelector('.spot[data-slot="0"]');
 assert.equal(await p.locator('.spot').count(),12);
 await p.click('#turn');await p.waitForSelector('.spot[data-slot="12"]');
 assert.equal(await p.locator('.spot').count(),12);
 await p.screenshot({path:'.cf-test/zh-back-'+engine.name()+'.png'});
 await p.click('.spot[data-slot="19"]');await p.waitForSelector('#editor[open]');
 await p.fill('#message','Hello, Merry Christmas!');await p.fill('#signature','小冬');
 await p.screenshot({path:'.cf-test/zh-editor-'+engine.name()+'.png'});
 const swatch=await sharp({create:{width:150,height:96,channels:3,background:'#a42015'}}).png().toBuffer();
 await p.locator('#photoFile').setInputFiles({name:'red.png',mimeType:'image/png',buffer:swatch});
 await p.waitForSelector('#thumbnail:not([hidden])');
 await p.selectOption('#audience','owner');
 await p.click('#save');await p.waitForSelector('.spot.occupied[data-slot="19"]');
 await p.click('#turn');await p.waitForFunction(()=>!document.querySelector('#turn').matches('[aria-pressed=true]'));
 assert.equal(await p.locator('.spot.occupied').count(),0);
 await p.click('#decorate');await p.waitForSelector('#reader[open]');
 assert.equal(await p.textContent('#words'),'Hello, Merry Christmas!');
 await p.waitForFunction(()=>document.querySelector('#photo').naturalWidth>0);
 assert.equal(await p.getAttribute('#turn','aria-pressed'),'true');
 await p.click('#reader .close');await p.click('#more');await p.waitForSelector('#options[open]');
 await p.screenshot({path:'.cf-test/zh-options-'+engine.name()+'.png'});
 // Exercise sharing without touching the user's clipboard or sending anything.
 await p.evaluate(()=>{
   Object.defineProperty(navigator,'share',{configurable:true,value:async data=>window.sent=data});
   Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async s=>window.copied=s}});
 });
 await p.click('#exportOption');await p.waitForSelector('#cardPreview:not([hidden])');
 assert.equal(await p.getAttribute('#shareVisit','aria-label'),'分享来访链接');
 assert.equal(await p.getAttribute('#savePng','aria-label'),'将圣诞树导出为 PNG 图片');
 assert.equal(await p.locator('#cardPreview').evaluate(el=>el.naturalWidth),1068);
 assert.equal(await p.isVisible('#cardMake'),true);
 await p.screenshot({path:'.cf-test/card-phone-'+engine.name()+'.png'});
 await p.click('#shareVisit');
 assert(await p.evaluate(v=>window.sent.url===v && !JSON.stringify(window.sent).includes('manage') && !window.sent.files,visit));
 await p.evaluate(()=>Object.defineProperty(navigator,'share',{configurable:true,value:async()=>{throw new DOMException('cancelled','AbortError')}}));
 await p.click('#shareVisit');assert.equal(await p.evaluate(()=>window.copied),undefined);
 await p.evaluate(()=>Object.defineProperty(navigator,'share',{configurable:true,value:undefined}));
 await p.click('#shareVisit');assert(await p.evaluate(v=>window.copied===v,visit));
 await p.evaluate(()=>navigator.clipboard.writeText=async()=>{throw Error('denied')});
 await p.click('#shareVisit');await p.waitForSelector('#cardLink:not([hidden])');
 assert((await p.inputValue('#cardLink'))===visit);
 const tabReady=p.context().waitForEvent('page');
 await p.click('#cardMake');const newTab=await tabReady;
 await newTab.waitForSelector('#options.making[open] #create',{timeout:12000});
 assert(await newTab.evaluate(()=>!window.opener&&!location.hash));
 await newTab.close();assert(await p.evaluate(()=>location.hash.startsWith('#manage=')));
 await p.click('#exportCard .close');await p.waitForSelector('#options[open] #localeSwitch');
 await p.click('#localeSwitch');await p.waitForFunction(()=>document.documentElement.lang==='en');
 const other=await page(visit,false,'en-US');
 assert.equal(await other.getAttribute('html','lang'),'en');
 await other.click('#decorate');await other.waitForSelector('.spot[data-slot="0"]');
 await other.click('.spot[data-slot="0"]');await other.fill('#message','Second guest');await other.click('#save');
 await other.waitForSelector('.spot.occupied[data-slot="0"]');
 await other.emulateMedia({reducedMotion:'no-preference'});
 await other.click('#turn');await other.waitForSelector('.turning');
 await other.waitForTimeout(320);
 await other.screenshot({path:'.cf-test/middle-'+engine.name()+'.png'});
 await other.waitForSelector('#stage:not(.turning) .spot.occupied[data-slot="19"]');
 await other.click('.spot.occupied[data-slot="19"]');
 await other.waitForSelector('#reader[open]');
 assert.equal(await other.isVisible('#photo'),false);
 assert(!(await other.textContent('#words')).includes('Hello, Merry Christmas!'));
 await other.click('#reader .close');
 await other.keyboard.press('ArrowLeft');await other.waitForSelector('#stage:not(.turning) .spot.occupied[data-slot="0"]');
 await other.click('#exportTree');await other.waitForSelector('#cardPreview:not([hidden])');
 assert.equal(await other.locator('#cardPreview').evaluate(el=>el.naturalWidth),2136);
 await other.screenshot({path:'.cf-test/card-desktop-'+engine.name()+'.png'});
 const png=other.waitForEvent('download');await other.click('#savePng');const file=await png;
 const raw=await readFile(await file.path());
 assert.equal(raw.readUInt32BE(16),2136);assert.equal(raw.readUInt32BE(20),1910);
 await other.setViewportSize({width:320,height:568});
 for(const [width,height] of [[320,568],[568,320],[390,844]]){
   await other.setViewportSize({width,height});
   await other.waitForFunction(([w,h])=>innerWidth===w&&innerHeight===h,[width,height]);
   const clear=await other.evaluate(()=>[...document.querySelectorAll('#exportCard .card-actions > *, #exportCard .close')].every(el=>{
     const b=el.getBoundingClientRect();
     return b.width>=44&&b.height>=44&&b.bottom<=innerHeight&&b.top>=0&&document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)?.closest('button,a')===el;
   }));
   assert(clear,'All card actions fit '+width+' x '+height);
 }
 await other.screenshot({path:'.cf-test/card-pair-'+engine.name()+'.png'});
 await other.click('#cardMake');await other.waitForSelector('#options[open].making #create');
 assert(await other.evaluate(()=>!document.querySelector('#exportCard').open&&location.hash.startsWith('#visit=')));
 console.log('24 positions, private photo, browser locale, language switch, animation, PNG cards, guest-only sharing and both creation paths passed');
}finally{
 await browser?.close();
 edge.close();edge.closeAllConnections();
 await rm(temp,{recursive:true,force:true});
}
