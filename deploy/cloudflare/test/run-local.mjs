// Each group uses a disposable, local SQLite store. No account or deployment.
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
process.env.WRANGLER_SEND_METRICS='false';
const { unstable_dev } = await import('wrangler');
const root = resolve(import.meta.dirname, '..');
process.chdir(root);
await mkdir('.cf-test', {recursive:true,mode:0o700});
async function group(args, migration=false) {
  const temp = await mkdtemp(resolve(tmpdir(),'xmas-worker-'));
  const key = randomBytes(32).toString('hex');
  const vars = migration ? {
    IMPORT_HASH:createHash('sha256').update(key).digest('hex'),
    IMPORT_UNTIL:String(Date.now()+120000)
  } : {};
  let worker;
  try {
    worker = await unstable_dev('src/worker.mjs',{
      config:'wrangler.jsonc', ip:'127.0.0.1', port:8978, inspectorPort:0,
      local:true, persistTo:temp, vars, logLevel:'error',
      experimental:{disableExperimentalWarning:true, disableDevRegistry:true, watch:false, forceLocal:true}
    });
    assert.equal(worker.port,8978,'Close the existing local tree test server on port 8978.');
    const health=await fetch('http://127.0.0.1:8978/healthz',{redirect:'error'});
    assert.equal((await health.json()).ok,true);
    const env={...process.env};
    if(migration) env.TEST_IMPORT_KEY=key;
    await new Promise((done,fail)=>{
      const child=spawn(process.execPath,args,{env,stdio:'inherit'});
      child.once('error',fail);
      child.once('exit',code=>code===0 ? done() : fail(Error('Local tree test failed')));
    });
  } finally {
    await worker?.stop();
    await rm(temp,{recursive:true,force:true});
  }
}
if (process.argv.includes('--browser')) {
  await group(['test/turn-ui.mjs', ...process.argv.slice(2).filter(arg=>arg==='--webkit')]);
} else {
  await group(['--test','test/short.test.mjs','test/sides.test.mjs']);
  await group(['--test','test/transfer.test.mjs'],true);
}
