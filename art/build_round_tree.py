"""Rebuild the round Christmas fir. Run in Blender 5.2 with factory settings.
The source .blend stays untouched. Coordinates below use the web viewer's
Y-up space, in which +Z points from the trunk towards the opening camera.
"""
import bpy
from math import sin,cos,pi,sqrt,atan2,tau
from mathutils import Matrix,Vector as V
from pathlib import Path
from random import Random
from functools import lru_cache
from collections import Counter
root=Path(__file__).resolve().parents[1]
source=root/'art/ChristmasRoom.blend'
dest=root/'art/ChristmasFir360.blend'
glb=root/'public/assets/room.glb'
rng=Random(291225)
rand=rng.uniform
aspect=534/955
UP=V((0,1,0))
def bl(v):return V((v[0],-v[2],v[1]))
def web(v):return V((v.x,v.z,-v.y))
def around(a):return V((sin(a),0,cos(a)))
def across(a):return V((cos(a),0,-sin(a)))
def clamp(x):return min(1,max(0,x))
def lerp(x,y,t):return x+(y-x)*t
def at(u,v,d):
    scale=(4-d)/2
    return V(((u-.5)*scale*aspect,(.5-v)*scale,d))
def shade(c,s):
    return tuple(max(0,min(255,x*s)) for x in c)
def color(c):
    return tuple(x/3294.6 if x<10.315 else ((x/255+.055)/1.055)**2.4 for x in c)+(1.,)
bpy.ops.wm.read_factory_settings(use_empty=True)
with bpy.data.libraries.load(str(source),link=False) as (lib,loaded):
    loaded.objects=[o for o in lib.objects if o.startswith(('Bough ','GuestSprig_','GuestAnchor_','Portrait room and fir'))]
legacy=sorted((o for o in loaded.objects if o.name.startswith('Bough ')),key=lambda o:o.name)
assert len(legacy)==43
art=next(o for o in loaded.objects if o.name=='Portrait room and fir')
image=next(n.image for n in art.data.materials[0].node_tree.nodes if n.type=='TEX_IMAGE')
assert image.packed_file
# Keep the packed painting portable across checkouts.
image.filepath_raw = '//../public/assets/room.jpg'
for packed in image.packed_files:
    packed.filepath = image.filepath_raw

scene=bpy.context.scene
scene.name='A fir for twenty-four wishes'
def group(name):
    c=bpy.data.collections.new(name)
    scene.collection.children.link(c)
    return c
room=group('Painted room')
wood=group('Trunk and branches')
foliage=group('Gouache needles')
jewels=group('Lights, brass and star')
hooks=group('24 attachment points')
def obj(name,mesh,coll,parent=None):
    o=bpy.data.objects.new(name,mesh)
    coll.objects.link(o)
    if parent:o.parent=parent
    return o
pivot=obj('Turning Fir',None,wood)
pivot.empty_display_size=.1
def material(name,paint=False):
    m=bpy.data.materials.new(name)
    m.use_nodes=True
    nodes=m.node_tree.nodes
    nodes.clear()
    out=nodes.new('ShaderNodeOutputMaterial')
    emit=nodes.new('ShaderNodeEmission')
    tone=nodes.new('ShaderNodeVertexColor')
    tone.layer_name='Pigment'
    link=m.node_tree.links.new
    if paint:
        tex=nodes.new('ShaderNodeTexImage')
        tex.image=image
        mix=nodes.new('ShaderNodeMixRGB')
        mix.blend_type='MULTIPLY';mix.inputs[0].default_value=1
        link(tex.outputs['Color'],mix.inputs[1])
        link(tone.outputs['Color'],mix.inputs[2])
        link(mix.outputs['Color'],emit.inputs['Color'])
    else:link(tone.outputs['Color'],emit.inputs['Color'])
    link(emit.outputs['Emission'],out.inputs['Surface'])
    return m
