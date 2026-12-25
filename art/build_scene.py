"""Run with Blender in background from the project root."""
import bpy, math
from pathlib import Path
from mathutils import Vector
root = Path(__file__).resolve().parents[1]
previous = bpy.context.window.scene
scene = bpy.data.scenes.new("Christmas Room")
bpy.context.window.scene = scene
image = bpy.data.images.load(str(root / "public/assets/room.jpg"))

w, h = image.size
cols, rows = 96, 160
aspect = w/h
vertices, faces, uvs = [], [], []
for j in range(rows+1):
    v = j/rows
    for i in range(cols+1):
        u = i/cols
        # Camera-projected painted relief. Individual boughs swell forward along the fir.
        radius = max(.01, (.88-v)*.66)
        inside = max(0, 1-((u-.5)/radius)**2) if .12<v<.89 else 0
        depth = inside*(.14+.028*math.cos(v*72+abs(u-.5)*18))
        if v < .13:
            depth += (.13-v)*1.2
        scale = (4-depth)/4
        vertices.append(((u-.5)*2*aspect*scale,-depth,(v-.5)*2*scale))
        uvs.append((u,v))
        if i and j:
            n=j*(cols+1)+i
            faces.append((n-cols-2,n-cols-1,n,n-1))
mesh=bpy.data.meshes.new("Painted branch relief")
mesh.from_pydata(vertices,[],faces)
uv=mesh.uv_layers.new()
for loop in mesh.loops:
    uv.data[loop.index].uv=uvs[loop.vertex_index]
obj=bpy.data.objects.new("Portrait room and fir",mesh)
bpy.context.collection.objects.link(obj)
mat=bpy.data.materials.new("Matte painted gouache")
mat.use_nodes=True
nodes=mat.node_tree.nodes
tex=nodes.new("ShaderNodeTexImage"); tex.image=image
emit=nodes.new("ShaderNodeEmission")
mat.node_tree.links.new(tex.outputs["Color"],emit.inputs["Color"])
mat.node_tree.links.new(emit.outputs[0],nodes.get("Material Output").inputs["Surface"])
mesh.materials.append(mat)
image.pack()
# Keep the packed painting portable across checkouts.
image.filepath_raw = '//../public/assets/room.jpg'
for packed in image.packed_files:
    packed.filepath = image.filepath_raw

# Separate the illustrated fir into depth-staggered boughs while preserving the
# approved camera projection. The original relief closes gaps between clusters.
import numpy as np
rgba=np.empty(w*h*4,dtype=np.float32)
image.pixels.foreach_get(rgba)
rgb=rgba.reshape(h,w,4)[:,:,:3]
sprays=[]
for row,count in enumerate([1,2,3,4,5,6,7,8,9]):
    cy=.82-row*.079
    half_width=.038+row*.047
    for col in range(count):
        cx=.5+(((col+.5)/count)*2-1)*half_width
        sprays.append((cx,cy+.014*math.sin(col*2+row)))
groups=[[] for _ in sprays]
for face in faces:
    u=sum(uvs[k][0] for k in face)/4; v=sum(uvs[k][1] for k in face)/4
    if not .105<v<.875 or abs(u-.5)>(.91-v)*.72: continue
    r,g,b=rgb[min(h-1,int(v*h)),min(w-1,int(u*w))]
    if g<r*1.03 or g<b*1.04: continue
    nearest=min(range(len(sprays)),key=lambda k: ((u-sprays[k][0])*.85)**2+((v-sprays[k][1])*1.5)**2)
    groups[nearest].append(face)
for k,group in enumerate(groups):
    if not group: continue
    cx,cy=sprays[k]
    keys=sorted({key for face in group for key in face})
    remap={key:i for i,key in enumerate(keys)}
    verts=[]
    for key in keys:
        u,v=uvs[key]
        depth=-vertices[key][1]+.013+.018*(1+math.cos((u-cx)*23+(v-cy)*26+k))
        scale=(4-depth)/4
        verts.append(((u-.5)*2*aspect*scale,-depth,(v-.5)*2*scale))
    bough=bpy.data.meshes.new(f"Bough {k+1:02}")
    bough.from_pydata(verts,[],[tuple(remap[i] for i in f) for f in group])
    mapping=bough.uv_layers.new()
    for loop in bough.loops:
        mapping.data[loop.index].uv=uvs[keys[loop.vertex_index]]
    bough.materials.append(mat)
    scene.collection.objects.link(bpy.data.objects.new(bough.name,bough))
# Small dimensional fir tips at each guest attachment, drawn in three flat pigments.
import random
slots = [(.443,.232),(.579,.315),(.389,.369),(.611,.402),(.322,.456),(.488,.527),
         (.697,.536),(.370,.612),(.559,.645),(.340,.714),(.708,.718),(.508,.748)]
pigments = [(0.027,.065,.041,1),(.041,.088,.057,1),(.064,.109,.072,1)]
for index,(u,y) in enumerate(slots):
    rng = random.Random(index)
    direction = -1 if u<.5 else 1
    depth = .22
    x = (u-.5)*2*aspect*(4-depth)/4
    z = (.5-y)*2*(4-depth)/4
    # Keep one unambiguous, stable node per guest slot. The exported object
    # names are part of sceneView's rendering contract; mesh names stay unique.
    anchor=bpy.data.objects.new(f"GuestAnchor_{index+1:02}",None)
    scene.collection.objects.link(anchor)
    anchor.location=(x,-depth,z)
    points=[]; triangles=[]; colors=[]
    for needle in range(23):
        t=needle/24
        for side in [-1,1]:
            px=x-direction*(1-t)*.074
            pz=z+(1-t)*.033
            length=(1-.65*t)*rng.uniform(.012,.021)
            start=len(points)
            points.extend([(px,-depth+.008*(1-t),pz),
                           (px+direction*.005,-depth+.006*(1-t),pz-.002),
                           (px+direction*length,-depth-rng.random()*.003,pz+side*length*.64)])
            triangles.append((start,start+1,start+2))
            colors.extend([pigments[rng.randrange(3)]]*3)
    tip=bpy.data.meshes.new(f"GuestSprig_{index+1:02}")
    tip.from_pydata(points,[],triangles)
    attr=tip.color_attributes.new(name='Pigment',type='FLOAT_COLOR',domain='POINT')
    for item,col in zip(attr.data,colors): item.color=col
    branch=bpy.data.objects.new(f"GuestSprig_{index+1:02}",tip)
    scene.collection.objects.link(branch)
bpy.ops.object.camera_add(location=(0,-4,0))
camera=bpy.context.object
camera.rotation_euler=Vector((0,1,0)).to_track_quat('-Z','Y').to_euler()
camera.data.sensor_fit='VERTICAL'; camera.data.sensor_height=32; camera.data.lens=64
bpy.context.scene.camera=camera
bpy.context.scene.render.resolution_x=w;bpy.context.scene.render.resolution_y=h
bpy.data.libraries.write(str(root/"art/ChristmasRoom.blend"), {scene}, fake_user=True, compress=True)
bpy.ops.export_scene.gltf(filepath=str(root/'public/assets/room.glb'),export_format='GLB',export_normals=False,export_all_vertex_colors=True,use_active_scene=True)
bpy.context.window.scene = previous
