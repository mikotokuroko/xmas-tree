// The shared six-character code identifies the tree. It grants no owner
// rights. An owner unlocks this browser with the original private fragment.
const tree = (() => {
  const offline = location.protocol === 'file:';
  const hosted = !offline && document.documentElement.hasAttribute('data-hosted');
  const cloud = hosted && document.documentElement.hasAttribute('data-cloud');
  const key = 'xmas-tree.prototype.note.v1';
  let sampling = offline && location.hash==='#sample';
  function sampleSnapshot() {
    const items = [
      [0,'bauble',tr('May the bright little moments stay with you all year.')],
      [2,'horse',tr('One more ride around the tree before bed.')],
      [3,'snowflake',tr('Here’s to a quiet morning and the first snow at the window.')],
      [4,'stocking',tr('I hope you find a little surprise tucked away for you.')],
      [6,'cottage',tr('There’s a light in the window and a seat for you at the table.')],
      [7,'bell',tr('A little ring for every time we laughed this year.')],
      [10,'drop',tr('Wishing you blue skies after the snow.')],
      [11,'letter',tr('I’m so glad we get to share another Christmas.')]
    ];
    return {...empty(),photosAllowed:false,decorations:items.map(([slot,style,message])=>({
      slot,style,message,signature:'',audience:'everyone',photo:false
    }))};
  }
  function preview(enabled) {
    if(!offline) return;
    sampling=Boolean(enabled);
    const target=new URL(location.href);
    target.hash=sampling?'sample':'';
    try { history.replaceState(null,'',target.href); } catch { /* Some file origins are opaque. */ }
  }
  const params = new URLSearchParams(location.hash.slice(1));
  const isLocal = ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
  let manage = !offline && params.get('manage') || '';
  let visit = !offline && params.get('visit') || '';
  let readFailure = false;
  let code='', unlocked=false;
  const short=value=>cloud && typeof value==='string' && /^[a-zA-Z0-9]{6}$/.test(value);
  const malformed = !offline && (
    (params.has('manage') && params.has('visit')) ||
    ['manage','visit'].some(kind=>params.getAll(kind).length>1 || (params.has(kind) && !params.get(kind)))
  );
  let pendingManage = '', creatingKey = '', revision = 0;
  const empty = () => ({owner:false,photosAllowed:true,mine:null,decorations:[]});
  const initial = () => !offline && !visit && !manage;
  const validCapability = value => /^[a-zA-Z0-9_-]{43}$/.test(value);
  function url(kind) {
    const value = kind === 'manage' ? (manage && unlocked ? code : manage) : (visit && code || visit);
    if (!value || offline) return '';
    const target = new URL(location.href);
    target.search = '';
    target.hash = kind + '=' + value;
    return target.href;
  }
  function replaceOwner(key, keepPrevious=false) {
    if (!validCapability(key)) throw new Error(tr('The server returned an incomplete link.'));
    manage = key;
    unlocked=false;
    revision++;
    if (keepPrevious) history.pushState(null,'',url('manage'));
    else history.replaceState(null,'',url('manage'));
  }
  function error(message,code) { return Object.assign(new Error(message), {code}); }
  async function request(body, endpoint='/api/tree') {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(endpoint, {
        method:'POST', headers:{'Content-Type':'application/json'}, cache:'no-store',
        credentials:'same-origin', referrerPolicy:'no-referrer', redirect:'error',
        body:JSON.stringify(cloud&&endpoint==='/api/tree'?{...body,compact:true}:body), signal:controller.signal
      });
      if (!response.ok) {
        const {error:reason} = await response.json();
        throw error(treeLocale.serverMessage(reason?.code,reason?.message || tr('Please try again.')), reason?.code || 'request_failed');
      }
      if(body.action === 'photo') return await response.blob();
      return await response.json();
    } catch (reason) {
      if (reason.code && typeof reason.code === 'string') throw reason;
      throw error(tr('Couldn’t reach the tree. Check the connection and try again.'), 'offline');
    } finally {
      clearTimeout(timeout);
    }
  }

  // Old double-click prototypes stored exactly one plain record at this key.
  // Reading it never transmits or migrates its contents to a shared tree.
  function localRecord() {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const note = JSON.parse(raw);
      if (!note || !ornaments.ids.includes(note.style) || !Number.isInteger(note.slot) ||
          !sceneView.positions[note.slot] || typeof note.message !== 'string') throw new Error();
      return {
        slot:note.slot, style:note.style, message:note.message,
        signature:typeof note.signature === 'string' ? note.signature : '',
        audience:note.audience === 'owner' ? 'owner' : 'everyone',
        photoData:typeof note.photoData === 'string' && /^data:image\/(webp|jpeg|png);base64,/.test(note.photoData) ? note.photoData : null
      };
    } catch {
      readFailure = true;
      throw error(tr('Couldn’t read the saved note. Check this browser’s storage settings. Your earlier data has been left alone.'), 'storage');
    }
  }
  function localSnapshot() {
    readFailure = false;
    const note = localRecord();
    if(!note) return empty();
    const {photoData,...fields} = note;
    return {...empty(), mine:note.slot, decorations:[{...fields, photo:Boolean(photoData), mine:true}]};
  }
  async function local(action, data) {
    if (action === 'read') return sampling ? sampleSnapshot() : localSnapshot();
    if (sampling) throw error(tr('The sample tree is read-only.'), 'unavailable');
    const note = localRecord();
    if(action === 'photo' && note?.slot === data.slot && note.photoData) {
      return (await fetch(note.photoData)).blob();
    }
    if(action !== 'save' || readFailure) throw error(tr('That action needs a shared tree.'), 'unavailable');
    if(note && note.slot !== data.slot) throw error(tr('This browser already has a decoration.'), 'contribution_exists');
    const {photo,...fields} = data;
    const photoData = photo === 'keep' ? note?.photoData : photo;
    try { localStorage.setItem(key,JSON.stringify({...fields,photoData})); }
    catch { throw error(tr('This browser couldn’t save your note. Free some storage or try a smaller photo.'), 'quota'); }
    return localSnapshot();
  }

  async function confirmPending() {
    if(!pendingManage) return null;
    try {
      const result=await request({manage:pendingManage,action:'read'});
      replaceOwner(pendingManage);
      pendingManage='';
      return result;
    } catch(reason) {
      if(reason.code==='not_found') { pendingManage=''; return null; }
      throw error(tr('Couldn’t verify the new link. Keep this window open and try again when connected.'), 'offline');
    }
  }
  async function replaceManagement() {
    const recovered=await confirmPending();
    if(recovered) return recovered;
    const {candidate}=await request({manage,action:'prepareManage'});
    if(!validCapability(candidate)) throw error(tr('Couldn’t prepare a private link.'), 'invalid_link');
    pendingManage=candidate;
    try {
      const result=await request({manage,action:'rotateManage',candidate});
      pendingManage='';
      return result;
    } catch(reason) {
      if(reason.code==='offline' || reason.code==='not_found') {
        const committed=await confirmPending();
        if(committed) return committed;
      } else pendingManage='';
      throw reason;
    }
  }
  async function act(action, data={}) {
    if (offline) return local(action,data);
    if (malformed) throw error(tr('Use a single visit or manage link.'), 'invalid_link');
    if (initial() && action === 'read') return empty();
    if(action!=='rotateManage' && pendingManage) await confirmPending();
    const current=revision;
    const auth = manage ? {manage} : {visit};
    const result = action==='rotateManage' ? await replaceManagement() : await request({...data,...auth,action});
    if (current!==revision && action!=='rotateManage') throw error(tr('The open tree changed.'), 'changed');
    if (action === 'photo') return result;
    if (result.rotated?.manage) replaceOwner(result.rotated.manage);
    if (result.rotated?.visit) visit = result.rotated.visit;
    if (validCapability(result.visit)||short(result.visit)) visit = result.visit;
    if ((!validCapability(visit)&&!short(visit)) || !Array.isArray(result.decorations) || result.owner !== Boolean(manage)) {
      throw error(tr('This tree couldn’t be verified. Open the original link again.'), 'invalid_link');
    }
    if(short(result.shortCode)){
      code=result.shortCode;
      if(manage&&!unlocked){
        // Keep the original recovery link if the browser refuses cookies.
        if(short(manage))unlocked=true;
        else {
          try{unlocked=(await request({action:'session',manage:code})).unlocked===true;}
          catch{unlocked=false;}
        }
      }
      if(manage&&unlocked)manage=code;
      const canonical=url(manage?'manage':'visit');
      if(canonical&&location.href!==canonical)history.replaceState(null,'',canonical);
    }
    delete result.shortCode;
    delete result.rotated;
    delete result.visit;
    return result;
  }
  async function recoveryLink(){
    if(!manage||!unlocked)throw error(tr('Open the private owner link.'),'owner_required');
    const {key}=await request({action:'ownerKey',manage});
    if(!validCapability(key))throw error(tr('Could not retrieve your private link.'),'invalid_link');
    const recovery=new URL(location.href);
    recovery.search=''; recovery.hash='manage='+key;
    return recovery.href;
  }
  function newOwnerKey() {
    const bytes=crypto.getRandomValues(new Uint8Array(32));
    return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  }
  async function create(nickname='') {
    if (offline || manage || malformed) throw new Error(tr('Open a visitor link or the start page to make a new tree.'));
    const fromVisit=Boolean(visit);
    if(hosted) {
      if(!window.isSecureContext || !crypto.subtle) throw new Error(tr('Open the secure HTTPS page to create your tree.'));
      // Reuse the same browser-only candidate after interruption. The server
      // receives its digest only. Retrying can never consume a second slot.
      creatingKey ||= newOwnerKey();
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(creatingKey));
      const ownerDigest=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
      try {
        const createAtServer=()=>request({ownerDigest,...(cloud&&nickname?{nickname}:{})},'/api/trees');
        let result;
        try { result=await createAtServer(); }
        catch(e) {
          if(!cloud||e.code!=='offline')throw e;
          result=await createAtServer();
        }
        if(result.created!==true) throw error(tr('Please try creating your tree again.'),'invalid_result');
      } catch(reason) {
        if(reason.code==='offline' && !cloud) {
          // The commit might have succeeded. Verify the pending owner key
          // before asking the user to retry in this tab.
          try {
            const stored=await request({manage:creatingKey,action:'read'});
            if(!stored.owner) throw new Error();
          } catch { throw error(tr('Couldn’t check your tree. Keep this tab open and try again.'),'offline'); }
        } else {
          if(['retired_key','invalid_key'].includes(reason.code)) creatingKey='';
          throw reason;
        }
      }
      visit=code='';
      const issued=creatingKey;
      creatingKey='';
      replaceOwner(issued,fromVisit);
    } else {
      const keys=await request({},'/api/trees');
      if(!validCapability(keys.visit)||!validCapability(keys.manage)) throw error(tr('Couldn’t verify the new tree.'),'invalid_result');
      visit=keys.visit;
      replaceOwner(keys.manage,fromVisit);
    }
    return act('read');
  }
  async function discardEmpty() {
    if(!hosted || !manage) throw new Error(tr('A private manage link is required.'));
    const result=await request({action:'discardEmpty',manage,confirm:true});
    if(!result.discarded) throw new Error(tr('The tree could not be discarded.'));
    revision++;
    manage=visit=pendingManage=creatingKey='';
    location.replace(location.pathname);
  }
  // A second link opened into this tab must not inherit any previous role,
  // rendered private content or drafts from the old tree.
  window.addEventListener('hashchange',() => location.reload());
  return {act,create,discardEmpty,url,initial,offline,hosted,cloud,recoveryLink,get unlocked(){return unlocked;},isLocal,empty,preview,get sampling(){return sampling;}};
})();