pigments=material('Ink, pine and brass')
paper=material('Printed room',True)
# All geometry is editable in the saved .blend. Shared, individually posed
# sprigs stay linked to a small number of masters for efficient WebGL instancing.
class Part:
    def __init__(self):
        self.verts=[];self.faces=[];self.colors=[];self.uv=[]
    def point(self,p,c,uv=None):
        i=len(self.verts)
        self.verts.append(bl(p));self.colors.append(color(c))
        if uv is not None:self.uv.append((uv[0]/534,1-uv[1]/955))
        return i
    def face(self,*idx):self.faces.append(idx)
    def mesh(self,name):
        m=bpy.data.meshes.new(name)
        m.from_pydata(self.verts,[],self.faces)
        attr=m.color_attributes.new(name='Pigment',type='BYTE_COLOR',domain='POINT')
        for a,c in zip(attr.data,self.colors):a.color=c
        if self.uv:
            assert len(self.uv)==len(self.verts)
            uv=m.uv_layers.new()
            for loop in m.loops:uv.data[loop.index].uv=self.uv[loop.vertex_index]
        m.materials.append(paper if self.uv else pigments)
        m.update()
        return m
    def finish(self,name,coll=foliage):
        return obj(name,self.mesh(name),coll,None if coll==room else pivot)
    def tube(self,path,radii,palette,sides=6):
        prev=None;normal=None
        for i,point in enumerate(path):
            tangent=(path[min(len(path)-1,i+1)]-path[max(0,i-1)]).normalized()
            if normal is None:
                normal=tangent.cross(UP if abs(tangent.y)<.95 else V((1,0,0))).normalized()
            else:normal=(normal-tangent*tangent.dot(normal)).normalized()
            bt=tangent.cross(normal)
            ring=[]
            for j in range(sides):
                a=tau*j/sides
                off=normal*cos(a)+bt*sin(a)
                ring.append(self.point(point+radii[i]*off,palette[j%len(palette)]))
            if prev is not None:
                for j in range(sides):self.face(prev[j-1],prev[j],ring[j],ring[j-1])
            else:self.face(*ring[::-1])
            prev=ring
        self.face(*prev)
white=(255,255,255)
back=Part()
def patch(part,points,d,uv=None,colors=None):
    uv=uv or points
    colors=colors or [white]*len(points)
    inds=[part.point(at(x/534,y/955,d),c,t) for (x,y),t,c in zip(points,uv,colors)]
    part.face(*inds[::-1])
def panel(x,y,r,b,src=None,depth=-.63,part=back,colors=None):
    s,t,u,v=src or (x,y,r,b)
    patch(part,[(x,y),(r,y),(r,b),(x,b)],depth,[(s,t),(u,t),(u,v),(s,v)],colors)
def molding(y,b,l,r,u,v,t=None,h=None):
    n=max(1,round((r-l)/(v-u)))
    for i in range(n):
        x0,x1=lerp(l,r,i/n),lerp(l,r,(i+1)/n)
        s,e=(u,v) if i%2==0 else (v,u)
        panel(x0,y,x1,b,(s,t if t is not None else y,e,h if h is not None else b))
# The painting contains a fir. Rebuild the plaster and floor behind it out
# of UV-matched wall panels, then give the foreground furniture its own depth.
panel(0,0,534,61)
panel(0,61,65,495)
panel(468,61,534,495)
molding(61,495,65,468,58,102)
panel(0,495,70,595)
panel(458,495,534,595)
molding(495,595,70,458,18,76)
molding(595,699,0,534,26,77,541,591)
molding(699,721,0,534,527,533)
panel(0,721,534,767,(0,894,534,940))
panel(0,767,465,808,(204,816,455,853))
panel(465,767,534,808)
panel(0,808,534,955)
# Continue the base painting past the camera edges during the dolly and on
# tall portrait displays, without changing the dimensions of the room.
panel(-210,-780,744,0,(0,36,534,0))
for y0,y1,v0,v1 in [(955,1080,955,904),(1080,1330,904,955),(1330,1690,955,904)]:
    def floor_x(px,y):return 267+(px-267)*(1+(y-955)/569)
    for i in range(24):
        x0=534*i/24;x1=534*(i+1)/24
        patch(back,[(floor_x(x0,y0),y0),(floor_x(x1,y0),y0),(floor_x(x1,y1),y1),(floor_x(x0,y1),y1)],
              -.63,[(x0,v0),(x1,v0),(x1,v1),(x0,v1)])
