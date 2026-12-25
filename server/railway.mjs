// Dedicated, opt-in container entry. Neither the Finder launcher nor npm start
// imports this module. Exit before listening unless a real volume is mounted.
import { accessSync, chmodSync, chownSync, closeSync, constants, existsSync, lstatSync,
  mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statfsSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createServer, TREE_APPLICATION_ID, hostedVersion } from './index.mjs';

const mount = '/data';
const folder = '/data/tree';
const serviceUID = 1000;
export function railwaySettings(env, mountInfo) {
  const host = env.RAILWAY_PUBLIC_DOMAIN || '';
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(host)) {
    throw new Error('A generated Railway HTTPS hostname is required.');
  }
  if (!env.RAILWAY_PROJECT_ID || !env.RAILWAY_SERVICE_ID || env.RAILWAY_TCP_PROXY_DOMAIN) {
    throw new Error('Use a dedicated Railway service with HTTP networking only.');
  }
  const port=Number(env.PORT);
  if (!Number.isInteger(port) || port<1 || port>65535) throw new Error('Invalid service port.');
  if (!env.RAILWAY_VOLUME_NAME || env.RAILWAY_VOLUME_MOUNT_PATH !== mount ||
      !mountInfo.split('\n').some(line=>line.split(' ')[4]===mount)) {
    throw new Error('Attach the dedicated persistent volume at /data before deploying.');
  }
  const firstOwnerDigest=env.XMAS_TREE_FIRST_OWNER_SHA256 || undefined;
  const exportId=env.XMAS_TREE_EXPORT || undefined;
  if (firstOwnerDigest && !/^[a-f0-9]{64}$/.test(firstOwnerDigest)) throw new Error('Provide only a SHA-256 digest.');
  if (exportId && !/^\d{8}T\d{6}Z$/.test(exportId)) throw new Error('Use YYYYMMDDTHHMMSSZ as the export request label.');
  return {port,exportId,options:{railway:true,origin:'https://'+host,dbPath:join(folder,'trees.sqlite'),firstOwnerDigest}};
}

// The base image starts as root so a fresh mounted volume can be initialized.
// Only our new subdirectory is assigned to the unprivileged node user.
function prepareVolume(settings) {
  if (realpathSync(mount)!==mount) throw new Error('Unexpected volume path.');
  if (!existsSync(folder)) {
    if (!settings.options.firstOwnerDigest) throw new Error('Missing tree data. Check the volume before initializing.');
    if (readdirSync(mount).some(name=>name!=='lost+found')) throw new Error('Use a fresh dedicated volume.');
    mkdirSync(folder,{mode:0o700});
    if (process.getuid()===0) chownSync(folder,serviceUID,serviceUID);
  }
  const directory=lstatSync(folder);
  if (!directory.isDirectory() || directory.uid!==serviceUID || (directory.mode&0o077)!==0) {
    throw new Error('The tree directory must be private to the service.');
  }
  if (process.getuid()===0) {
    process.setgroups([]);
    process.setgid(serviceUID);
    process.setuid(serviceUID);
  }
  if (process.getuid()!==serviceUID) throw new Error('Unexpected runtime identity.');
  accessSync(folder,constants.R_OK|constants.W_OK|constants.X_OK);
  const database=lstatSync(settings.options.dbPath,{throwIfNoEntry:false});
  if (database && (!database.isFile() || database.nlink!==1 || database.uid!==serviceUID)) {
    throw new Error('Unexpected volume contents.');
  }
}

// Operator-triggered only. The online backup API includes committed WAL data.
// No browser endpoint can return an export. Keep at most one volume copy.
export async function exportSnapshot(dbPath, id) {
  if (!/^\d{8}T\d{6}Z$/.test(id)) throw new Error('Invalid export label.');
  const dir=dirname(dbPath);
  const filename='export-'+id+'.sqlite';
  const final=join(dir,filename);
  const previous=readdirSync(dir).filter(name=>/^export-.*\.sqlite$/.test(name));
  if (previous.includes(filename)) return 'already present';
  if (previous.length) throw new Error('Download and retire the previous private export first.');
  return writeSnapshot(dbPath,final);
}

async function writeSnapshot(dbPath,final) {
  const partial=final+'.partial';
  const source=new DatabaseSync(dbPath,{readOnly:true});
  try {
    if (source.prepare('PRAGMA application_id').get().application_id!==TREE_APPLICATION_ID) throw new Error('Wrong database.');
    closeSync(openSync(partial,'wx',0o600));
    try {
      await backup(source,partial);
      const check=new DatabaseSync(partial);
      try {
        check.exec('PRAGMA journal_mode=DELETE');
        hostedVersion(check);
        if (check.prepare('PRAGMA integrity_check').get().integrity_check!=='ok') throw new Error('Invalid snapshot.');
      } finally { check.close(); }
      chmodSync(partial,0o600);
      renameSync(partial,final);
      return 'verified';
    } catch(error) {
      if (existsSync(partial)) unlinkSync(partial);
      throw error;
    }
  } finally { source.close(); }
}

// SQLite's own private recovery copies are independent of paid provider
// snapshots. No browser API, external scheduler or network keepalive is used.
const MiB=1024*1024;
const dayLength=86_400_000;
const dayName=now=>new Date(now).toISOString().slice(0,10);

function ownedFile(file) {
  const entry=lstatSync(file,{throwIfNoEntry:false});
  if(entry && (!entry.isFile() || entry.nlink!==1 || entry.uid!==process.getuid() || (entry.mode&0o077)!==0)) {
    throw new Error('Unsafe recovery file.');
  }
  return entry;
}