const photos = (() => {
  const limit = 5*1024*1024;
  const accepted = ['image/jpeg','image/png','image/webp'];
  const pixelLimit = 16777216;
  const invalid = tr('Choose a single JPG, PNG or WebP photo.');
  async function read(file) {
    if (file.size > limit) throw new Error(tr('Choose a photo no larger than 5 MB.'));
    if (!file.size || !accepted.includes(file.type)) throw new Error(invalid);
    const bytes = new Uint8Array(await file.slice(0,32).arrayBuffer());
    const starts = (...header) => header.every((byte,index) => bytes[index]===byte);
    const ascii = (a,b) => String.fromCharCode(...bytes.slice(a,b));
    const format = starts(255,216,255) ? 'image/jpeg' :
      starts(137,80,78,71,13,10,26,10) ? 'image/png' :
      ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP' ? 'image/webp' : '';
    if (format !== file.type || (format==='image/webp' && ascii(12,16)==='VP8X' && (bytes[20]&2))) throw new Error(invalid);
    if(format==='image/png') {
      const data=new DataView(await file.arrayBuffer());
      for(let offset=8;offset+12<=data.byteLength;) {
        const chunk=data.getUint32(offset+4);
        if(chunk===0x6163544c) throw new Error(invalid); // acTL
        if(chunk===0x49454e44) break; // IEND
        offset+=12+data.getUint32(offset);
      }
    }
    const img = new Image();
    const temporary = URL.createObjectURL(file);
    try {
      img.src = temporary;
      try { await img.decode(); }
      catch { throw new Error(tr('This photo couldn’t be read. Choose another image.')); }
      if(!img.naturalWidth || !img.naturalHeight || img.naturalWidth*img.naturalHeight > pixelLimit) {
        throw new Error(tr('Choose a photo with 16 megapixels or less.'));
      }
      if(tree.cloud) {
        // Rotate via the browser decoder, then bound the upload. The edge
        // independently verifies each frame and re-encodes the raster.
        const canvas=document.createElement('canvas');
        for(const edge of [1200,900,650,420]){
          const ratio=Math.min(1,edge/Math.max(img.naturalWidth,img.naturalHeight));
          canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));
          canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
          const ctx=canvas.getContext('2d');
          ctx.imageSmoothingQuality='high';
          ctx.drawImage(img,0,0,canvas.width,canvas.height);
          let output=canvas.toDataURL('image/webp',.86);
          if(output.length>698000 && output.startsWith('data:image/png;')) {
            ctx.globalCompositeOperation='destination-over';
            ctx.fillStyle='#fffaf0';
            ctx.fillRect(0,0,canvas.width,canvas.height);
            output=canvas.toDataURL('image/jpeg',.87);
          }
          if(output.length<=698000 && /^data:image\/(?:jpeg|webp|png);base64,/.test(output)){
            canvas.width=canvas.height=1;
            return output;
          }
        }
        throw new Error(tr('Try a smaller photo.'));
      }
      if(tree.offline) {
        // Downsample and re-encode locally so the single-file version also
        // avoids keeping GPS and camera metadata in browser storage.
        const scale = Math.min(1,1440/Math.max(img.naturalWidth,img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth*scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight*scale));
        canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
        const output = canvas.toDataURL('image/webp',.86);
        if (!/^data:image\/(?:webp|png);base64,/.test(output)) throw new Error(tr('Try a different photo.'));
        return output;
      }
      // The service independently decodes, checks and re-encodes the original.
      return await new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error(tr('Couldn’t load this photo. Try another one.')));
        reader.readAsDataURL(file);
      });
    } finally {
      URL.revokeObjectURL(temporary);
    }
  }
  return {read};
})();