panel(-210,0,0,955,(20,0,0,955))
panel(534,0,744,955,(534,0,514,955))
back.finish('Room.Panels',room)
def furniture(name,d,points):
    from mathutils.geometry import tessellate_polygon
    part=Part()
    v=[V((x,-y,0)) for x,y in points]
    idx=[part.point(at(x/534,y/955,d),white,(x,y)) for x,y in points]
    for f in tessellate_polygon([v]):part.face(*(idx[k] for k in f))
    part.finish(name,room)
furniture('Room.Reading lamp',-.43,[(534,495),(534,855),(467,768),(435,767),(440,751),(455,741),(469,738),(474,717),(479,704),(480,641),(460,640),(465,625),(438,626),(431,619),(431,607),(480,583),(460,547),(468,495)])
furniture('Room.Armchair',.535,[(0,586),(58,597),(77,608),(83,627),(92,674),(96,680),(122,683),(148,686),(157,691),(160,700),(151,722),(150,734),(160,740),(168,752),(172,771),(174,811),(184,838),(232,862),(234,873),(182,891),(82,906),(0,900)])
# A softly painted, stationary contact shadow on the wool rug.
shadepart=Part()
last=None
for radius,shadeval in [(.003,116),(.54,135),(.76,176),(.9,222),(1,255)]:
    ring=[]
    for j in range(44):
        a=tau*j/44;x=269+radius*184*cos(a);y=778+radius*35*sin(a)
        ring.append(shadepart.point(at(x/534,y/955,-.53),(shadeval,shadeval*.98,shadeval*.96),(255+(x-269)*.58,841+(y-778)*.64)))
    if last:
        for j in range(len(ring)):shadepart.face(last[j-1],last[j],ring[j],ring[j-1])
    last=ring
shadepart.finish('Room.Rug shadow',room)

# A compact, dark inner skirt holds the shadows between individual branches.
# All distances are from the trunk. The visible silhouette comes from the
# different lengths and elevations of the branch tips outside this skirt.
profile=[(-.638,.015),(-.573,.258),(-.492,.361),(-.39,.388),(-.285,.365),
         (-.18,.34),(-.08,.314),(.026,.287),(.146,.249),(.252,.211),
         (.35,.175),(.44,.154),(.513,.122),(.59,.081),(.66,.044),(.729,.005)]
def radius(y):
    for (h0,r0),(h1,r1) in zip(profile,profile[1:]):
        if y<=h1:return lerp(r0,r1,clamp((y-h0)/(h1-h0)))
    return .005
bark=[(45,33,23),(65,43,27),(86,55,33),(57,35,20),(41,27,19)]
limbs=Part()
limbs.tube([UP*y for y in (-.625,-.47,.08,.55,.746)],[.043,.038,.029,.014,.004],bark,10)
core=Part();previous=None
for i in range(40):
    h=lerp(-.617,.721,i/39);r=radius(h)*.686
    ring=[]
    for j in range(34):
        a=tau*j/34
        k=rand(.83,1.09)
        ring.append(core.point(around(a)*r*rand(.91,1.035)+UP*(h+rand(-.009,.009)),shade((30,48,38),k)))
    if previous:
        for j in range(34):core.face(previous[j-1],previous[j],ring[j],ring[j-1])
    else:core.face(*ring)
    previous=ring
