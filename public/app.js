(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const stage = $('stage'), editor = $('editor'), form = $('noteForm'), reader = $('reader');
  const options = $('options'), confirmation = $('confirm');
  const visitor = () => !tree.offline && !tree.initial() && !tree.url('manage') && !state.owner && !loadError;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let state = tree.empty(), loadError = '', serial = 0, saving = false;
  let landed = false, opening = false, choosing = false, keyboard = false;
  let selected = 0, style = ornaments.ids[0], reading = null, draft = false;
  let photoValue = null, previewUrl = '', readerUrl = '', imageRevision = 0, readerRevision = 0;
  let hintTimer, refreshTimer;
  const mine = () => Number.isInteger(state.mine) ? find(state.mine) : null;
  const find = slot => state.decorations.find(item => item.slot === slot);
  const full = () => state.decorations.length >= sceneView.positions.length;
  const reduced = () => keyboard || motion.matches;
  const dialogOpen = () => Boolean(document.querySelector('dialog[open]'));
  const disconnected = error => ['not_found','invalid_link','link_mismatch','storage','owner_required'].includes(error.code);

  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    const use = document.createElementNS(svg.namespaceURI,'use');
    svg.setAttribute('class','icon');
    svg.setAttribute('aria-hidden','true');
    use.setAttribute('href','#i-'+id);
    svg.append(use);
    return svg;
  }
  function announce(text, keep = false) {
    clearTimeout(hintTimer);
    $('status').textContent = text;
    $('hint').textContent = text;
    $('hint').hidden = !text || !landed;
    if (!keep) hintTimer = setTimeout(() => { $('hint').hidden = true; }, 3600);
  }
  function announceQuietly(text) {
    clearTimeout(hintTimer);
    $('hint').hidden=true;
    $('status').textContent=text;
  }
  function show(dialog, focus) {
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    (focus || dialog.querySelector('.close'))?.focus({preventScroll:true});
    if (!reduced()) dialog.animate([
      {opacity:0,transform:'translateY(7px) scale(.975)'},
      {opacity:1,transform:'none'}
    ], {duration:235,easing:'cubic-bezier(.23,1,.32,1)'});
  }
  function setStyle(value) {
    style = value;
    for (const button of $('styles').children) button.setAttribute('aria-pressed',String(button.dataset.style===style));
    $('styleName').textContent = ornaments.name(style);
  }
  for (const id of ornaments.ids) {
    const button = document.createElement('button');
    button.type='button';
    button.dataset.style=id;
    button.title=ornaments.name(id);
    button.setAttribute('aria-label',button.title);
    const mark = document.createElement('span');
    mark.className='selected-mark';
    mark.append(icon('check'));
    button.append(ornaments.image(id),mark);
    button.onclick=()=>setStyle(id);
    $('styles').append(button);
  }
  $('random').onclick = () => {
    const other = ornaments.ids.filter(id => id !== style);
    setStyle(other[Math.floor(Math.random()*other.length)]);
  };

  function setAction(button, label, symbol) {
    button.classList.toggle('icon-action',Boolean(symbol));
    if (symbol) {
      button.setAttribute('aria-label',label);
      button.title=label;
      button.replaceChildren(icon(symbol));
    } else {
      button.removeAttribute('aria-label');
      button.removeAttribute('title');
      button.textContent=label;
    }
  }
  const labelIcon=(id,label,symbol)=>setAction($(id),label,symbol);
  for(const id of ['makeOwn','newFromOptions']) labelIcon(id,tr('Create My Own Tree'),'make');
  for(const id of ['exportTree','exportOption']) labelIcon(id,tr('Save or share your tree'),'download');
  for(const kind of ['Visit','Manage']) {
    labelIcon('copy'+kind,kind==='Visit'?tr('Copy visit link'):tr('Copy private manage link'),'copy');
    labelIcon('rotate'+kind,kind==='Visit'?tr('Replace visit link'):tr('Replace manage link'),'renew');
  }
  labelIcon('discard',tr('Discard empty tree'),'trash');
  labelIcon('removePhoto',tr('Remove photo'),'trash');
  labelIcon('remove',tr('Remove ornament'),'trash');
  labelIcon('edit',tr('Edit decoration'),'pencil');
  labelIcon('retryBranch',tr('Choose a different branch'),'hang');
  labelIcon('retryPhoto',tr('Try loading the photo again'),'renew');
  for(const btn of document.querySelectorAll('.close')) btn.title=btn.getAttribute('aria-label');
  let side=0,turning=false;
  const sideOf=slot=>Math.floor(slot/12);
  const sideFull=value=>state.decorations.filter(item=>sideOf(item.slot)===value).length>=12;
  async function rotateTo(next,direction=1){
    if(!landed||turning||saving||exporting||next===side||dialogOpen()||tree.initial()||loadError)return;
    turning=true;
    const start=side*Math.PI,stop=start+direction*Math.PI;
    stage.classList.add('turning');
    $('spots').inert=true;
    $('actions').setAttribute('aria-busy','true');
    paint();
    const fallback=[...$('spots').querySelectorAll('.occupied')].map(el=>[el,Number(el.dataset.slot)]);
    function frame(angle){
      ornaments.turn(angle);
      if(!document.body.classList.contains('webgl-pendants')){
        for(const [button,index] of fallback){
          const p=sceneView.orbit(index,angle);
          button.style.left=p.u*100+'%';
          button.style.top='calc('+(p.v*100)+'% + 7cqw)';
          button.style.opacity=p.opacity;
          button.style.transform='translate(-50%,-50%) scale('+p.scale+')';
        }
      }
    }
    try{
      if(!reduced()&&!document.hidden){
        const begin=performance.now();
        await new Promise(done=>{
          function step(now){
            const f=Math.max(0,Math.min(1,(now-begin)/820));
            const eased=f*f*f*(10+f*(6*f-15));
            frame(start+(stop-start)*eased);
            if(f<1&&!document.hidden)requestAnimationFrame(step);else done();
          }
          requestAnimationFrame(step);
        });
      }
      side=next;
      frame(side*Math.PI);
    }finally{
      turning=false;
      $('spots').inert=false;
      $('actions').removeAttribute('aria-busy');
      stage.classList.remove('turning');
      paint();
    }
    announceQuietly(side?tr('Back of the tree'):tr('Front of the tree'));
    if(choosing&&keyboard)$('spots').querySelector('.spot:not(.occupied)')?.focus({preventScroll:true});
  }
  $('turn').onclick=()=>rotateTo(1-side);
  let swipe=null;
  $('painting').addEventListener('pointerdown',e=>{
    if(!e.isPrimary||!landed||turning||e.button!==0){swipe=null;return;}
    swipe={id:e.pointerId,x:e.clientX,y:e.clientY};
  });
  window.addEventListener('pointercancel',()=>{swipe=null;});
  window.addEventListener('pointerup',e=>{
    if(!swipe||swipe.id!==e.pointerId)return;
    const dx=e.clientX-swipe.x,dy=e.clientY-swipe.y;
    swipe=null;
    if(Math.abs(dx)>48&&Math.abs(dx)>Math.abs(dy)*1.7)rotateTo(1-side,dx>0?1:-1);
  });
  function mainAction() {
    if (loadError) return [tr('Try again'),'renew'];
    if (tree.sampling) return [tr('Back to my tree'),'back'];
    if (tree.initial()) return [tree.hosted?tr('Create My Own Tree'):tr('Create a tree'),'make'];
    if (mine()) return [mine().hidden?tr('Read your hidden note'):tr('Read your note'),'note'];
    if (state.mine === 'removed') return [tr('Tree information'),'lock'];
    if (full()) return [tr('Tree is full'),'fir'];
    return choosing ? [tr('Cancel'),'cross'] : [tr('Hang a decoration'),'hang'];
  }
  function paint() {
    const previous = document.activeElement?.dataset?.slot;
    $('previewLabel').hidden=!tree.sampling || !landed;
    const nickname=state.treeName||'';
    $('treeTitle').hidden=!landed||!nickname||Boolean(loadError);
    $('treeTitle').classList.toggle('long',nickname.length>13);
    $('treePossessive').textContent=nickname?nickname+(treeLocale.chinese?'的':'’s'):'';
    $('spots').replaceChildren();
    if (full() || mine() || state.mine==='removed') choosing = false;
    $('makeOwn').hidden=!landed || !visitor() || choosing || draft;
    $('exportTree').hidden=!landed || tree.initial() || choosing || Boolean(loadError);
    $('turn').hidden=!landed||tree.initial()||Boolean(loadError);
    $('turn').setAttribute('aria-pressed',String(Boolean(side)));
    $('turn').title=side?tr('Turn to the front'):tr('Turn to the back');
    $('turn').setAttribute('aria-label',$('turn').title);
    sceneView.positions.forEach(([x,y], slot) => {
      if(!turning&&sideOf(slot)!==side)return;
      const note = find(slot);
      if (note?.hidden || (!note && (!choosing||turning))) return;
      const button = document.createElement('button');
      button.className = note ? 'spot occupied' : 'spot';
      button.dataset.slot = String(slot);
      button.style.left = (x*100)+'%';
      button.style.top = 'calc('+(y*100)+'% + 7cqw)';
      if (note) {
        const label = note.mine ? tr('Read your note') :
          note.message === undefined ? tr('Private note for the tree owner') : tr('Read a note');
        button.setAttribute('aria-label',label + ' · ' + ornaments.name(note.style) + (treeLocale.chinese?' · 树枝 ':' · branch ') + (slot+1));
        button.append(ornaments.fallback(note.style));
        button.onclick = () => openNote(slot);
      } else {
        button.setAttribute('aria-label',tr('Choose branch ')+(slot+1));
        const loop = document.createElement('span');
        loop.className='loop';
        loop.append(icon('plus'));
        button.append(loop);
        button.onclick = () => compose(slot);
      }
      $('spots').append(button);
    });
    setAction($('decorate'),...mainAction());
    $('more').setAttribute('aria-label',state.owner ? tr('Manage tree and links') : tree.initial() ? tr('About shared trees') : tr('Tree options'));
    $('more').title=$('more').getAttribute('aria-label');
    if (previous !== undefined && landed && !dialogOpen()) {
      ($('spots').querySelector('[data-slot="'+previous+'"]') || $('decorate')).focus({preventScroll:true});
    }
  }
  function update(snapshot) {
    const changed = JSON.stringify(state) !== JSON.stringify(snapshot) || loadError;
    loadError = '';
    state = snapshot;
    if (!changed) return;
    paint();
    return ornaments.display(state.decorations);
  }
  function lockOut(error) {
    serial++;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    loadError = error.message;
    state = tree.empty();
    choosing = false;
    reading = null;
    draft = false;
    form.reset();
    clearUpload();
    $('manageLink').value = '';
    $('visitLink').value = '';
    paint();
    ornaments.display([]);
    announce(loadError, true);
  }
  async function refresh({quiet=false,force=false} = {}) {
    if (saving || turning || (!force && dialogOpen() && !reader.open)) return false;
    const request = ++serial;
    const prior = reading && JSON.stringify(reading);
    try {
      const result = await tree.act('read');
      if (serial!==request) return false;
      await update(result);
      if (reader.open && reading && prior !== JSON.stringify(find(reading.slot))) {
        if (confirmation.open) confirmation.close();
        reader.close();
        announce(tr('This ornament changed. Open it again to see the latest version.'));
      }
      return true;
    } catch(error) {
      if (serial !== request) return false;
      if (disconnected(error) || (!quiet && (!landed || loadError))) lockOut(error);
      else if (!quiet) {
        // Keep the selected style, words and photo when checking for a free
        // branch on an intermittent connection. Revoked links still clear.
        if (editor.open) $('editorError').textContent=error.message;
        else if (reader.open) $('readerError').textContent=error.message;
        else announce(error.message);
      }
      return false;
    }
  }

  // Animate the gold pull as one piece, then part the fabric and move the
  // real camera. Saved ornaments share the camera and ride their own twigs.
  function openCurtains() {
    if (opening || landed) return;
    opening = true;
    $('open').hidden=true;
    stage.classList.add('opening');
    const left = stage.querySelector('.left'), right = stage.querySelector('.right');
    const latch = stage.querySelector('.latch'), valance = stage.querySelector('.valance');
    const start=performance.now();
    const clamp=value=>Math.max(0,Math.min(1,value));
    const smooth=t=>t*t*(3-2*t);
    const instant=reduced();
    function frame(now) {
      const elapsed = instant || motion.matches ? 1600 : now-start;
      const pull=clamp(elapsed/210);
      const fabric=smooth(clamp((elapsed-95)/1200));
      const zoom=smooth(clamp((elapsed-315)/1130));
      latch.style.transform='translateY('+(Math.sin(pull*Math.PI)*.95)+'%)';
      latch.style.opacity=String(1-smooth(pull));
      const part=.72*zoom+.28*fabric;
      const angle=Math.sin(part*Math.PI)*3.5;
      const canopy=smooth(clamp((elapsed-575)/620));
      valance.style.transform='translateY('+(-14*canopy)+'%)';
      const hemOffset = 4.5*(1-smooth(clamp((elapsed-80)/400)));
      left.style.transform='translate('+(-102*part)+'%, '+hemOffset+'%) rotate('+angle+'deg)';
      right.style.transform='translate('+(102*part)+'%, '+hemOffset+'%) rotate('+(-angle)+'deg)';
      sceneView.draw(zoom);
      if (zoom<1) { requestAnimationFrame(frame); return; }
      landed=true;
      opening=false;
      stage.classList.remove('opening');
      $('curtains').hidden=true;
      $('actions').hidden=false;
      $('spots').hidden=false;
      paint();
      $('decorate').focus({preventScroll:true});
      if (tree.initial()&&location.hash==='#new'){
        history.replaceState(null,'',location.pathname);
        showOptions();
      }else if (loadError) announce(loadError,true);
      else if (state.mine==='removed') announce(tr('Your decoration was removed. You can still read the tree.'));
      else if (full() && !mine()) $('status').textContent=tr('Every branch is taken. Tap an ornament to open it.');
    }
    requestAnimationFrame(frame);
  }
  $('open').onclick=openCurtains;
  $('replay').onclick=()=>{
    if (!landed||turning) return;
    landed=false;
    choosing=false;
    announce('');
    $('previewLabel').hidden=true;
    $('treeTitle').hidden=true;
    $('makeOwn').hidden=true;
    $('exportTree').hidden=true;
    $('actions').hidden=true;
    $('spots').hidden=true;
    for(const element of stage.querySelectorAll('.panel,.latch,.valance')) element.removeAttribute('style');
    $('curtains').hidden=false;
    $('open').hidden=false;
    sceneView.draw(0);
    $('open').focus({preventScroll:true});
  };
  async function choose(keep) {
    const from=side;
    if(sideFull(side)&&!full())await rotateTo(1-side);
    choosing=true;
    paint();
    if (keep) announce(tr('Your draft is safe. Pick another branch.'),true);
    else if(from!==side)announce(side?tr('The front is full. Choose a branch on the back.'):tr('The back is full. Choose a branch on the front.'));
    else announceQuietly(tr('Choose a branch marked +'));
    if (keyboard) $('spots').querySelector('.spot:not(.occupied)')?.focus({preventScroll:true});
  }
  async function togglePreview() {
    if (!tree.offline || saving) return;
    if (options.open) options.close();
    choosing=false;
    tree.preview(!tree.sampling);
    if (await refresh({force:true})) {
      paint();
      announce('');
      $('decorate').focus({preventScroll:true});
    }
  }
  $('showcase').onclick=togglePreview;
  $('decorate').onclick=async()=>{
    if (!landed || saving || turning) return;
    if (choosing) {
      choosing=false;
      paint();
      announce('');
      return;
    }
    if (loadError) {
      $('decorate').disabled=true;
      if (await refresh({force:true})) { paint(); announce(tr('Tree updated.')); }
      $('decorate').disabled=false;
      return;
    }
    if(tree.sampling) return togglePreview();
    if (tree.initial() || state.mine==='removed') return showOptions();
    if (mine()) return openNote(state.mine);
    if (!tree.offline && !(await refresh())) return;
    if (mine()) return openNote(state.mine);
    if (full()) return announce(tr('All 24 spots are taken. You can still read the notes.'));
    choose(draft);
  };
  document.addEventListener('keydown', event => {
    keyboard=true;
    if(['ArrowLeft','ArrowRight'].includes(event.key)&&!event.metaKey&&!event.altKey&&!event.ctrlKey&&landed&&!dialogOpen()&&!tree.initial()){
      event.preventDefault();
      rotateTo(1-side,event.key==='ArrowRight'?1:-1);return;
    }
    if (event.key === 'Escape' && choosing && !dialogOpen()) {
      choosing=false; paint(); announce(''); $('decorate').focus({preventScroll:true});
    }
  }, true);
  document.addEventListener('pointerdown',()=>{keyboard=false;},true);
  for (const button of document.querySelectorAll('.close')) {
    button.onclick=()=>{ if(!saving) button.closest('dialog').close(); };
  }
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  }

  function clearUpload() {
    imageRevision++;
    if(previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl='';
    photoValue=null;
    $('photoFile').value='';
    $('thumbnail').removeAttribute('src');
    $('thumbnail').hidden=true;
    $('photoError').textContent='';
    $('save').disabled=false;
  }
  function uploadControls() {
    const enabled = state.photosAllowed;
    const attached = Boolean(photoValue);
    $('addPhoto').hidden=!enabled;
    $('removePhoto').hidden=!attached || (!enabled && photoValue==='keep');
    labelIcon('addPhoto',attached?tr('Change photo'):tr('Add a photo'),'photo');
    $('uploadGuide').hidden=attached && enabled;
    $('uploadGuide').textContent=enabled ? tr('JPG, PNG, WebP · 5 MB') :
      attached ? tr('Existing photo kept. New uploads are off.') : tr('The owner has turned off photo uploads.');
    $('thumbnail').hidden=!attached || !$('thumbnail').hasAttribute('src');
  }
  async function existingPhoto(slot) {
    const generation=++imageRevision;
    try {
      const blob = await tree.act('photo',{slot});
      if (generation!==imageRevision || photoValue!=='keep') return;
      previewUrl=URL.createObjectURL(blob);
      $('thumbnail').src=previewUrl;
      uploadControls();
    } catch {
      if(generation===imageRevision) $('photoError').textContent=tr('The preview is unavailable. Your photo will be kept.');
    }
  }
  function compose(slot) {
    if(turning)return;
    const existing = mine();
    if (find(slot) && existing?.slot!==slot) { choose(draft); return; }
    selected=slot;
    if (existing || !draft) {
      clearUpload();
      setStyle(existing?.style || ornaments.ids[0]);
      form.elements.message.value=existing?.message || '';
      form.elements.signature.value=existing?.signature || '';
      form.elements.audience.value=existing?.audience || 'everyone';
      if (existing?.photo) {
        photoValue='keep';
        existingPhoto(slot);
      }
    }
    draft=!existing;
    $('audienceRow').hidden=tree.offline;
    $('editorTitle').textContent=existing?tr('Edit your ornament'):tr('Choose an ornament');
    labelIcon('save',existing?tr('Save changes'):tr('Hang on this branch'),'check');
    $('save').disabled=false;
    $('retryBranch').hidden=true;
    $('editorError').textContent='';
    $('photoError').textContent='';
    const visibilityHint=()=>{
      const hint=$('audienceHint');
      hint.hidden=!existing?.hidden && form.elements.audience.value!=='owner';
      hint.textContent=existing?.hidden?tr('Hidden by the owner.'):tr('The ornament stays visible.');
    };
    form.elements.audience.onchange=visibilityHint;
    visibilityHint();
    uploadControls();
    show(editor, $('styles').querySelector('[aria-pressed=true]'));
  }
  $('addPhoto').onclick=()=>{ $('photoFile').value=''; $('photoFile').click(); };
  $('photoFile').onchange=async event=>{
    const file=event.target.files[0];
    if(!file) return;
    const version=++imageRevision;
    $('photoError').textContent='';
    $('save').disabled=true;
    try {
      const result=await photos.read(file);
      if(version!==imageRevision) return;
      if(previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl='';
      photoValue=result;
      $('thumbnail').src=result;
      uploadControls();
    } catch(error) {
      if(version===imageRevision) $('photoError').textContent=error.message;
    } finally {
      if(version===imageRevision) $('save').disabled=false;
    }
  };
  $('removePhoto').onclick=()=>{
    clearUpload();
    if (!state.photosAllowed && mine()?.photo) { photoValue='keep'; existingPhoto(selected); }
    uploadControls();
  };
  editor.addEventListener('close',()=>{
    if (!draft) clearUpload();
    if (landed && !dialogOpen() && !choosing) $('decorate').focus({preventScroll:true});
  });
  $('retryBranch').onclick=async()=>{
    if (!(await refresh({force:true}))) return;
    if (full()) {
      $('editorError').textContent=tr('The tree is full. Your draft is still here while this page is open.');
      return;
    }
    draft=true;
    editor.close();
    choose(true);
  };

  function busy(dialog,flag) {
    saving=flag;
    if(flag) serial++;
    dialog.setAttribute('aria-busy',String(flag));
    for (const control of dialog.querySelectorAll('button,input,select,textarea')) {
      if(flag) {
        if(!control.disabled) { control.dataset.busy=''; control.disabled=true; }
      } else if(control.hasAttribute('data-busy')) {
        control.disabled=false;
        delete control.dataset.busy;
      }
    }
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if (saving || $('save').disabled) return;
    const message=form.elements.message.value.trim();
    if (!message) { $('editorError').textContent=tr('Write a note before hanging it.'); form.elements.message.focus(); return; }
    const payload = {
      slot:selected,style,message,signature:form.elements.signature.value.trim(),
      audience:form.elements.audience.value,photo:photoValue
    };
    const editing=Boolean(mine());
    const label=$('save').getAttribute('aria-label');
    labelIcon('save',tr('Saving…'),'check');
    $('editorError').textContent='';
    busy(editor,true);
    try {
      const result=await tree.act('save',payload);
      draft=false; choosing=false;
      await update(result);
      editor.close();
      paint();
      announceQuietly(editing?tr('Changes saved.'): tr('Your ornament is on the tree.'));
      $('decorate').focus({preventScroll:true});
      if (!reduced() && !mine()?.hidden) ornaments.swing(selected);
    } catch(error) {
      if (disconnected(error)) { lockOut(error); return; }
      $('editorError').textContent=error.message;
      if (error.code==='slot_taken') {
        $('retryBranch').hidden=false;
        $('editorError').textContent=tr('Someone just took this branch. Choose another one to keep your draft.');
      }
      if (error.code==='photos_disabled') {
        state.photosAllowed=false;
        uploadControls();
        $('editorError').textContent=tr('The owner turned photos off. Remove the new photo to save your note.');
      }
      if (['contribution_removed','contribution_exists'].includes(error.code)) {
        draft=false;
        editor.close();
        const latest=await tree.act('read').catch(()=>null);
        if(latest) await update(latest);
        announce(error.message,true);
      }
    } finally {
      busy(editor,false);
      labelIcon('save',label,'check');
    }
  };

  async function loadPhoto(slot) {
    const marker=++readerRevision;
    $('photo').hidden=true;
    $('photoState').textContent=tr('Opening photo…');
    $('retryPhoto').hidden=true;
    try {
      const blob = await tree.act('photo',{slot});
      if (marker!==readerRevision || !reader.open) return;
      if (readerUrl) URL.revokeObjectURL(readerUrl);
      readerUrl=URL.createObjectURL(blob);
      $('photo').src=readerUrl;
      await $('photo').decode();
      if(marker!==readerRevision) return;
      $('photo').hidden=false;
      $('photoState').textContent='';
    } catch {
      if(marker!==readerRevision) return;
      $('photoState').textContent=tr('This photo is unavailable.');
      $('retryPhoto').hidden=false;
    }
  }
  async function openNote(slot) {
    if(saving||turning) return;
    if(sideOf(slot)!==side)await rotateTo(sideOf(slot));
    if(!tree.offline && !await refresh({force:true})) return;
    const note=find(slot);
    if (!note || (note.hidden && !state.owner && !note.mine)) {
      announce(tr('This ornament is no longer visible.'));
      return;
    }
    reading=note;
    const locked=note.message===undefined;
    $('keepsake').replaceChildren(ornaments.image(note.style));
    $('readerTitle').textContent=tree.sampling?tr('A sample note'):locked?tr('A private note'):tr('A Christmas note');
    $('words').textContent=locked?tr('Only the sender and tree owner can open this note.'):note.message;
    $('signed').hidden=locked;
    $('signed').textContent=locked?'':'— '+(note.signature || tr('Anonymous'));
    $('visibility').textContent=[note.hidden?tr('Hidden by the owner'):'', !tree.offline && note.audience==='owner'?tr('Private to the sender and owner'):''].filter(Boolean).join(' · ');
    $('visibility').hidden=!$('visibility').textContent;
    $('photoView').hidden=!note.photo;
    $('edit').hidden=!note.mine;
    $('moderate').hidden=!state.owner;
    labelIcon('hide',note.hidden?tr('Restore'):tr('Hide'),note.hidden?'eye':'blind');
    $('readerError').textContent='';
    show(reader);
    if (note.photo) loadPhoto(slot);
  }
  reader.addEventListener('close',()=>{
    readerRevision++;
    if(readerUrl) URL.revokeObjectURL(readerUrl);
    readerUrl='';
    $('photo').removeAttribute('src');
    $('photo').hidden=true;
    $('words').textContent='';
    $('signed').textContent='';
    $('visibility').textContent='';
    reading=null;
  });
  $('retryPhoto').onclick=()=>{if(reading) loadPhoto(reading.slot);};
  $('edit').onclick=()=>{
    if(!reading?.mine) return;
    const slot=reading.slot;
    reader.close();
    compose(slot);
  };
  async function moderate(action,slot,entry) {
    busy(reader,true);
    try {
      const result=await tree.act(action,{slot,entry});
      await update(result);
      reader.close();
      announce(action==='remove'?tr('Ornament removed. The branch is free.'):action==='hide'?tr('Ornament hidden. Restore it in tree settings.'):tr('Ornament restored with its original audience.'));
      $('decorate').focus({preventScroll:true});
    } finally { busy(reader,false); }
  }
  $('hide').onclick=async()=>{
    if(!reading || saving) return;
    try { await moderate(reading.hidden?'restore':'hide',reading.slot,reading.entry); }
    catch(error) {
      if(disconnected(error)) return lockOut(error);
      $('readerError').textContent=error.message;
    }
  };
  function confirmAction(title,explanation,buttonLabel,callback) {
    $('confirmTitle').textContent=title;
    $('confirmBody').textContent=explanation;
    labelIcon('proceed',buttonLabel,/Remove|Discard|删除|摘下/.test(buttonLabel)?'trash':'check');
    $('confirmError').textContent='';
    $('proceed').onclick=async()=>{
      if(saving) return;
      busy(confirmation,true);
      try { await callback(); confirmation.close(); }
      catch(error) {
        if(disconnected(error)) return lockOut(error);
        $('confirmError').textContent=error.message;
      } finally { busy(confirmation,false); }
    };
    show(confirmation,$('cancelConfirm'));
  }
  $('cancelConfirm').onclick=()=>confirmation.close();
  $('remove').onclick=()=>{
    if(!reading || saving) return;
    const {slot,entry}=reading;
    confirmAction(tr('Remove this ornament?'), tr('The note and photo will be deleted. This frees the branch, but the sender can’t hang another ornament from this browser. This can’t be undone.'), tr('Remove permanently'), ()=>moderate('remove',slot,entry));
  };

  for (const id of ['drop','bauble','bell']) {
    const hanger=document.createElement('span');
    hanger.append(ornaments.image(id));
    $('startArt').append(hanger);
  }
  let showingRecovery=false, keyRequest=0;
  function resetOwnerLink(){
    keyRequest++;
    showingRecovery=false;
    const paired=tree.unlocked&&state.owner;
    $('ownerHeading').textContent=paired?tr('Manage link'):tr('Private link');
    $('ownerGuide').textContent=paired?tr('This browser is unlocked. Save the key for other devices.'):tr('Save this for yourself. It grants full access.');
    $('manageLink').type='text';
    $('manageLink').value=state.owner?(paired?tree.url('manage'):'••••••••••••••••••••'):'';
    labelIcon('revealManage',paired?tr('Show private recovery link'):tr('Show link'),paired?'ownerkey':'eye');
    labelIcon('copyManage',paired?tr('Copy manage link'):tr('Copy private manage link'),'copy');
    labelIcon('rotateManage',paired?tr('Replace private recovery link'):tr('Replace manage link'),'renew');
    requestAnimationFrame(()=>{
      for(const field of [$('visitLink'),$('manageLink')])field.scrollLeft=field.scrollWidth;
    });
  }
  function fillOptions(startNew=false,ready=false) {
    const initial=tree.initial() || (startNew && visitor());
    const active=!tree.offline && !initial && !loadError;
    options.classList.toggle('making',initial);
    options.classList.toggle('ready',ready);
    $('localeSwitch').hidden=Boolean(draft||choosing);
    $('startArt').hidden=!initial;
    $('nameLine').hidden=!tree.cloud||(!initial&&!state.owner)||ready;
    $('nickname').value=initial?'':state.treeName||'';
    $('saveName').hidden=true;
    $('newTreeInfo').hidden=!initial;
    $('newFromOptions').hidden=!active || !visitor() || draft || choosing;
    $('siteLimit').hidden=!tree.hosted;
    $('exportOption').hidden=initial || Boolean(loadError);
    $('discard').hidden=!state.owner || !state.canDiscard || ready;
    $('photoSettings').hidden=ready;
    // Keep Tab order and reading order aligned with the two links on screen.
    if(ready) $('visitOptions').before($('ownerOptions'));
    else $('ownerOptions').before($('visitOptions'));
    $('rotateManage').hidden=ready;
    $('invitation').hidden=!active;
    $('offlineOptions').hidden=!tree.offline;
    setAction($('showcase'),tree.sampling?tr('Back to my tree'):tr('See all eight ornaments'),tree.sampling?'back':'fir');
    $('create').hidden=!initial;
    labelIcon('create',tree.hosted || startNew?tr('Create My Own Tree'):tr('Create a tree'),'check');
    $('done').hidden=initial || tree.sampling;
    $('optionsTitle').textContent=ready?tr('Your tree is ready'):tree.offline?tr('On this device'):
      initial?tr('A tree of your own?'):state.owner?tr('Your tree'):tr('Tree options');
    $('optionsIntro').textContent=tree.sampling?tr('Sample tree'):tree.offline?tr('This copy saves your ornament in this browser.'):
      loadError?loadError:state.mine==='removed'?tr('Your ornament was removed.'):'';
    $('optionsIntro').hidden=!$('optionsIntro').textContent;
    $('localWarning').hidden=tree.hosted || !tree.isLocal;
    $('visitLink').value=active?tree.url('visit'):'';
    $('ownerOptions').hidden=!state.owner;
    $('rotateVisit').hidden=!state.owner || ready;
    resetOwnerLink();
    $('allowPhotos').checked=state.photosAllowed;
    $('hiddenItems').replaceChildren();
    if(state.owner) {
      for (const item of state.decorations.filter(note=>note.hidden)) {
        const button=document.createElement('button');
        button.setAttribute('aria-label',tr('Open hidden ')+ornaments.name(item.style)+(treeLocale.chinese?' · 树枝 ':' on branch ')+(item.slot+1));
        button.title=button.getAttribute('aria-label');
        button.append(ornaments.image(item.style));
        button.onclick=()=>{ options.close(); openNote(item.slot); };
        $('hiddenItems').append(button);
      }
    }
    $('hiddenList').hidden=!$('hiddenItems').children.length;
  }
  function showOptions(startNew=false) {
    $('optionsStatus').classList.remove('sr');
    $('optionsStatus').textContent='';
    $('optionsError').textContent='';
    fillOptions(startNew);
    show(options, !$('create').hidden?$('create'):undefined);
  }
  function startOwnTree() {
    if(!visitor() || saving || draft || choosing) return;
    showOptions(true);
  }
  $('makeOwn').onclick=startOwnTree;
  $('newFromOptions').onclick=startOwnTree;
  const card=$('exportCard'),preview=$('cardPreview');
  let exporting=false, cardRequest=0, imageURL='', savedFile=false, shareURL='';
  for(const id of ['exportTree','exportOption'])$(id).setAttribute('aria-haspopup','dialog');
  labelIcon('savePng',tr('Export your tree as PNG'),'download');
  labelIcon('cardRetry',tr('Try again'),'renew');
  labelIcon('shareVisit',tr('Share visit link'),'sendvisit');
  function guestAddress(){
    // Never share the address bar. It can contain a private recovery key.
    const value=tree.url('visit');
    if(!value||tree.offline||loadError)return '';
    const url=new URL(value);
    if(url.origin!==location.origin || url.pathname!==location.pathname ||
       !/^#visit=(?:[A-Za-z0-9]{6}|[A-Za-z0-9_-]{43})$/.test(url.hash))return '';
    return url.origin+url.pathname+url.hash;
  }
  function releasePreview(){
    if(imageURL){
      const old=imageURL;
      // WebKit may still be consuming the download after closing the dialog.
      if(savedFile)setTimeout(()=>URL.revokeObjectURL(old),60000);
      else URL.revokeObjectURL(old);
    }
    preview.hidden=true;
    preview.removeAttribute('src');
    imageURL='';savedFile=false;
  }
  function feedback(button,normal){
    clearTimeout(button.exportTimer);
    button.replaceChildren(icon('check'));
    button.exportTimer=setTimeout(()=>button.replaceChildren(icon(normal)),1650);
  }
  function cardShape(){
    const faces=new Set(state.decorations.filter(o=>!o.hidden).map(o=>sideOf(o.slot)));
    card.classList.toggle('wide-image',faces.size>1);
  }
  async function openCard(){
    if(saving||exporting||turning||tree.initial()||loadError||!landed)return;
    const request=++cardRequest;
    const marker=location.href;
    const current=()=>request===cardRequest&&card.open&&location.href===marker&&!loadError;
    exporting=true;
    releasePreview();
    if(options.open&&state.owner&&showingRecovery)resetOwnerLink();
    shareURL='';
    $('cardLink').hidden=true;$('cardLink').value='';
    $('cardError').textContent='';
    $('cardStatus').textContent=tr('Preparing your picture…');
    $('cardFir').hidden=false;
    $('cardRetry').hidden=true;
    $('cardFrame').setAttribute('aria-busy','true');
    $('savePng').disabled=true;
    $('shareVisit').hidden=tree.offline;
    $('shareVisit').disabled=true;
    $('cardMake').hidden=tree.offline||draft||choosing;
    labelIcon('cardMake',state.owner?tr('Create a tree in a new tab'):tr('Create My Own Tree'),'make');
    cardShape();
    show(card);
    let refreshed=tree.offline;
    try{
      if(!tree.offline)refreshed=await refresh({force:true});
      if(!current())return;
      if(!refreshed)throw new Error();
      cardShape();
      shareURL=guestAddress();
      $('shareVisit').disabled=!shareURL;
      // The exact same stripped PNG is previewed and saved. Only the
      // visible decoration type and branch number enter the renderer.
      const picture=await ornaments.png(state.decorations.filter(o=>!o.hidden).map(({slot,style})=>({slot,style})));
      if(!current())return;
      imageURL=URL.createObjectURL(picture);
      preview.src=imageURL;
      await preview.decode();
      if(!current())return;
      preview.hidden=false;
      $('cardFir').hidden=true;
      $('savePng').disabled=false;
      $('cardStatus').textContent='';
      if(keyboard&&document.activeElement===card.querySelector('.close'))$('savePng').focus({preventScroll:true});
    }catch{
      if(!current())return;
      releasePreview();
      $('cardFir').hidden=true;
      $('cardRetry').hidden=false;
      $('cardStatus').textContent='';
      $('cardError').textContent=refreshed?tr('Couldn’t save the picture. Please try again.'):tr('Couldn’t refresh this tree.');
    }finally{
      if(request===cardRequest){
        exporting=false;
        $('cardFrame').setAttribute('aria-busy','false');
      }
    }
  }
  $('savePng').onclick=()=>{
    if(!imageURL||!card.open||preview.hidden)return;
    const a=document.createElement('a');
    a.href=imageURL;
    a.download='Christmas-Tree.png';
    a.rel='noopener noreferrer';
    card.append(a);
    savedFile=true;
    a.click();
    a.remove();
    feedback($('savePng'),'download');
    $('cardStatus').textContent=tr('Tree exported as PNG.');
  };
  $('shareVisit').onclick=async()=>{
    const url=shareURL,request=cardRequest;
    if(!card.open||!url||url!==guestAddress())return;
    const valid=()=>card.open&&request===cardRequest&&url===shareURL;
    $('cardLink').hidden=true;
    $('shareVisit').disabled=true;
    try{
      if(typeof navigator.share==='function'){
        try{
          await navigator.share({title:tr('Christmas Tree'),url});
          if(valid())feedback($('shareVisit'),'sendvisit');
          return;
        }catch(error){
          if(error.name==='AbortError'||!valid())return;
        }
      }
      await navigator.clipboard.writeText(url);
      if(valid()){
        feedback($('shareVisit'),'sendvisit');
        $('cardStatus').textContent=tr('Visit link copied.');
      }
    }catch{
      if(!valid())return;
      const manual=$('cardLink');
      manual.hidden=false;manual.value=url;
      manual.focus();manual.select();manual.setSelectionRange(0,url.length);
      $('cardStatus').textContent=tr('Select and copy the visit link.');
    }finally{
      if(valid())$('shareVisit').disabled=false;
    }
  };
  $('cardLink').onclick=()=>$('cardLink').select();
  $('cardMake').onclick=event=>{
    if(state.owner)return; // Open the clean creator in a separate, isolated tab.
    event.preventDefault();
    if(!visitor()||draft||choosing)return;
    card.close();
    startOwnTree();
  };
  card.addEventListener('click',event=>{
    if(event.target!==card)return;
    const b=card.getBoundingClientRect();
    if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)card.close();
  });
  card.addEventListener('close',()=>{
    if(card.open)return;
    ++cardRequest;
    exporting=false;
    shareURL='';
    $('cardLink').value='';
    $('cardLink').hidden=true;
    releasePreview();
    for(const [id,symbol] of [['shareVisit','sendvisit'],['savePng','download']]){
      clearTimeout($(id).exportTimer);
      $(id).replaceChildren(icon(symbol));
    }
  });
  $('cardRetry').onclick=openCard;
  $('exportOption').onclick=openCard;
  $('exportTree').onclick=openCard;
  $('more').onclick=async()=>{
    if(saving) return;
    if (!tree.initial() && !tree.offline && !await refresh({force:true})) return;
    showOptions();
  };
  $('done').onclick=()=>options.close();
  options.addEventListener('close',()=>{
    keyRequest++;
    showingRecovery=false;
    $('nickname').value='';
    $('manageLink').value='';
    $('visitLink').value='';
    $('hiddenItems').replaceChildren();
  });
  $('revealManage').onclick=async()=>{
    if(!state.owner||saving) return;
    if(tree.unlocked){
      if(showingRecovery){resetOwnerLink();return;}
      const current=++keyRequest;
      try{
        const privateLink=await tree.recoveryLink();
        if(current!==keyRequest||!options.open||!state.owner)return;
        showingRecovery=true;
        $('manageLink').value=privateLink;
        $('ownerHeading').textContent=tr('Private key');
        $('ownerGuide').textContent=tr('Save privately. This link unlocks other devices.');
        labelIcon('revealManage',tr('Hide private recovery link'),'blind');
        labelIcon('copyManage',tr('Copy private recovery link'),'copy');
      }catch(error){if(current===keyRequest)$('optionsError').textContent=error.message;}
      return;
    }
    const reveal=$('revealManage').getAttribute('aria-label')===tr('Show link');
    $('manageLink').value=reveal?tree.url('manage'):'••••••••••••••••••••';
    labelIcon('revealManage',reveal?tr('Conceal link'):tr('Show link'),reveal?'blind':'eye');
  };
  async function copyLink(kind) {
    if (kind==='manage' && !state.owner) return;
    const value=kind==='manage'&&showingRecovery?$('manageLink').value:tree.url(kind);
    if(!value) return;
    const owner=kind==='manage';
    try {
      await navigator.clipboard.writeText(value);
      const button=owner?$('copyManage'):$('copyVisit');
      clearTimeout(button.copyTimer);
      const label=button.getAttribute('aria-label')||tr('Copy link');
      setAction(button,tr('Copied'),'check');
      button.copyTimer=setTimeout(()=>setAction(button,label,'copy'),1800);
      $('optionsStatus').classList.add('sr');
      $('optionsStatus').textContent=owner?(tree.unlocked&&!showingRecovery?tr('Manage link copied.'):tr('Private link copied. Keep it somewhere safe.')):tr('Visit link copied.');
    } catch {
      const field=$(kind+'Link');
      field.value=value;
      if(owner&&!tree.unlocked) labelIcon('revealManage',tr('Conceal link'),'blind');
      $('optionsStatus').classList.remove('sr');
      field.focus();
      field.select();
      $('optionsStatus').textContent=tr('Select Copy to save the highlighted link.');
    }
  }
  $('copyVisit').onclick=()=>copyLink('visit');
  $('copyManage').onclick=()=>copyLink('manage');
  $('nickname').oninput=()=>{
    $('saveName').hidden=!state.owner||$('nickname').value.trim()===(state.treeName||'');
  };
  $('nickname').onkeydown=event=>{
    if(event.key!=='Enter'||event.isComposing)return;
    event.preventDefault();
    const button=state.owner?$('saveName'):$('create');
    if(!button.hidden)button.click();
  };
  $('saveName').onclick=async()=>{
    if(!state.owner||saving||!tree.cloud)return;
    busy(options,true);
    $('optionsError').textContent='';
    try{
      await update(await tree.act('rename',{nickname:$('nickname').value}));
      fillOptions();
    }catch(error){
      if(disconnected(error))lockOut(error);
      else $('optionsError').textContent=error.message;
    }finally{busy(options,false);}
  };
  $('create').onclick=async()=>{
    if(saving || exporting || $('create').hidden || (!tree.initial() && !visitor())) return;
    busy(options,true);
    $('optionsError').textContent='';
    try {
      labelIcon('create',tr('Creating your tree…'),'check');
      const result=await tree.create($('nickname').value.trim());
      if(side){side=0;ornaments.turn(0);}
      clearUpload();
      form.reset();
      choosing=draft=false;
      announce('');
      await update(result);
      paint();
      fillOptions(false,true);
      options.scrollTop=0;
      $('optionsTitle').focus({preventScroll:true});
    } catch(error) {
      if(tree.url('manage')) {
        // Preserve the issued owner link if its first read failed. Never
        // display the former visitor's notes or share URL in this state.
        state={...tree.empty(),owner:true};
        choosing=draft=false;
        clearUpload(); form.reset(); ornaments.display([]);
        fillOptions(false,true);
        paint();
      }
      $('optionsError').textContent=error.message;
      $('optionsError').scrollIntoView({block:'nearest'});
    } finally {
      busy(options,false);
      labelIcon('create',tree.hosted || visitor()?tr('Create My Own Tree'):tr('Create a tree'),'check');
    }
  };
  $('discard').onclick=()=>{
    if(saving || !state.owner || !state.canDiscard) return;
    confirmAction(tr('Discard this empty tree?'), tr('Both links will stop working. Trees with a guest contribution are always kept.'), tr('Discard empty tree'), async()=>{
      await tree.discardEmpty();
      options.close();
    });
  };
  $('allowPhotos').onchange=async()=>{
    if(saving || !state.owner) return;
    const allowed=$('allowPhotos').checked;
    busy(options,true);
    $('optionsError').textContent='';
    try {
      await update(await tree.act('photos',{allowed}));
      $('optionsStatus').classList.remove('sr');
      $('optionsStatus').textContent=allowed?tr('Guests can add photos.'):tr('New photo uploads are off.');
    } catch(error) {
      if(disconnected(error)) return lockOut(error);
      $('allowPhotos').checked=state.photosAllowed;
      $('optionsError').textContent=error.message;
    } finally { busy(options,false); }
  };
  function rotate(kind) {
    const owner=kind==='manage';
    if(saving || !state.owner) return;
    confirmAction(owner?(tree.unlocked?tr('Replace your private key?'):tr('Replace your private link?')):tr('Replace the visit link?'),
      tree.unlocked?(owner?tr('Other browsers will lose owner access. Save your new private key. The six-character code stays the same.'):tr('Both short links will get a new code. Previous visit links will expire. Your notes and private key will stay the same.')):
      owner?tr('The old manage link will stop working immediately. Save the new private link before you leave. Visitors will keep their current link.'):
      tr('The previous visit link will stop working. Your notes and private manage link will stay the same.'),
      tr('Replace link'), async()=>{
        await update(await tree.act(owner?'rotateManage':'rotateVisit'));
        fillOptions();
        $('optionsStatus').classList.remove('sr');
        $('optionsStatus').textContent=owner?(tree.unlocked?tr('Use the key icon to save your new private link.'):tr('Private link replaced. Save your new link.')):tr('Visit link replaced. The old one has expired.');
      });
  }
  $('rotateVisit').onclick=()=>rotate('visit');
  $('rotateManage').onclick=()=>rotate('manage');

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (tree.offline || document.hidden) return;
    refreshTimer=setTimeout(async()=>{
      if(!tree.initial() && !loadError && !saving && landed) await refresh({quiet:true});
      scheduleRefresh();
    }, 15000);
  }
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && !tree.offline && !tree.initial()) refresh({quiet:true});
    scheduleRefresh();
  });
  window.addEventListener('pageshow',event=>{
    if(event.persisted && !tree.offline) location.reload();
  });
  window.addEventListener('storage',event=>{ if(tree.offline && event.key==='xmas-tree.prototype.note.v1') refresh({quiet:true}); });
  setStyle(style);
  paint();
  refresh({force:true});
  scheduleRefresh();
  if(tree.initial()&&location.hash==='#new')openCurtains();
})();