// Fail closed before any migration if the original volume cannot be
// identified and backed up. The pre-change image shares the normal retention
// window and size cap, but a same-day copy cannot immediately overwrite it.
export async function backupBeforeUpgrade(dbPath,now=Date.now()) {
  if(!existsSync(dbPath)) return false;
  const source=new DatabaseSync(dbPath,{readOnly:true});
  try {
    if(hostedVersion(source)===1) return false;
  } finally {source.close();}
  await dailySnapshot(dbPath,now,true);
  return true;
}

export async function dailySnapshot(dbPath,now=Date.now(),beforeUpgrade=false) {
  const parent=dirname(dbPath), dir=join(parent,'daily');
  if (!existsSync(dir)) mkdirSync(dir,{mode:0o700});
  const st=lstatSync(dir);
  if (!st.isDirectory() || st.uid!==process.getuid() || (st.mode&0o077)!==0) throw new Error('Unsafe recovery directory.');
  const day=dayName(now), name='tree-'+day+(beforeUpgrade?'-before-upgrade':'')+'.sqlite', final=join(dir,name);
  const preflight=new DatabaseSync(dbPath,{readOnly:true});
  let bytes;
  try {
    if(preflight.prepare('PRAGMA application_id').get().application_id!==TREE_APPLICATION_ID) throw new Error('Wrong database.');
    bytes=preflight.prepare('PRAGMA page_count').get().page_count * preflight.prepare('PRAGMA page_size').get().page_size;
  } finally {preflight.close()}
  const disk=statfsSync(parent);
  if (bytes>96*MiB || disk.bavail*disk.bsize<bytes+32*MiB) throw new Error('Insufficient recovery space.');
  ownedFile(final);
  // A stopped container can leave a single interrupted, unpublished copy.
  // Never follow a symlink or touch files outside our reserved name pattern.
  for (const entry of readdirSync(dir)) {
    if (!/^tree-\d{4}-\d{2}-\d{2}(?:-before-upgrade)?\.sqlite\.partial(?:-wal|-shm|-journal)?$/.test(entry)) continue;
    const path=join(dir,entry);
    if (ownedFile(path)) unlinkSync(path);
  }
  await writeSnapshot(dbPath,final);
  const newest=ownedFile(final);
  let total=newest.size, count=1;
  // Retain the current UTC date and up to five previous days. Trim older
  // copies when needed to leave room for WAL, one export and a fresh backup.
  const earliest='tree-'+dayName(now-5*dayLength)+'.sqlite';
  for (const item of readdirSync(dir).sort().reverse()) {
    if(item===name || !/^tree-\d{4}-\d{2}-\d{2}(?:-before-upgrade)?\.sqlite$/.test(item)) continue;
    const file=join(dir,item), info=ownedFile(file);
    if(item<earliest || count>=6 || total+info.size>128*MiB) unlinkSync(file);
    else {total+=info.size;count++;}
  }
  return {day,count,bytes:total};
}

export function snapshotMonitor(dbPath,clock=Date.now) {
  // data_version changes when another connection commits, including edits
  // still in SQLite's WAL. The observer is local, read-only and never polls
  // Railway. Only the one application process owns this volume.
  const observer=new DatabaseSync(dbPath,{readOnly:true});
  const version=observer.prepare('PRAGMA data_version');
  let lastDay, lastVersion, pending, closed=false;
  async function check() {
    if (closed) return;
    if (pending) return pending;
    const now=clock(), current=version.get().data_version;
    if (lastDay===dayName(now) && lastVersion===current) return;
    pending=dailySnapshot(dbPath,now);
    try {
      const result=await pending;
      lastDay=result.day;
      lastVersion=current;
      return result;
    } finally {pending=null}
  }
  return {check,close(){if(!closed){closed=true;observer.close();}}};
}

function scheduleSnapshots(service,dbPath) {
  let monitor;
  try { monitor=snapshotMonitor(dbPath); }
  catch { console.error('Private recovery copies unavailable.'); return; }
  const check=async()=>{
    try {
      const result=await monitor.check();
      if (result) console.log('Private SQLite recovery copy verified.',result.day,result.count);
    } catch { console.error('Private recovery copy failed. Check the tree volume.'); }
  };
  const timer=setInterval(check,120_000);
  timer.unref();
  service.once('close',()=>{clearInterval(timer);monitor.close()});
  void check();
}

async function start() {
  if (process.platform!=='linux') throw new Error('Use the hosted container entry only on Railway.');
  process.umask(0o077);
  const settings=railwaySettings(process.env,readFileSync('/proc/self/mountinfo','utf8'));
  prepareVolume(settings);
  sharp.concurrency(1);
  sharp.cache({memory:12,files:0,items:24});
  if(await backupBeforeUpgrade(settings.options.dbPath)) console.log('Private pre-upgrade copy verified.');
  const service=createServer(settings.options);
  if (settings.exportId) {
    try { console.log('Private export',await exportSnapshot(settings.options.dbPath,settings.exportId)); }
    catch { console.error('Private export did not complete. Check disk capacity and previous export files.'); }
  }
  scheduleSnapshots(service,settings.options.dbPath);
  const stop=()=>{service.close();service.closeIdleConnections();};
  process.once('SIGINT',stop);
  process.once('SIGTERM',stop);
  service.listen(settings.port,'0.0.0.0',()=>console.log('Christmas tree ready for the configured HTTPS host.'));
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  start().catch(error=>{console.error('Tree startup failed:',error.message);process.exitCode=1;});
}