core.face(*previous[::-1])
core.finish('Shadow inside the fir')
# Bent needle fans. Paired tapered leaves have a pen-dark edge, a soft
# lighter ridge and varied tips. They are actual facets with a 3D arch.
def spray_master(k):
    part=Part()
    q=Random(k+56)
    n=10+(k%3)
    pigment=[(49,76,58),(42,70,55),(53,81,62),(38,63,51),(43,67,54),(51,75,57)][k%6]
    ink=(16,31,24)
    bend=q.uniform(-.092,.092);arch=q.uniform(.025,.094)
    def line(t):return V((t,bend*t*t,arch*sin(t*pi)))
    def needle(base,end,toward,normal,width,c):
        bend=base.lerp(end,.47)+toward*width*.52
        a=part.point(base,shade(c,.71))
        b=part.point(bend-toward*width,ink)
        d=part.point(bend+toward*width,shade(c,.78))
        ridge=part.point(bend+normal*width*.41,shade(c,1.18))
        e=part.point(end,shade(c,.92))
        part.face(a,b,ridge);part.face(a,ridge,d);part.face(b,e,ridge);part.face(ridge,e,d)
    for i in range(n):
        t=i/(n-1)
        start=.04+.72*t
        for sign in [-1,1]:
            t0=start+q.uniform(-.018,.018)
            base=line(t0)
            reach=q.uniform(.205,.292)*(1-.34*t)
            width=q.uniform(.136,.22)*(1-.62*t)
            tip=line(t0+reach)+V((0,width*sign,q.uniform(-.046,.075)))
            across=V((-(tip.y-base.y),tip.x-base.x,0)).normalized()*sign
            needle(base,tip,across,V((0,0,1)),q.uniform(.033,.052)*(1-.23*t),shade(pigment,q.uniform(.73,1.11)))
    needle(line(.58),line(1.01),V((0,1,0)),V((0,0,1)),.043,pigment)
    # A row of needles points up out of the leaf fan.
    for j in range(7):
        t=.075+j*.096
        tip=line(t+.247)+V((0,q.uniform(-.060,.060),q.uniform(.057,.141)*(1-t*.7)))
        needle(line(t),tip,V((0,1,0)),V((0,0,1)),.041,shade(pigment,q.uniform(.8,1.14)))
    # The dark central spine unites the needles.
    for j in range(6):
        p=line(j/6);w=.061-.045*j/6
        a=part.point(p+V((0,-w,-.004)),shade(pigment,.70))
        b=part.point(p+V((0,w,-.004)),shade(pigment,.94))
        if j:part.face(l,r,b,a)
        l,r=a,b
    return part.mesh('Ink spray %02d'%k)
sprays=[spray_master(k) for k in range(8)]
def spray(base,end,normal,width=1,kind=None):
    master=sprays[kind] if kind is not None else rng.choice(sprays)
    axis=(end-base).normalized();width_axis=normal.cross(axis).normalized()
    z=axis.cross(width_axis).normalized()
    length=(end-base).length
    tr=Matrix((bl(axis),-bl(z),bl(width_axis))).transposed().to_4x4()
    tr.translation=bl(base)
    o=obj('Needle fan',master,foliage,pivot)
    o.matrix_world=tr@Matrix.Diagonal((length,length,width*length,1))
# Re-form the old painted bough polygons over real tapered limbs. Keep their
# individual relief and edge shapes, with each old bough used on all quadrants.
# Their original color source is the underlying green pigment, without the
# room or string of lights baked through the foliage.
def bough_master(old):
    data=old.data
    coords=[web(v.co) for v in data.vertices]
    lo=[min(p[i] for p in coords) for i in range(3)]
    scale=[max(p[i] for p in coords)-lo[i] for i in range(3)]
    part=Part()
    for v in coords:
        x,y,d=[(v[i]-lo[i])/max(.0001,scale[i]) for i in range(3)]
        s=sin(x*pi)**.48
        p=V((x,(y-.5)*s, .13*d+.18*s-.41*(y-.5)**2))
        part.point(p,shade((35,59,46),(.75+.21*d+.16*x)*rand(.92,1.09)))
    for face in data.polygons:part.face(*face.vertices)
    return part.mesh('Round '+old.name)
masters=[bough_master(old) for old in legacy]
def branch(master,start,end,n,span):
    x=(end-start).normalized();y=n.cross(x).normalized();z=x.cross(y)
    tr=Matrix((bl(x),-bl(z),bl(y))).transposed().to_4x4()
    tr.translation=bl(start)
    o=obj('Bough',master,foliage,pivot)
    o.matrix_world=tr@Matrix.Diagonal(((end-start).length,span*.9,span,1))
# 197 arms in staggered whorls. The tip turns upward at the crown, and
# progressively droops towards the rug. No repeated mirror plane.
index=0
tiers=[(.632,4),(.558,5),(.476,7),(.388,9),(.303,11),(.207,13),(.119,15),
       (.026,16),(-.065,17),(-.159,18),(-.251,19),(-.344,20),(-.438,21),(-.525,22)]
