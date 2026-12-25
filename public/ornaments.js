// The hook, in normalized texture coordinates, is different for each miniature.
// Heights and the thread are measured as fractions of the portrait's width.
const ornaments = (() => {
  const designs = {
    bauble:   { name: tr('Cranberry star'),  height: .119, eye: [.502,.061], depth: .034, ratio: 425/533 },
    horse:    { name: tr('Rocking horse'),   height: .108, eye: [.551,.136], depth: .009, ratio: 598/526 },
    bell:     { name: tr('Velvet bell'),     height: .114, eye: [.516,.064], depth: .022, ratio: 480/538 },
    drop:     { name: tr('Blue finial'),     height: .129, eye: [.497,.051], depth: .03,  ratio: 355/585 },
    stocking: { name: tr('Knit stocking'),   height: .116, eye: [.385,.056], depth: .011, ratio: 488/630 },
    snowflake:{ name: tr('Carved snowflake'),height: .108, eye: [.496,.056], depth: .005, ratio: 512/592 },
    cottage:  { name: tr('Gingerbread house'),height:.107, eye: [.500,.057], depth: .016, ratio: 571/619 },
    letter:   { name: tr('Holly letter'),    height: .098, eye: [.495,.059], depth: .003, ratio: 502/520 }
  };
  const thread = .027;
  const ids = Object.keys(designs);
  const name = id => designs[id].name;
  const source = id => window.ornamentImages?.[id] || 'assets/ornaments/' + id + '.webp';
  function image(id) {
    const img = document.createElement('img');
    img.src = source(id);
    img.alt = '';
    img.draggable = false;
    return img;
  }
  function fallback(id) {
    const art = designs[id];
    const holder = document.createElement('span');
    holder.className = 'pendant';
    holder.setAttribute('aria-hidden','true');
    const img = image(id);
    img.style.height = art.height*100+'cqw';
    img.style.left = -art.eye[0]*art.height*art.ratio*100+'cqw';
    img.style.top = (thread-art.height*art.eye[1])*100+'cqw';
    holder.append(img);
    return holder;
  }

  // A piece of round glass has a convex painted face. The other pieces have
  // shallower relief. Project the artwork exactly at rest, then move the whole
  // assembly as a rigid pendulum about its actual Blender branch anchor.
  function build(view, id, slot, texture) {
    const hook=view.anchors[slot];
    const baseAngle=slot>=12?Math.PI:0;
    // Each vertex is compensated in its own landing camera. Its parent
    // lives on the original imported three-dimensional hook.
    const origin=hook.clone().applyAxisAngle(new THREE.Vector3(0,1,0),-baseAngle);
    const scale = view.aspect * (4-origin.z) / 2;
    const art = designs[id], height = scale*art.height, width = height*art.ratio;
    const root = new THREE.Group();
    root.position.copy(hook);
    root.name = 'Hanging ' + name(id);
    const length = thread * scale;
    // A fine brass wire wraps behind the tip, over it, and through the eye.
    const V = THREE.Vector3;
    const wire = new THREE.CatmullRomCurve3([
      new V(-.004,-.002,-.004), new V(-.0055,.004,-.002),
      new V(-.002,.006,.002), new V(.0001,.002,.004),
      new V(0,-length*.62,.004), new V(0,-length,.004)
    ]);
    const cord = new THREE.TubeGeometry(wire,14,.00155,5,false);
    const stem = new THREE.Mesh(cord, new THREE.MeshBasicMaterial({color:0xeec584}));
    root.add(stem);
    const shape = new THREE.PlaneGeometry(width, height, 12, 16);
    const {position,uv} = shape.attributes;
    const pigment = [];
    for (let i=0; i<position.count; i++) {
      const u = uv.getX(i), v = 1-uv.getY(i);
      const x = (u-art.eye[0])*width, y = (art.eye[1]-v)*height-length;
      const nx = 2*u-1, ny = (v-.57)/.43;
      const curve = Math.sqrt(Math.max(0, 1-nx*nx-ny*ny));
      const depth = .005 + scale*art.depth*curve;
      const warmth = .88 + .09*u + .03*curve;
      pigment.push(warmth, warmth*.982, warmth*.954);
      const d = depth / (4-origin.z);
      position.setXYZ(i,x-(origin.x+x)*d,y-(origin.y+y)*d,depth);
    }
    shape.setAttribute('color',new THREE.Float32BufferAttribute(pigment,3));
    const enamel = new THREE.MeshBasicMaterial({
      vertexColors: true,
      map: texture, transparent: true, alphaTest: .025, side: THREE.DoubleSide,
      depthWrite: false, toneMapped: false
    });
    // One fine dry-brush layer, anchored to the painted surface, with the
    // same restrained grain as the stationery and original room.
    enamel.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\n' +
        'float speck = fract(sin(dot(floor(vMapUv * 287.0), vec2(12.9898,78.233))) * 43758.5453);\n' +
        'diffuseColor.rgb *= 0.963 + speck * 0.074;');
    };
    const ornament = new THREE.Mesh(shape, enamel);
    const shade = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({
      map: texture, color: 0x0d160e, transparent: true, opacity: .33,
      alphaTest: .025, depthWrite: false, side: THREE.DoubleSide
    }));
    shade.position.set(-.0038,-.0055,-.009);
    // A single inked surface and its shadow need only one transparent pass.
    enamel.forceSinglePass=shade.material.forceSinglePass=true;
    shade.renderOrder=1;
    ornament.renderOrder=2;
    root.add(shade,ornament);
    stem.material.transparent=true;
    stem.material.depthWrite=false;
    stem.renderOrder=1.5;
    const azimuth=Math.atan2(origin.x,origin.z);
    const yaw=angle=>baseAngle+.78*Math.sin(angle)**2*azimuth-.26*Math.sin(angle+baseAngle);
    function pose(angle){
      root.rotation.y=yaw(angle);
      // The central trunk completely masks the deepest part of the far side.
      root.visible=Math.cos(angle+baseAngle+azimuth)>-.82;
    }
    pose(sceneView.angle);
    view.fir.add(root);
    return {root,id,pose,yaw,dispose(){
      root.removeFromParent();
      shape.dispose();
      cord.dispose();
      stem.material.dispose();
      enamel.dispose();
      shade.material.dispose();
    }};
  }

  const textures = new Map(), attached = new Map();
  let revision = 0;
  let current = [];
  function loadTexture(id) {
    if(!textures.has(id)) {
      const loading = new THREE.TextureLoader().loadAsync(source(id)).then(texture => {
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = 4;
        return texture;
      }).catch(error => { textures.delete(id); throw error; });
      textures.set(id,loading);
    }
    return textures.get(id);
  }
  function clear() {
    for (const item of attached.values()) item.dispose();
    attached.clear();
  }
  async function display(decorations) {
    current = decorations.filter(item => !item.hidden && ids.includes(item.style));
    const marker = ++revision;
    const view = await sceneView.ready;
    if (!view || !view.available()) return;
    const desired = new Map(current.map(item => [item.slot, item.style]));
    let changed = false;
    for (const [slot, item] of attached) {
      if (desired.get(slot) !== item.id) {
        item.dispose();
        attached.delete(slot);
        changed = true;
      }
    }
    if (changed) view.draw();
    try {
      const pending = [...desired].filter(([slot]) => !attached.has(slot));
      const maps = await Promise.all(pending.map(([,id]) => loadTexture(id)));
      if (marker !== revision || !view.available()) return;
      for (const [i,[slot,id]] of pending.entries()) {
        if (!view.anchors[slot]) throw new Error('Missing branch');
        attached.set(slot, build(view, id, slot, maps[i]));
      }
      document.body.classList.add('webgl-pendants');
      if (pending.length) view.draw();
    } catch {
      if(marker !== revision) return;
      clear();
      document.body.classList.remove('webgl-pendants');
      view.draw();
    }
  }
  document.addEventListener('room-restored', () => display(current));
  function turn(angle){
    sceneView.turnTo(angle);
    for(const item of attached.values())item.pose(angle);
    sceneView.draw(1);
  }
  async function swing(slot) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const item = attached.get(slot);
    if (!item) {
      const el = document.querySelector('.spot[data-slot="' + slot + '"] .pendant');
      el?.animate([9,-5,2.6,-1.1,.4,0].map(a => ({transform:'rotate('+a+'deg)'})),
        {duration: 1040,easing:'ease-out'});
      return;
    }
    const view = await sceneView.ready;
    const start = performance.now();
    const side = slot%2 ? 1 : -1;
    function frame(now) {
      if (attached.get(slot) !== item || !view.available()) return;
      const elapsed = (now-start)/1000;
      const envelope = elapsed < 1.3 ? Math.exp(-3.7*elapsed) : 0;
      item.root.rotation.z = side*.192*Math.cos(13.2*elapsed)*envelope;
      item.root.rotation.y = item.yaw(sceneView.angle)+.14*Math.sin(10.4*elapsed)*envelope;
      view.draw();
      if (envelope) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  async function paintPortrait(ctx,visible) {
    const room=new Image();
    room.src=sceneView.paintedRoom;
    const images=visible.map(item=>image(item.style));
    await Promise.all([room,...images].map(pic=>pic.decode()));
    const {width,height}=ctx.canvas;
    ctx.drawImage(room,0,0,width,height);
    for(const [index,item] of visible.entries()) {
      const [u,v]=sceneView.positions[item.slot],art=designs[item.style];
      const x=u*width,y=v*height,h=art.height*width,w=art.ratio*h;
      ctx.save();
      ctx.strokeStyle='#dfba72';ctx.lineWidth=width*.0024;
      ctx.shadowColor='#172018bc';ctx.shadowOffsetX=-2;ctx.shadowOffsetY=4;ctx.shadowBlur=4;
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x,y+thread*width+2);ctx.stroke();
      ctx.drawImage(images[index],x-w*art.eye[0],y+thread*width-h*art.eye[1],w,h);
      ctx.restore();
    }
  }
  async function png(decorations) {
    // Only public silhouettes and their attachment points can reach a PNG.
    // Neither the message data nor its photo is rendered, even for an owner.
    const visible=decorations.filter(o=>!o.hidden && ids.includes(o.style) && sceneView.positions[o.slot])
      .map(({style,slot})=>({style,slot}));
    const faces=[0,1].filter(face=>visible.some(o=>Math.floor(o.slot/12)===face));
    if(!faces.length)faces.push(Math.round(sceneView.angle/Math.PI)%2);
    const canvas=document.createElement('canvas');
    canvas.width=1068*faces.length;canvas.height=1910;
    const ctx=canvas.getContext('2d');
    if(!ctx) throw new Error(tr('Image export is unavailable.'));
    ctx.imageSmoothingQuality='high';
    const view=await sceneView.ready;
    const prior=sceneView.angle;
    const panel=document.createElement('canvas');
    panel.width=1068;panel.height=1910;
    const paper=panel.getContext('2d');
    const usable=view?.available()&&visible.length===attached.size&&visible.every(o=>attached.get(o.slot)?.id===o.style);
    const rotations=[...attached.values()].map(({root})=>[root,root.rotation.clone()]);
    try{
      for(const [index,face] of faces.entries()){
        let rendered=false;
        if(usable){
          try{
            for(const [root] of rotations)root.rotation.set(0,0,0);
            turn(face*Math.PI);
            rendered=sceneView.capture(paper);
          }catch{rendered=false;}
        }
        if(!rendered)await paintPortrait(paper,visible.filter(item=>Math.floor(item.slot/12)===face));
        ctx.drawImage(panel,index*1068,0);
      }
    }finally{
      if(usable)turn(prior);
      for(const [root,rotation] of rotations)root.rotation.copy(rotation);
      if(view?.available())view.draw();
      panel.width=panel.height=1;
    }
    const file=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    canvas.width=canvas.height=1;
    if(!file || file.type!=='image/png' || !file.size) throw new Error(tr('Couldn’t make the PNG.'));
    // Safari can include an EXIF block even for a fresh canvas. Preserve only
    // image and color chunks, including each chunk's original checksum.
    const bytes=await file.arrayBuffer(),data=new DataView(bytes);
    const pieces=[file.slice(0,8)];
    const keep=new Set(['IHDR','PLTE','IDAT','IEND','tRNS','sRGB','gAMA','cHRM','iCCP']);
    for(let at=8;at+12<=bytes.byteLength;) {
      const end=at+12+data.getUint32(at);
      if(end>bytes.byteLength) break;
      const tag=String.fromCharCode(...new Uint8Array(bytes,at+4,4));
      if(keep.has(tag)) pieces.push(file.slice(at,end));
      if(tag==='IEND') return new Blob(pieces,{type:'image/png'});
      at=end;
    }
    throw new Error(tr('Incomplete PNG.'));
  }
  return { ids, name, image, fallback, display, swing, png, turn };
})();
