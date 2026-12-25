import {randomBytes} from 'node:crypto';
import {fail,getTree,hash,isTokenShape,parseCookieHeader} from '../../../server/tree-core.mjs';

// Six characters identify a public invitation. Only a separately authenticated
// browser can use the very same characters for management.
export const linkSchema = `
CREATE TABLE IF NOT EXISTS invitations(
  code TEXT PRIMARY KEY NOT NULL CHECK(length(code)=6),
  tree_id TEXT REFERENCES trees(id) ON DELETE SET NULL,
  visit_hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS invitation_tree ON invitations(tree_id);
CREATE TABLE IF NOT EXISTS tree_titles(
  tree_id TEXT PRIMARY KEY REFERENCES trees(id) ON DELETE CASCADE,
  nickname TEXT NOT NULL
);
`;
const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
export const shortCode=value=>typeof value==='string'&&/^[A-Za-z0-9]{6}$/.test(value);
function randomCode(){
  for(;;){
    let value='';
    for(const byte of randomBytes(16)){
      if(byte>=Math.floor(256/alphabet.length)*alphabet.length)continue;
      value+=alphabet[byte%alphabet.length];
      if(value.length===6)break;
    }
    if(value.length===6&&/[0-9]/.test(value)&&/[A-Za-z]/.test(value))return value;
  }
}
export function codeFor(db,tree,generate=randomCode){
  const found=db.prepare('SELECT code FROM invitations WHERE visit_hash=? AND tree_id=?').get(tree.visit_hash,tree.id);
  if(found)return found.code;
  // This operation is synchronous in the single SQLite object. A unique
  // constraint also covers retries, collisions, and retired invitations.
  for(let i=0;i<24;i++){
    const code=generate();
    const row=db.prepare('INSERT INTO invitations(code,tree_id,visit_hash) VALUES(?,?,?) ON CONFLICT(code) DO NOTHING RETURNING code')
      .get(code,tree.id,tree.visit_hash);
    if(row)return row.code;
  }
  fail(503,'busy','Please try again in a moment.');
}
export function nickname(raw){
  if(typeof raw!=='string')fail(400,'invalid_name','Enter a nickname or leave it blank.');
  const name=raw.normalize('NFC').trim().replace(/\s+/gu,' ');
  if(name.length>24||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name))
    fail(400,'invalid_name','Use a nickname up to 24 characters.');
  return name;
}
export function setTitle(db,id,name){
  if(!name)db.prepare('DELETE FROM tree_titles WHERE tree_id=?').run(id);
  else db.prepare('INSERT INTO tree_titles(tree_id,nickname) VALUES(?,?) ON CONFLICT(tree_id) DO UPDATE SET nickname=excluded.nickname').run(id,name);
}
const ownerName=id=>'__Secure-wish_owner_'+hash('owner:'+id).slice(0,22);
const ownerCookie=(id,key)=>ownerName(id)+'='+key+'; Secure; HttpOnly; SameSite=Strict; Path=/api/tree; Max-Age='+(key?31536000:0);
const locked=()=>fail(403,'owner_required','Open your original private link once in this browser to unlock the tree.');
export function resolveLink(db,body,cookie){
  if(body.visit!==undefined&&body.manage!==undefined)fail(403,'link_mismatch','Open just one tree link.');
  if(shortCode(body.visit)){
    const row=db.prepare('SELECT t.visit_key FROM invitations i JOIN trees t ON t.id=i.tree_id AND t.visit_hash=i.visit_hash WHERE i.code=?').get(body.visit);
    if(!row)fail(404,'not_found','That tree link is no longer available.');
    body.visit=row.visit_key;
  }else if(shortCode(body.manage)){
    const row=db.prepare('SELECT t.id,t.manage_hash FROM invitations i JOIN trees t ON t.id=i.tree_id WHERE i.code=?').get(body.manage);
    if(!row)locked();
    const key=parseCookieHeader(cookie).get(ownerName(row.id));
    if(!isTokenShape(key)||hash(key)!==row.manage_hash)locked();
    body.manage=key;
  }
  return getTree(db,body);
}
export function decorateLinks(db,body,tree,result,cookies,wasShort){
  if(result.discarded){
    if(body.manage)cookies.push(ownerCookie(tree.id,''));
    return;
  }
  if(!result.visit)return;
  const fresh=db.prepare('SELECT * FROM trees WHERE id=?').get(tree.id);
  if(!fresh||fresh.visit_key!==result.visit)fail(409,'changed','Please reopen this tree.');
  const code=codeFor(db,fresh);
  result.shortCode=code;
  result.treeName=db.prepare('SELECT nickname FROM tree_titles WHERE tree_id=?').get(tree.id)?.nickname||'';
  if(result.owner&&body.compact===true&&((!wasShort&&body.action==='read')||result.rotated?.manage)){
    const key=result.rotated?.manage||body.manage;
    if(hash(key)!==fresh.manage_hash)locked();
    cookies.push(ownerCookie(tree.id,key));
  }
  // Legacy clients still get the old response format. A short guest link
  // cannot be used to retrieve the original long capability.
  if(wasShort||body.compact===true){
    result.visit=code;
    if(result.rotated?.visit)result.rotated.visit=code;
  }
}
