import {readFile,writeFile,mkdir,realpath,lstat,readdir} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
const root=resolve(import.meta.dirname,'../../..');
const build=resolve(import.meta.dirname,'../build');
await mkdir(build,{recursive:true});
if(await realpath(build)!==build) throw Error('Unexpected build directory');
// Only the browser application and its assets belong in the Pages bundle.
const files=[
  'index.html','locale.js','app.js','style.css','scene.js','ornaments.js','tree.js',
  ...['curtain.jpg','fringe.svg','paper.svg','room.glb','room.jpg','three.js','wenkai.woff2','WenKai-OFL.txt'].map(file=>'assets/'+file),
  ...['bauble','horse','bell','drop','stocking','snowflake','cottage','letter'].map(style=>'assets/ornaments/'+style+'.webp')
];
for(const item of await readdir(build,{recursive:true,withFileTypes:true})){
  if(item.isSymbolicLink()||!item.isDirectory()&&!files.concat('_headers').includes(join(item.parentPath,item.name).slice(build.length+1)))throw Error('Unexpected build contents');
}
for(const name of files){
  const src=join(root,'public',name), dst=join(build,name);
  if(!(await lstat(src)).isFile()||await realpath(src)!==src)throw Error('Unexpected asset');
  await mkdir(dirname(dst),{recursive:true});
  let data=await readFile(src);
  if(name==='index.html')data=data.toString().replace('<html lang="en">','<html lang="en" data-hosted data-cloud>').replace('25 trees','250 trees');
  await writeFile(dst,data);
}
await writeFile(join(build,'_headers'),"/*\n  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex, nofollow, noarchive\n  Cache-Control: no-store\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n");
