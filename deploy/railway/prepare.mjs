// Build a clean local upload directory without linking an account or sending any files.
import { mkdir, mkdtemp, readFile, writeFile, lstat, realpath } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const root=resolve(import.meta.dirname,'../..');
const paintings=['bauble','horse','bell','drop','stocking','snowflake','cottage','letter'];
export const sources=[
  'package.json','package-lock.json','server/index.mjs','server/tree-core.mjs','server/railway.mjs',
  'public/index.html','public/locale.js','public/app.js','public/style.css','public/scene.js','public/ornaments.js','public/tree.js',
  ...['curtain.jpg','fringe.svg','paper.svg','room.glb','room.jpg','three.js','wenkai.woff2','WenKai-OFL.txt'].map(file=>'public/assets/'+file),
  ...paintings.map(style=>'public/assets/ornaments/'+style+'.webp'),
  'deploy/railway/Dockerfile'
];
export async function stage(destination=join(root,'dist')) {
  await mkdir(destination,{recursive:true,mode:0o700});
  const dir=await mkdtemp(join(destination,'railway-tree-'));
  for (const name of sources) {
    const source=join(root,name);
    if (!(await lstat(source)).isFile() || await realpath(source)!==source) throw new Error('Unexpected source: '+name);
    const target=join(dir,name==='deploy/railway/Dockerfile'?'Dockerfile':name);
    await mkdir(dirname(target),{recursive:true,mode:0o755});
    // Copy file bytes only. Exclude extended attributes and all user data.
    await writeFile(target,await readFile(source),{flag:'wx',mode:0o644});
  }
  return dir;
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  console.log('Local staging directory only:',await stage());
}