for row,(height,count) in enumerate(tiers):
    fraction=row/(len(tiers)-1)
    offset=2.39996*row
    for i in range(count):
        a=tau*(i+rand(-.18,.18))/count+offset
        radial=around(a);side=across(a)
        h=height+rand(-.023,.023)
        rad=radius(h)*rand(.96,1.063)
        lift=.068-.157*fraction+rand(-.025,.025)
        drift=rand(-.018,.018)
        def limb(t):
            return radial*(rad*t)+side*(drift*t*t)+UP*(h+lift*(t-.72)-.021*sin(pi*t))
        path=[limb(t) for t in (0,.35,.67,.8,.92)]
        limbs.tube(path,[.008,.007,.005,.004,.002],bark,5)
        base=limb(.36);end=limb(.913)
        partwidth=min(.164,rad*.79+.042)*rand(.81,1.20)
        branch(masters[index%len(masters)],base,end,UP,partwidth)
        index+=1
        # Upper and lower feathers fill gaps between tiers. Fine side shoots
        # taper away from a central spear instead of lying on a conical shell.
        size=.085+.052*fraction
        slope=1.15-1.96*fraction
        for j,(t,spread,raise_by,sz) in enumerate([
              (.638,-.71,.12,.99),(.675,.74,.04,1.05),(.725,-.34,-.51,.93),(.71,.4,.57,.98),
              (.824,-.61,.02,.78),(.82,.57,-.14,.85),(.81,0,.12,.96)]):
            start=limb(t)
            spread+=rand(-.15,.15)
            off=radial*(1-.5*abs(spread))+side*spread+UP*(slope+raise_by+rand(-.24,.24))
            target=start+off.normalized()*(size*sz*rand(.82,1.11))
            normal=UP*rand(.53,1.07)+radial*rand(.14,.7)+side*rand(-.65,.65)
            if j in (0,1,4,5):normal=side*.24+radial*rand(.4,.85)+UP*rand(.55,1.04)
            spray(start,target,normal,rand(1.12,1.71))
        # A loose skirt of angled sprays falls over the lower whorl. These
        # broad fans show their painted faces towards the edge of the tree.
        for sign in (-1,1):
            t=a+sign*rand(.02,.11)
            upper=h+rand(.025,.055)
            foot=around(t)*radius(upper)*rand(.72,.86)+UP*upper
            end_h=upper-rand(.086,.134)
            lateral=rand(.022,.078)*sign
            tip=around(t)*radius(end_h)*rand(.96,1.02)+UP*end_h+across(t)*lateral
            spray(foot,tip,around(t)+across(t)*rand(-.4,.4),rand(1.25,1.78))
# Straight central leader right up to the star.
for j in range(14):
    a=tau*j/14
    spray(UP*(.596+rand(-.018,.014)),UP*rand(.668,.714)+around(a)*rand(.013,.047),around(a)+across(a)*.36,1.34)
spray(UP*.634,UP*.738,V((0,0,1)),1.12)
limbs.finish('Cedar trunk and branches',wood)

# Draped brass ribbon. Parametric arcs are joined into closed rings around
# the trunk and get an irregular alternation of bright threads and dark hems.
wire=Part()
gold=[(152,92,41),(216,157,76),(255,216,145),(255,237,186),(249,215,151),(195,138,80),(149,96,51)]
bulbs=Part()
lamp_positions=[]
def bulb(pos,size):
    ring0=None
    for l in range(5):
        lat=(l/4-.5)*pi
        ring=[]
        for k in range(7):
            theta=k/7*tau
            p=pos+size*(UP*sin(lat)+around(theta)*cos(lat))
            ring.append(bulbs.point(p,[(232,134,35),(255,207,102),(255,239,179),(255,245,205),(255,210,109)][l]))
        if ring0:
            for j in range(len(ring)):bulbs.face(ring0[j-1],ring0[j],ring[j],ring[j-1])
        ring0=ring
    lamp_positions.append(pos)
def reach(h):
    return radius(max(-.442,h))+.008
