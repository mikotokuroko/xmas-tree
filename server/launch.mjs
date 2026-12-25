import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from './index.mjs';

// No install, app permissions, background login item, or public listener.
// A second double-click reuses the existing tree process if it serves this build.
const check = process.argv.includes('--check');
const host = '127.0.0.1';
const port = check ? 0 : 4317;
process.umask(0o077);
const server = createServer({ dbPath:check?':memory:':undefined });
const preview = 'http://' + host + ':' + port + '/';

async function matchesLocalPage(url) {
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(2000)});
  return response.ok && await response.text()===await readFile('public/index.html','utf8');
}
function openPreview(url) {
  console.log('Open ' + url + ' to make a tree or use a saved tree link.');
  const launch=spawn('/usr/bin/open',[url],{stdio:'ignore'});
  launch.on('error',()=>console.warn('Open the local address above in your browser.'));
}
server.once('error',async error=>{
  if (error.code==='EADDRINUSE' && !check) {
    if (await matchesLocalPage(preview).catch(()=>false)) {
      openPreview(preview);
      return;
    }
    console.error('Another app is using the local preview port. Close it or use PORT=4318 npm start.');
  } else console.error('The local tree could not start.',error.code || '');
  process.exitCode=1;
});
server.listen(port,host,async()=>{
  const url='http://'+host+':'+server.address().port+'/';
  if (check) {
    try {
      if (!await matchesLocalPage(url)) throw new Error('The public entry point did not load.');
      console.log('Launcher check passed with an isolated in-memory database.');
    } finally { server.close(); }
    return;
  }
  console.log('Your Christmas tree is running on this Mac. Keep this window open.');
  console.log('Press Control-C here to stop it. Saved trees remain on this Mac.');
  openPreview(url);
  let stopping=false;
  function stop() {
    if (stopping) return;
    stopping=true;
    server.close();
    server.closeIdleConnections();
  }
  process.on('SIGINT',stop);
  process.on('SIGTERM',stop);
});
