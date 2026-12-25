// Capture the actual file and the live browser application with temporary sample data.
// These captures are for review only. No private links, credentials or metadata are retained.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { mkdtemp, mkdir, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from '../server/index.mjs';

const work = await mkdtemp(join(tmpdir(),'xmas-previews-'));
const shots = resolve(process.env.PREVIEW_DIR || 'docs/previews');
await mkdir(shots,{recursive:true});
const server = createServer({dbPath:join(work,'test.sqlite')});
await new Promise((yes,no)=>server.once('error',no).listen(0,'127.0.0.1',yes));
const base = 'http://127.0.0.1:'+server.address().port+'/';
const file = pathToFileURL(resolve('Christmas-Tree.html')).href;
const engine=process.argv.includes('--webkit') ? webkit : chromium;
const options={headless:true};
if(engine===webkit) {
  const cache=resolve('node_modules/.cache/test-browsers');
  const dir=(await readdir(cache).catch(()=>[])).find(name=>name.startsWith('webkit-'));
  if(dir) options.executablePath=join(cache,dir,'pw_run.sh');
}
const browser=await engine.launch(options);
console.log('Taking screenshots in',engine.name(),browser.version());
const pageErrors=[];
const wrap = async (width,height,scale=1,feature={})=>{
  const mobile = width<800;
  const page=await browser.newPage({viewport:{width,height},hasTouch:mobile,isMobile:mobile,deviceScaleFactor:scale,...feature});
  page.on('pageerror',e=>{console.warn('Page error',e.message.slice(0,200));pageErrors.push(e.message);});
  page.on('console',msg=>{
    if(msg.type()==='error' || msg.type()==='warning') console.log('Browser',msg.type(),msg.text().slice(0,150));
  });
  page.setDefaultTimeout(6000);
  const snap = async (name,options={})=>page.screenshot({path:join(shots,name+'.png'),...options});
  const press = selector=>mobile?page.locator(selector).tap():page.locator(selector).click();
  const enter = async()=>{
    await press('#open');
    await page.locator('#decorate').waitFor({state:'visible'});
    if(!mobile) await page.mouse.move(0,0);
    await page.waitForTimeout(100);
  };
  return {page,snap,press,enter};
};