for j,(top,num,drop,shift) in enumerate([(.515,3,.068,.19),(.342,5,.092,1.18),(.142,6,.092,-.49),(-.068,7,.117,.28),(-.298,9,.093,.69)]):
    hs=[top+rand(-.042,.042)+.037*sin(tau*i/num+j*3.1) for i in range(num)]
    slack=[rand(.72,1.18)*drop for i in range(num)]
    path=[]
    for k in range(num):
        for s in range(22):
            f=s/22;a=(tau*(k+f)/num)+shift
            h=lerp(hs[k],hs[(k+1)%num],f)-slack[k]*sin(pi*f)**.91
            r=reach(h)+.012*sin(pi*f)-.011*cos(5*a+j)
            point=around(a)*r+UP*h
            path.append(point)
            if s in (4,16) and rng.random()>.12:
                bulb(point+around(a)*.004+UP*.006,rand(.0033,.0055))
    path.append(path[0])
    wire.tube(path,[.00375*(1+.14*sin(i*.18+j)) for i in range(len(path))],gold,len(gold))
for i in range(29):
    h=rand(-.47,.587);a=rand(0,tau)
    bulb(around(a)*(reach(h)+rand(-.029,.004))+UP*h,rand(.0027,.0045))
wire.finish('Five scalloped garlands',jewels)
bulbs.finish('Fairy light glass',jewels)
for i,p in enumerate(lamp_positions):
    marker=obj('Glow_%02d'%i,None,jewels,pivot)
    marker.empty_display_size=.005
    marker.location=bl(p)
# An embossed star with a dark ink rim, a burnished face and a matching back.
star=Part()
height=.774
rose=[(217,168,82),(245,209,127),(184,129,58),(231,181,84),(247,217,146),
      (150,96,40),(243,207,127),(193,135,59),(170,109,48),(228,173,73)]
def contour(i,s,d):
    a=i*pi/5
    r=(.057 if i%2==0 else .0247)*s
    return V((r*sin(a),height+r*cos(a),d))
for sign in [-1,1]:
    for i in range(10):
        j=(i+1)%10
        c=rose[i]
        a=star.point(contour(i,.92,.0042*sign),shade(c,.88))
        b=star.point(contour(j,.92,.0042*sign),shade(c,1.02))
        p=star.point(V((0,height,.020*sign)),shade(c,1.09))
        star.face(a,b,p)
        c0=star.point(contour(i,1,.0041*sign),(74,41,23))
        c1=star.point(contour(j,1,.0041*sign),(78,43,24))
        c2=star.point(contour(j,.92,.0042*sign),(126,75,26))
        c3=star.point(contour(i,.92,.0042*sign),(135,88,35))
        star.face(c0,c1,c2,c3)
        star.tube([contour(i,.89,.0046*sign),V((0,height,.0203*sign))],[.00083,.00038],
                  [(111,68,30),(125,78,30),(106,66,28)],3)
        if sign==1:
            star.face(c0,c1,star.point(contour(j,1,-.0041),(162,101,42)),star.point(contour(i,1,-.0041),(116,70,30)))
star.tube([V((0,.695,0)),V((0,.742,0))],[.006,.006],gold)
star.finish('Folded gilt star',jewels)
# Preserve every front branch's screen-space location from the original
# artwork. Each hook now lives on a physical branch with its own depth.
anchors=sorted([o for o in loaded.objects if o.name.startswith('GuestAnchor_')],key=lambda o:o.name)
assert len(anchors)==12
for old_anchor in anchors:old_anchor.name='Reference.'+old_anchor.name
sprig=Part()
for index in range(24):
    original=web(anchors[index%12].location)
    u=.5+original.x/(.5*aspect*(4-original.z))
    v=.5-original.y/(.5*(4-original.z))
    sign=1 if index<12 else -1
    if index>=12:u=1-u
    if index==22:u,v=.341,.708
    d=.20
    for _ in range(7):
        point=at(u,v,d)
        r=reach(point.y-.051)+.030
        d=sqrt(max(.001,r*r-point.x*point.x))
    target=at(u,v,d)
    p=V((target.x*sign,target.y,target.z*sign))
    marker=obj('GuestAnchor_%02d'%(index+1),None,hooks,pivot)
    marker.location=bl(p);marker.empty_display_type='CIRCLE';marker.empty_display_size=.008
    radial=V((p.x,0,p.z)).normalized()
    axis=UP.cross(radial)
    base=p-radial*.149+UP*.027
    sprig.tube([base,p-radial*.043+UP*.011,p],[.006,.004,.0023],bark,5)
    for k in [-2,-1,0,1,2]:
        spray(p-radial*(.089+abs(k)*.016)+UP*.018,p+axis*(k*.022)+UP*(abs(k)*.019+.003)-radial*(.012+.011*abs(k)),
              UP*.66+axis*(.69 if k%2 else -.62)+radial*.2,1.35)
    # Copy the source's individually drawn needle triangles, oriented over
    # the end of the new twig. The hook itself is the exact twig endpoint.
    old=next(o for o in loaded.objects if o.name=='GuestSprig_%02d'%(index%12+1))
    start=len(sprig.verts)
    for vert in old.data.vertices:
        t=web(vert.co)-original
        q=p+axis*(t.x*.58*sign)+UP*t.y*.71-radial*abs(t.x)*.87+radial*t.z
        sprig.point(q,shade((42,66,46),rand(.72,1.21)))
    for face in old.data.polygons:sprig.face(*(start+i for i in face.vertices))
