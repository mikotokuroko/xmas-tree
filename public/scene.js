// This loader handles the mesh, texture and named empty nodes in our Blender export.
const sceneView = (() => {
  const positions = [[.443,.232],[.579,.315],[.389,.369],[.611,.402],[.322,.456],[.488,.527],
    [.697,.536],[.370,.612],[.559,.645],[.340,.714],[.708,.718],[.508,.748]];
  // Keep the lower-left ornament above the armchair in the reverse view.
  const reverse=([x,y],i)=>i===10?[.341,.708]:[1-x,y];
  positions.push(...positions.map(reverse));
  let camera, renderer, scene, progress = 0, lost = false;
  const anchors = [];
  let fir,portraitRatio=1,angle=0;
  const fans=[];
  let slow=false,lightweight=false,lastMoving=0,missed=0;
  // Keep all branches and their actual poses on slower systems. While
  // moving, replace only the very fine ridges of each spray with a folded
  // version of its silhouette. Returns to full detail at rest or on export.
  function motionMesh(source){
    const xy=source.attributes.position,colors=source.attributes.color;
    const pts=[],paint=[],faces=[],n=9;
    for(let j=0;j<=n;j++){
      const x=j/n;
      let low=0,high=0,crest=0,left=-Infinity,right=-Infinity,middle=-Infinity;
      for(let i=0;i<xy.count;i++){
        const dist=Math.abs(xy.getX(i)-x), y=xy.getY(i),z=xy.getZ(i);
        if(-y-1.24*dist>left){left=-y-1.24*dist;low=i;}
        if(y-1.24*dist>right){right=y-1.24*dist;high=i;}
        if(z-1.24*dist-.6*Math.abs(y)>middle){middle=z-1.24*dist-.6*Math.abs(y);crest=i;}
      }
      const bright=j%2===0?.74:1;
      for(const i of [low,crest,high]){
        const w=i===crest?1:j%2?1:.76;
        pts.push(x,xy.getY(i)*w,xy.getZ(i));
        paint.push(colors.getX(i)*bright,colors.getY(i)*bright,colors.getZ(i)*bright);
      }
      const a=j*3;
      if(j)faces.push(a-3,a-2,a+1,a-3,a+1,a,a-2,a-1,a+2,a-2,a+2,a+1);
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));
    g.setAttribute('color',new THREE.Float32BufferAttribute(paint,3));
    g.setIndex(faces);
    return g;
  }
  function levelOfDetail(moving){
    const now=performance.now(),delta=now-lastMoving;
    if(moving&&lastMoving&&delta>36&&delta<380)missed++;
    else if(moving)missed=0;
    if(missed>=2)slow=true;
    lastMoving=moving?now:0;
    const fast=slow&&moving;
    if(!fast&&!lightweight)return;
    const c=Math.cos(angle),s=Math.sin(angle);
    for(const group of fans){
      const {mesh,items,full}=group;
      if(fast)group.detail??=motionMesh(full);
      mesh.geometry=fast?group.detail:full;
      let count=0;
      for(const matrix of items){
        const x=matrix.elements[12],z=matrix.elements[14];
        if(fast&&z*c-x*s<-.36*Math.hypot(x,z)-.035)continue;
        mesh.setMatrixAt(count++,matrix);
      }
      mesh.count=count;
      mesh.instanceMatrix.needsUpdate=true;
    }
    lightweight=fast;
  }
  const host = document.getElementById('room');
  const paintedRoom = getComputedStyle(host).backgroundImage.match(/^url\(["']?(.+?)["']?\)$/)?.[1] || 'assets/room.jpg';
  const aspect = 534/955;
  const landingDistance = 4;
  // Fallback for browsers without WebGL. The Blender rig drives the real scene.
  const profile=[[.14,.009],[.20,.05],[.235,.086],[.30,.133],[.35,.162],[.43,.208],
    [.49,.265],[.57,.296],[.64,.319],[.72,.356],[.755,.37],[.79,.292],[.82,.17],[.836,.025]];
  function radius(y){
    const i=Math.max(1,profile.findIndex(([end])=>y<=end));
    const [a,r]=profile[i-1],[b,s]=profile[i];
    return r+(s-r)*Math.min(1,Math.max(0,(y-a)/(b-a)));
  }
  function turnTo(radians){
    angle=radians;
    if(fir)fir.rotation.y=radians;
  }
  function orbit(slot, radians=angle){
    const [u,v]=positions[slot],a=radians-(slot>=12?Math.PI:0);
    const x=u-.5,r=Math.max(radius(v)*1.065,Math.abs(x)+.012);
    const z=Math.sqrt(Math.max(0,r*r-x*x));
    const c=Math.cos(a),s=Math.sin(a),depth=z*c-x*s;
    const perspective=1/(1+.275*(z-depth));
    return {u:.5+(x*c+z*s)*perspective,v:.5+(v-.5)*perspective,
      scale:perspective,opacity:Math.min(1,Math.max(0,(depth/r-.02)*5)),yaw:s*.68};
  }

  function draw(value) {
    progress = value;
    if (!renderer || lost) {
      host.style.transform = 'scale(' + (.99 + .01 * value) + ')';
      return;
    }
    // The first view should read as the small room behind the parted fabric.
    // The approved landing is the close view used to place all guest ornaments.
    levelOfDetail((value>0&&value<1)||Math.abs(Math.sin(angle))>.002);
    camera.position.set(.025*(1-value), 0, 5.25-(5.25-landingDistance)*value);
    camera.lookAt(0,0,0);
    renderer.render(scene,camera);
  }
  async function load() {
    let buffer;
    if (window.roomBytes) {
      const binary = atob(window.roomBytes);
      const bytes = new Uint8Array(binary.length);
      for (let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
      buffer=bytes.buffer;
      window.roomBytes=null;
    } else {
      const response=await fetch('assets/room.glb');
      if(!response.ok) throw new Error(`room.glb returned ${response.status}`);
      buffer=await response.arrayBuffer();
    }
    const data = new DataView(buffer);
    const jsonSize = data.getUint32(12,true);
    const model = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,jsonSize)));
    const binary = 28+jsonSize;
    function attribute(id) {
      const a=model.accessors[id], v=model.bufferViews[a.bufferView];
      const ArrayType={5126:Float32Array,5123:Uint16Array,5125:Uint32Array,5121:Uint8Array}[a.componentType];
      const size={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[a.type];
      return new THREE.BufferAttribute(new ArrayType(buffer,binary+(v.byteOffset||0)+(a.byteOffset||0),a.count*size),size,!!a.normalized);
    }
    const imageView=model.bufferViews[model.images[0].bufferView];
    const imageURL=URL.createObjectURL(new Blob([buffer.slice(binary+imageView.byteOffset,binary+imageView.byteOffset+imageView.byteLength)],{type:'image/jpeg'}));
    let texture;
    try { texture=await new THREE.TextureLoader().loadAsync(imageURL); } finally { URL.revokeObjectURL(imageURL); }
    texture.colorSpace=THREE.SRGBColorSpace;texture.flipY=false;
    scene=new THREE.Scene();
    camera=new THREE.PerspectiveCamera(2*Math.atan(.25)*180/Math.PI,aspect,.1,12);
    fir=new THREE.Group();
    fir.name='Turning Fir';
    scene.add(fir);
    const rig=model.nodes.find(n=>n.name===fir.name);
    if(!rig?.children)throw Error('Missing tree rig');
    const onTree=new Set(rig.children),groups=new Map(),glows=[];
    // The source file contains individually editable linked sprays.
    // Batch each shared mesh into one draw while preserving its Blender pose.
    for(const [i,node] of model.nodes.entries()){
      const match=/^GuestAnchor_(\d{2})$/.exec(node.name||'');
      if(match && onTree.has(i)){
        const slot=Number(match[1])-1;
        const origin=new THREE.Vector3().fromArray(node.translation);
        const sign=slot>=12?-1:1;
        const distance=landingDistance-sign*origin.z;
        anchors[slot]=origin;
        positions[slot]=[.5+sign*origin.x/(.5*aspect*distance),.5-origin.y/(.5*distance)];
      }
      if(node.name?.startsWith('Glow_')&&onTree.has(i))glows.push(...node.translation);
      if(node.mesh===undefined)continue;
      if(!groups.has(node.mesh))groups.set(node.mesh,{parent:onTree.has(i)?fir:scene,items:[]});
      const pose=new THREE.Matrix4().compose(
        new THREE.Vector3().fromArray(node.translation||[0,0,0]),
        new THREE.Quaternion().fromArray(node.rotation||[0,0,0,1]),
        new THREE.Vector3().fromArray(node.scale||[1,1,1]));
      groups.get(node.mesh).items.push(pose);
    }
    if(positions.length!==24||positions.some((_,slot)=>!anchors[slot]))throw Error('Incomplete tree hooks');
    const roomMat=new THREE.MeshBasicMaterial({map:texture,vertexColors:true,side:THREE.DoubleSide});
    const pigment=new THREE.MeshBasicMaterial({vertexColors:true,side:THREE.DoubleSide});
    // Keep the strokes lively at large sizes. The pigment varies with the
    // branch orientation as it passes the warm lamp on the right.
    pigment.onBeforeCompile=shader=>{
      shader.vertexShader='varying vec3 paperPos;\n'+shader.vertexShader.replace('#include <project_vertex>',
        '#include <project_vertex>\n paperPos=mvPosition.xyz;');
      shader.fragmentShader='varying vec3 paperPos;\n'+shader.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\n float fleck=fract(sin(dot(floor(paperPos.xy*860.),vec2(33.149,4.227)))*442.36);\n diffuseColor.rgb*=.946+fleck*.11+.14*paperPos.x;');
    };
    for(const [index,{items,parent}] of groups){
      const source=model.meshes[index],prim=source.primitives[0],geom=new THREE.BufferGeometry();
      for(const [key,id] of Object.entries(prim.attributes)){
        const name={POSITION:'position',TEXCOORD_0:'uv',COLOR_0:'color'}[key];
        if(name)geom.setAttribute(name,attribute(id));
      }
      geom.setIndex(attribute(prim.indices));
      const mat=geom.attributes.uv?roomMat:pigment;
      const mesh=items.length>1?new THREE.InstancedMesh(geom,mat,items.length):new THREE.Mesh(geom,mat);
      if(items.length>1)items.forEach((pose,i)=>mesh.setMatrixAt(i,pose));
      else mesh.applyMatrix4(items[0]);
      if(source.name.startsWith('Ink spray ')&&mesh.isInstancedMesh)fans.push({mesh,items,full:geom});
      mesh.name=source.name;
      parent.add(mesh);
    }
    // A single point draw for all the soft pools of light. Actual branches
    // write depth, so bulbs on the far side disappear behind the needles.
    const halo=document.createElement('canvas');halo.width=halo.height=64;
    const ink=halo.getContext('2d'),a=ink.createRadialGradient(32,32,0,32,32,32);
    a.addColorStop(0,'rgba(255,234,155,.86)');
    a.addColorStop(.2,'rgba(255,195,75,.33)');
    a.addColorStop(.51,'rgba(243,173,61,.095)');
    a.addColorStop(1,'rgba(255,165,50,0)');
    ink.fillStyle=a;ink.fillRect(0,0,64,64);
    const lights=new THREE.BufferGeometry();
    lights.setAttribute('position',new THREE.Float32BufferAttribute(glows,3));
    const glowMat=new THREE.PointsMaterial({map:new THREE.CanvasTexture(halo),size:.285,transparent:true,
      depthWrite:false,depthTest:true,blending:THREE.AdditiveBlending});
    const glowLayer=new THREE.Points(lights,glowMat);
    glowLayer.name='Warm bulb halos';
    fir.add(glowLayer);
    turnTo(angle);
    renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});
    renderer.setPixelRatio(Math.min(Math.max(window.devicePixelRatio||1,1.5),2));
    host.style.transform='';
    host.classList.add('use-gl');
    host.append(renderer.domElement);
    function resize() {
      const width=host.clientWidth, height=host.clientHeight;
      portraitRatio = height*aspect/width;
      camera.aspect=width/height;
      camera.fov=2*Math.atan(.25*portraitRatio)*180/Math.PI;
      camera.updateProjectionMatrix();
      renderer.setSize(width,height,false);
      draw(progress);
    }
    // Keep the original painting for devices that lose their graphics context.
    host.style.background='linear-gradient(180deg,#d8a18f 0%,#d8a18f 77%,#c28a5b 91%,#b77c4d 100%)';
    const canvas = renderer.domElement;
    canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      lost = true;
      host.classList.remove('use-gl');
      document.body.classList.remove('webgl-pendants');
      host.style.background = '';
      canvas.hidden = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      lost = false;
      host.classList.add('use-gl');
      host.style.transform = '';
      canvas.hidden = false;
      draw(progress);
      document.dispatchEvent(new Event('room-restored'));
    });
    new ResizeObserver(resize).observe(host);
    resize();
    return {scene, fir, anchors, aspect, draw: () => draw(progress), available: () => !lost};
  }
  const ready = load().catch(err => {
    renderer=null;
    host.replaceChildren();
    host.classList.remove('use-gl');
    host.style.background='';
    draw(progress);
    console.warn('Displaying painted fallback:',err.message);
    return null;
  });
  // Capture the actual drawing buffer in the same task as render(). The
  // portrait is always full height regardless of the viewport, pixel density,
  // orientation or dialog covering the scene. No DOM or guest photos enter it.
  function capture(context) {
    if(!renderer || lost || renderer.getContext().isContextLost()) return false;
    const {width,height}=context.canvas;
    const size=renderer.getSize(new THREE.Vector2());
    const ratio=renderer.getPixelRatio(),oldPortrait=portraitRatio,oldProgress=progress;
    try {
      levelOfDetail(false);
      renderer.setDrawingBufferSize(width,height,1);
      const lens=camera.clone();
      lens.aspect=aspect;
      lens.fov=2*Math.atan(.25)*180/Math.PI;
      lens.position.set(0,0,landingDistance);lens.lookAt(0,0,0);
      lens.updateProjectionMatrix();
      portraitRatio=1;
      renderer.render(scene,lens);
      const gl=renderer.getContext();
      if(gl.isContextLost() || gl.drawingBufferWidth!==width || gl.drawingBufferHeight!==height) return false;
      context.drawImage(renderer.domElement,0,0);
      return true;
    } finally {
      portraitRatio=oldPortrait;
      renderer.setDrawingBufferSize(size.x,size.y,ratio);
      draw(oldProgress);
    }
  }
  return {draw, positions, ready, capture, paintedRoom,turnTo,orbit,get angle(){return angle;}};
})();