try {
  const {page,snap,press,enter}=await wrap(390,844);
  await page.goto(file);
  await page.evaluate(async()=>await sceneView.ready ? true : false).then(ok=>console.log('WebGL ready',ok));
  await snap('curtain-390');
  await press('#open');
  await page.waitForTimeout(510);
  await snap('opening-390');
  await page.locator('#decorate').waitFor({state:'visible'});
  await snap('empty-390');
  await press('#decorate');
  await snap('choose-390');
  await press('.spot[data-slot="5"]');
  await page.waitForTimeout(300);
  await snap('ornaments-390');
  await press('[data-style=horse]');
  await page.locator('#message').fill('May every little wish find its way home.');
  await press('#save');
  await page.locator('.spot.occupied').waitFor();
  await page.waitForTimeout(1450);
  await snap('horse-390');
  await press('.spot.occupied');
  await page.waitForTimeout(300);
  await snap('note-390');
  await press('#reader .close');
  await press('#more');
  await press('#showcase');
  await page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===8);
  await page.waitForTimeout(400);
  await snap('collection-390');
  await page.close();

  const json={'Content-Type':'application/json'};
  const made=await fetch(base+'api/trees',{method:'POST',headers:json,body:'{}'});
  const {visit}=await made.json();
  const ids=['bauble','snowflake','horse','drop','stocking','bell','cottage','letter','bauble','drop','horse','snowflake'];
  for(let slot=0;slot<ids.length;slot++) {
    const query = (data,cookie='')=>fetch(base+'api/tree',{method:'POST',headers:{...json,cookie},body:JSON.stringify({visit,...data})});
    const read=await query({action:'read'});
    const cookie=read.headers.get('set-cookie').split(';',1)[0];
    await read.json();
    const response=await query({action:'save',slot,style:ids[slot],message:'Wishing you a season full of light.',signature:'',audience:'everyone',photo:null},cookie);
    assert.equal(response.status,200);
    await response.json();
  }
  for(const [width,height] of [[390,844],[320,568],[1440,900],[430,932]]){
    const {page,snap,enter,press}=await wrap(width,height,1,{reducedMotion:'reduce'});
    await page.goto(base+'#visit='+visit);
    await enter();
    await page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===12);
    await page.waitForTimeout(450);
    const metrics=await page.evaluate(()=>({
      gl:document.body.classList.contains('webgl-pendants'),canvas:!!document.querySelector('#room canvas'),
      body:[document.body.scrollWidth,document.body.scrollHeight],
      targets:[...document.querySelectorAll('.spot')].every(el=>{
        const rect=el.getBoundingClientRect();
        return rect.width>=44 && rect.height>=44 && document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2).closest('.spot')===el;
      })
    }));
    console.log(width,metrics);
    assert(metrics.targets,'All tap targets accessible at '+width);
    assert(metrics.body[0]<=width && metrics.body[1]<=height,'Layout fits at '+width);
    await snap('full-'+width);
    if(width===390){
      await press('[data-slot="4"]');
      await page.locator('#reader').waitFor({state:'visible'});
      await snap('reader-shared-390');
    }
    await page.close();
  }
  for(const [width,height] of [[320,568],[1440,900],[375,667]]){
    const {page,press,enter,snap}=await wrap(width,height,1,{reducedMotion:'reduce'});
    // A second, empty tree for the shared composer.
    const other = await (await fetch(base+'api/trees',{method:'POST',headers:json,body:'{}'})).json();
    await page.goto(base+'#visit='+other.visit);
    await page.waitForFunction(()=>location.hash.startsWith('#visit='));
    await enter();
    if(width===1440) await snap('empty-desktop');
    await press('#decorate');
    await press('.spot[data-slot="7"]');
    await page.locator('#editor').waitFor();
    await snap('editor-'+width);
    const dimensions=await page.locator('#editor').evaluate(el=>[el.clientHeight,el.scrollHeight,el.clientWidth,el.scrollWidth]);
    console.log('Editor',width,dimensions);
    assert(dimensions[0]>=dimensions[1] && dimensions[2]>=dimensions[3],'The initial editor fits without scrolling at '+width);
    await page.close();
  }
  for (const [width,height] of [[844,390],[568,320]]) {
    const {page,snap,enter}=await wrap(width,height,1,{reducedMotion:'reduce',isMobile:true,hasTouch:true});
    await page.goto(base+'#visit='+visit);
    await snap('curtain-landscape-'+width);
    await enter();
    await page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===12);
    await page.waitForTimeout(350);
    await snap('landscape-'+width);
    await page.close();
  }
  const fallback=await wrap(390,844,1,{reducedMotion:'reduce'});
  await fallback.page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(name,...options){
      return /webgl/.test(name) ? null : get.call(this,name,...options);
    };
  });
  await fallback.page.goto(file+'#sample');
  await fallback.enter();
  await fallback.page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===8);
  await fallback.snap('fallback-390');
  await fallback.page.close();

  // All four columns are real captures from an actual visit. Use a single
  // browser page to present them side by side, like the approved storyboard.
  if(engine===chromium){
    const phone=await wrap(390,844,2,{reducedMotion:'reduce'});
    await phone.page.goto(file);
    await phone.enter();
    await phone.press('#decorate');
    const frames=[await phone.page.screenshot()];
    await phone.press('[data-slot="6"]');
    await phone.press('[data-style="horse"]');
    await phone.page.locator('#message').fill('May every little wish find its way home.');
    await phone.page.locator('#signature').fill('A friend');
    await phone.page.locator('#signature').blur();
    frames.push(await phone.page.screenshot());
    await phone.press('#save');
    await phone.page.locator('.spot.occupied').waitFor();
    await phone.press('#more'); await phone.press('#showcase');
    await phone.page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===8);
    await phone.page.waitForTimeout(350);
    frames.push(await phone.page.screenshot());
    await phone.press('#decorate');
    await phone.page.waitForFunction(()=>document.querySelectorAll('.spot.occupied').length===1);
    await phone.page.waitForTimeout(300);
    frames.push(await phone.page.screenshot());
    await phone.page.close();
    const board=await browser.newPage({viewport:{width:1584,height:844}});
    await board.setContent('<!doctype html><style>body{margin:0;background:#fbf5eb;display:flex;gap:8px}img{display:block;width:390px;height:auto}</style>'+
      frames.map(bytes=>'<img alt="" src="data:image/png;base64,'+bytes.toString('base64')+'">').join(''));
    await board.evaluate(()=>Promise.all([...document.images].map(img=>img.decode())));
    await board.screenshot({path:join(shots,'ornament-storyboard.png')});
    await board.close();
  }
  assert.deepEqual(pageErrors,[]);
  console.log('Captured screens in',shots);
} finally {
  await browser.close();
  await new Promise(done=>server.close(done));
  await rm(work,{recursive:true,force:true});
}