sprig.finish('Twenty-four hanging sprigs',hooks)
camera_data=bpy.data.cameras.new('Portrait lens')
camera=obj('Landing camera',camera_data,room)
camera.location=(0,-4,0)
camera.rotation_euler=V((0,1,0)).to_track_quat('-Z','Y').to_euler()
camera.data.sensor_fit='VERTICAL';camera.data.sensor_height=32;camera.data.lens=64
scene.camera=camera;scene.render.resolution_x=1068;scene.render.resolution_y=1910
scene.render.resolution_percentage=100
scene.view_settings.view_transform='Standard'
scene.render.engine='CYCLES'
scene.cycles.samples=3
scene.world=bpy.data.worlds.new('Painted interior')
scene.world.color=(.007,.015,.019)
bpy.context.view_layer.update()
for s in bpy.context.screen.areas if bpy.context.screen else []:
    if s.type=='VIEW_3D':
        s.spaces.active.region_3d.view_perspective='CAMERA'
        s.spaces.active.overlay.show_overlays=False
        s.spaces.active.shading.color_type='VERTEX'
bpy.context.preferences.filepaths.save_version=0
bpy.data.libraries.write(str(dest), {scene}, fake_user=True, compress=True)
bpy.ops.export_scene.gltf(filepath=str(glb),export_format='GLB',export_normals=False,export_all_vertex_colors=True,
                         use_active_scene=True,export_cameras=False,export_animations=False,export_apply=False,
                         export_yup=True,export_image_format='AUTO')
# Convert Blender's vertex-painted emission shader to glTF's unlit material.
# Blender 5.2 reserves COLOR_0 for the base and can put the pigment in COLOR_1.
import struct,json
raw=glb.read_bytes()
end=20+struct.unpack_from('<I',raw,12)[0]
data=json.loads(raw[20:end])
for mesh in data['meshes']:
    for prim in mesh['primitives']:
        attrs=prim['attributes']
        if 'COLOR_1' in attrs:attrs['COLOR_0']=attrs.pop('COLOR_1')
        assert 'COLOR_0' in attrs
for mat in data['materials']:
    pbr={'baseColorFactor':[1,1,1,1]}
    if mat['name']=='Printed room':pbr['baseColorTexture']=mat.pop('emissiveTexture')
    mat.pop('emissiveFactor',None)
    mat['pbrMetallicRoughness']=pbr
    mat['extensions']={'KHR_materials_unlit':{}}
data['extensionsUsed']=list(dict.fromkeys(data.get('extensionsUsed',[])+['KHR_materials_unlit']))
assert sum(n.get('name','').startswith('GuestAnchor_') for n in data['nodes'])==24
json_bytes=json.dumps(data,separators=(',',':')).encode()
json_bytes+=b' '*(-len(json_bytes)%4)
body=raw[end:]
glb.write_bytes(struct.pack('<4sIII4s',b'glTF',2,20+len(json_bytes)+len(body),len(json_bytes),b'JSON')+json_bytes+body)
print('Built',dest.name,'and',glb.name,'with 24 hooks,',len(lamp_positions),'lights,',sum(t[1] for t in tiers),'branches')
