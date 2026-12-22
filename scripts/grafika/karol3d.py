# Grafiki 3D gry (Karol w 7 pozach, przycisk „Znam!”, krzyżyk, puchar, ikony) renderowane w Blenderze (Cycles, CPU).
# Uruchom: pip install bpy (Python 3.13), potem: python karol3d.py <poza|buzzer|buzzer-down|x|puchar|tv|telefon> [skala] [próbki]
# Pozy: smile talk1 talk2 blink happy sad wave. PNG trafiają do ./render, do gry wchodzą jako webp (assets/images/show).
import bpy, math, sys, os
from mathutils import Vector, Matrix
OUT=os.path.abspath('render'); os.makedirs(OUT,exist_ok=True)
what=sys.argv[1]; res=float(sys.argv[2]) if len(sys.argv)>2 else 1; samples=int(sys.argv[3]) if len(sys.argv)>3 else 48
bpy.ops.wm.read_factory_settings(use_empty=True)
S=bpy.context.scene
S.render.engine='CYCLES'; S.cycles.device='CPU'; S.cycles.samples=samples; S.cycles.use_denoising=True
S.cycles.max_bounces=6
S.render.film_transparent=True; S.render.image_settings.file_format='PNG'; S.render.image_settings.color_mode='RGBA'
S.view_settings.view_transform='Standard'
try: S.view_settings.look='Medium High Contrast'
except Exception as e: print(e)
S.view_settings.exposure=-.55
FRONT=420
def hexc(h):
    c=[int(h[i:i+2],16)/255 for i in (1,3,5)]
    return [x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in c]+[1]
def mat(name,col,rough=.4,metal=0,emit=None,es=0,coat=0,sheen=0,sheencol=None,bump=0,bscale=60):
    m=bpy.data.materials.new(name); m.use_nodes=True; n=m.node_tree.nodes; b=n['Principled BSDF']
    b.inputs['Base Color'].default_value=hexc(col); b.inputs['Roughness'].default_value=rough; b.inputs['Metallic'].default_value=metal
    if emit: b.inputs['Emission Color'].default_value=hexc(emit); b.inputs['Emission Strength'].default_value=es
    b.inputs['Coat Weight'].default_value=coat; b.inputs['Coat Roughness'].default_value=.08
    if sheen:
        b.inputs['Sheen Weight'].default_value=sheen; b.inputs['Sheen Tint'].default_value=hexc(sheencol or col); b.inputs['Sheen Roughness'].default_value=.4
    if bump:
        t=n.new('ShaderNodeTexNoise'); t.inputs['Scale'].default_value=bscale
        bp=n.new('ShaderNodeBump'); bp.inputs['Strength'].default_value=bump
        m.node_tree.links.new(t.outputs[0],bp.inputs['Height']); m.node_tree.links.new(bp.outputs[0],b.inputs['Normal'])
    return m
GOLD=mat('gold','#f0b43c',.2,1); GOLDS=mat('golds','#ffd27a',.32,1)
NAVY=mat('navy','#12245e',.3,.2,coat=1); MESH=mat('mesh','#8fb0ff',.25,1)
WHITE=mat('white','#ffffff',.18,coat=1); BLACK=mat('black','#06070d',.12,coat=1)
RED=mat('red','#c3121f',.25,coat=1); VEL=mat('velvet','#8d0f22',.75,sheen=1,sheencol='#ff7a7a',bump=.15,bscale=90)
SAT=mat('satin','#0a0c18',.28,.1,coat=.4); SHIRT=mat('shirt','#f7f4ee',.6); GLOVE=mat('glove','#ffffff',.55,sheen=.4,sheencol='#ffffff')
MOUTH=mat('mouth','#3a0410',.4); TONG=mat('tongue','#ff5a6b',.35,coat=.5); BULB=mat('bulb','#fff0c0',.3,emit='#ffd98a',es=6); CARD=mat('card','#1c46c4',.4,coat=.4)
def sm(o,m,sub=0):
    o.data.materials.clear(); o.data.materials.append(m)
    if hasattr(o.data,'polygons'):
        for p in o.data.polygons: p.use_smooth=True
    if sub:
        k=o.modifiers.new('s','SUBSURF'); k.levels=sub; k.render_levels=sub
    return o
def sph(loc,sc,m,rot=(0,0,0),seg=64):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg,ring_count=seg//2,location=loc,rotation=rot); o=bpy.context.object
    o.scale=sc if hasattr(sc,'__len__') else (sc,)*3; return sm(o,m)
def cyl(loc,r,d,m,rot=(0,0,0),bev=.02,v=96):
    bpy.ops.mesh.primitive_cylinder_add(vertices=v,radius=r,depth=d,location=loc,rotation=rot); o=bpy.context.object; sm(o,m)
    if bev:
        b=o.modifiers.new('b','BEVEL'); b.width=bev; b.segments=5; b.limit_method='ANGLE'
        o.modifiers.new('w','WEIGHTED_NORMAL')
    return o
def tor(loc,R,r,m,rot=(0,0,0)):
    bpy.ops.mesh.primitive_torus_add(major_radius=R,minor_radius=r,major_segments=96,minor_segments=24,location=loc,rotation=rot); return sm(bpy.context.object,m)
def curve(pts,r,m,radii=None,closed=False,fill=False,ext=0,bev=0):
    c=bpy.data.curves.new('c','CURVE'); c.dimensions='2D' if fill else '3D'
    sp=c.splines.new('POLY' if fill else 'NURBS'); sp.points.add(len(pts)-1)
    for i,p in enumerate(pts):
        sp.points[i].co=(*p,1); sp.points[i].radius=radii[i] if radii else 1
    sp.use_cyclic_u=closed or fill
    if not fill: sp.use_endpoint_u=True; sp.order_u=4; c.resolution_u=24; c.bevel_depth=r; c.bevel_resolution=8; c.use_fill_caps=True
    else: c.fill_mode='BOTH'; c.extrude=ext; c.bevel_depth=bev; c.bevel_resolution=5
    o=bpy.data.objects.new('c',c); S.collection.objects.link(o); c.materials.append(m); return o
def star(loc,R,m,ext=.05,bev=.05,rot=(math.pi/2,0,0),inner=.5):
    pts=[]
    for i in range(10):
        a=math.pi/2+i*math.pi/5; r=R if i%2==0 else R*inner
        pts.append((r*math.cos(a),r*math.sin(a),0))
    o=curve(pts,0,m,fill=True,ext=ext,bev=bev); o.location=loc; o.rotation_euler=rot; return o
def area(loc,target,size,power,col):
    l=bpy.data.lights.new('l','AREA'); l.energy=power; l.size=size; l.color=hexc(col)[:3]
    o=bpy.data.objects.new('l',l); S.collection.objects.link(o); o.location=loc
    o.rotation_euler=(Vector(target)-Vector(loc)).to_track_quat('-Z','Y').to_euler(); return o
def cam(loc,target,lens,w,h):
    c=bpy.data.cameras.new('c'); c.lens=lens; o=bpy.data.objects.new('c',c); S.collection.objects.link(o); o.location=loc
    o.rotation_euler=(Vector(target)-Vector(loc)).to_track_quat('-Z','Y').to_euler(); S.camera=o
    S.render.resolution_x=int(w*res); S.render.resolution_y=int(h*res)
def world(col,st):
    w=bpy.data.worlds.new('w'); S.world=w; w.use_nodes=True; b=w.node_tree.nodes['Background']; b.inputs[0].default_value=hexc(col); b.inputs[1].default_value=st
def render(n):
    c=S.camera.location; area(tuple(Vector(c)*1.15+Vector((0,0,2.2))),(0,0,1),9,FRONT,'#fff3dc'); area((-9,-7,1),(0,0,1),6,FRONT*.5,'#ffe2b0'); area((9,-7,1),(0,0,1),6,FRONT*.5,'#ffe2b0')
    S.render.filepath=f'{OUT}/{n}.png'; bpy.ops.render.render(write_still=True); print('OK',n,flush=True)
def group(objs,piv,rot,loc=(0,0,0),scale=1):
    e=bpy.data.objects.new('e',None); S.collection.objects.link(e); e.location=piv
    bpy.context.view_layer.update()
    for o in objs:
        if o.parent is None: o.parent=e; o.matrix_parent_inverse=e.matrix_world.inverted()
    e.rotation_euler=rot; e.location=Vector(piv)+Vector(loc); e.scale=(scale,)*3; return e

def karol(pose):
    world('#3a56b0',.55)
    area((-3.5,-6,5),(0,0,1.6),3,620,'#fff0d8')      # klucz
    area((4.5,-3,3),(0,0,1.8),2.5,260,'#ffb36b')
    area((-4,3.5,4),(0,0,2),2,700,'#5b8cff')          # kontra niebieska
    area((4,3.5,4.5),(0,0,2),2,620,'#ffcf7a')         # kontra złota
    area((0,-5,-1.5),(0,0,1),3,60,'#ff9a5a')
    H=[] ; C=Vector((0,0,2.55)); R=1.0
    H.append(sph(C,R*.985,NAVY))
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4,radius=R*1.0,location=C); o=bpy.context.object
    # wycięcie siatki na twarz
    import bmesh
    bm=bmesh.new(); bm.from_mesh(o.data)
    dele=[f for f in bm.faces if (lambda c:c.y<-.35 and (c.x/.80)**2+((c.z+.06)/.62)**2<1)(f.calc_center_median())]
    bmesh.ops.delete(bm,geom=dele,context='FACES'); bm.to_mesh(o.data); bm.free()
    sm(o,MESH); w=o.modifiers.new('w','WIREFRAME'); w.thickness=.022; H.append(o)
    # twarz: gładka maska
    F=mat('face','#1b3a9a',.28,coat=1)
    import bmesh as _b
    bpy.ops.mesh.primitive_uv_sphere_add(segments=160,ring_count=80,location=C); o=bpy.context.object
    bm=_b.new(); bm.from_mesh(o.data)
    dele=[f for f in bm.faces if not (lambda c:c.y<-.2 and (c.x/.80)**2+((c.z+.06)/.62)**2<1)(f.calc_center_median())]
    _b.ops.delete(bm,geom=dele,context='FACES'); bm.to_mesh(o.data); bm.free(); sm(o,F); o.scale=(1.005,)*3; H.append(o)
    # złota ramka twarzy
    pts=[]
    for i in range(48):
        a=2*math.pi*i/48; x=.80*math.cos(a); z=-.06+.62*math.sin(a); y=-math.sqrt(max(.01,1.0-x*x-z*z)); pts.append(tuple(C+Vector((x,y,z))*1.0))
    H.append(curve(pts,.035,GOLD,closed=True))
    H.append(tor(C+Vector((0,0,-.80)),.62,.085,GOLD))
    H.append(tor(C+Vector((0,0,.0)),1.0,.0001,GOLD))
    # gwiazda
    H.append(star(C+Vector((0,0,1.36)),.44,GOLD,.05,.07)); H.append(cyl(C+Vector((0,0,1.02)),.09,.18,GOLD))
    def on(x,z,k=1.0): return C+Vector((x,-math.sqrt(max(0,1-x*x-z*z)),z))*k
    def nrm(p): return (p-C).to_track_quat('Z','Y').to_euler()
    arc=pose in('happy',); shut=pose in('blink',)
    for s in(-1,1):
        p=on(.31*s,.13,.985)
        if arc or shut:
            pts=[tuple(on(.31*s+.19*t,.13+((.12*(1-t*t)-.02) if arc else -.07*(1-t*t)),1.02)) for t in[-1,-.66,-.33,0,.33,.66,1]]
            H.append(curve(pts,.04,WHITE))
        else:
            e=sph(p,(.21,.255,.09),WHITE,nrm(p)); H.append(e)
            dx,dz=(.02,-.10) if pose=='sad' else (0.035,-.01)
            q=on(.31*s+dx-.03*s,.13+dz,1.052); H.append(sph(q,(.115,.135,.04),BLACK,nrm(q)))
            q=on(.31*s+dx-.03*s-.04,.13+dz+.055,1.09); H.append(sph(q,(.036,.036,.015),mat('hl','#ffffff',.1,emit='#ffffff',es=2.5),nrm(q)))
        lift={'sad':(.02,.17),'happy':(.17,.02)}.get(pose,(.09,.03))
        b0=on((.31-.18)*s,.40+(lift[1] if pose=='sad' else lift[0]*.5),1.04); b1=on(.31*s,.45+lift[0]*.7,1.045); b2=on((.31+.19)*s,.38+(lift[0]*.2 if pose!='sad' else -.06),1.04)
        H.append(curve([tuple(b0),tuple((b0+b1)/2+Vector((0,-.02,.02))),tuple(b1),tuple((b1+b2)/2+Vector((0,-.02,.02))),tuple(b2)],.05,GOLDS,radii=[.6,1,1.15,1,.5]))
        q=on(.56*s,-.16,.99); H.append(sph(q,(.12,.075,.03),mat('ch','#ff6f8f',.5,emit='#ff4f77',es=.25),nrm(q)))
    # usta
    def mouth(w,top,bot,zc):
        n=40; ring=[]
        for i in range(n):
            a=2*math.pi*i/n; x=w*math.cos(a); s=math.sin(a); z=zc+(top*s if s>0 else bot*s)-.05*(1-(x/w)**2)+.05
            ring.append((x,z))
        import bmesh as B
        me=bpy.data.meshes.new('m'); bm=B.new(); c0=bm.verts.new(on(0,zc-.02,1.012)); prev=None; rs=[]
        for k in(.33,.66,1): rs.append([bm.verts.new(on(x*k,zc+(z-zc)*k,1.012)) for x,z in ring])
        for i in range(n):
            j=(i+1)%n; bm.faces.new((c0,rs[0][i],rs[0][j]))
            for a,b in((0,1),(1,2)): bm.faces.new((rs[a][i],rs[b][i],rs[b][j],rs[a][j]))
        bm.normal_update(); bm.to_mesh(me); o=bpy.data.objects.new('m',me); S.collection.objects.link(o); sm(o,MOUTH); H.append(o)
        H.append(curve([tuple(on(x,z,1.015)) for x,z in ring],.022,GOLDS,closed=True))
        # zęby i język
        t=[(x,z) for x,z in ring if z>zc+top*.35]; 
        if t:
            H.append(curve([tuple(on(-w*.68+2*w*.68*i/8,zc+top*.62,1.016)) for i in range(9)],.045 if bot>.12 else .028,WHITE,radii=[.4,.9,1,1,1,1,1,.9,.4]))
        q=on(0,zc-bot*.62,1.0); H.append(sph(q,(w*.5,bot*.34,.035),TONG,nrm(q)))
    if pose in('smile','blink','wave'):
        H.append(curve([tuple(on(.30*t,-.30-.13*(1-t*t),1.02)) for t in[-1,-.75,-.4,0,.4,.75,1]],.036,WHITE,radii=[.5,.9,1,1,1,.9,.5]))
    elif pose=='talk1': mouth(.21,.06,.12,-.33)
    elif pose=='talk2': mouth(.27,.09,.22,-.30)
    elif pose=='happy': mouth(.34,.07,.27,-.24)
    elif pose=='sad':
        H.append(curve([tuple(on(.21*t,-.47+.10*(1-t*t),1.02)) for t in[-1,-.6,0,.6,1]],.036,WHITE,radii=[.5,1,1,1,.5]))
    tilt={'smile':(0,.03,.05),'talk1':(0,.03,.05),'talk2':(-.05,.05,.05),'blink':(0,.03,.05),'happy':(-.12,-.09,0),'sad':(.14,.13,.06),'wave':(0,-.08,.05)}[pose]
    group(H,(0,0,1.7),tilt)
    # szyja + tułów
    cyl((0,0,1.62),.2,.4,GOLD)
    tor((0,0,1.52),.27,.06,SHIRT)
    prof=[(-1.0,.86,.60),(-.4,.84,.58),(.2,.88,.58),(.7,.95,.56),(1.05,.93,.50),(1.28,.70,.42),(1.42,.36,.32),(1.47,.24,.26)]
    import bmesh as B
    def tx(z):
        for a,b in zip(prof,prof[1:]):
            if a[0]<=z<=b[0]:
                t=(z-a[0])/(b[0]-a[0]); t=t*t*(3-2*t) if False else t; return a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t
        return prof[-1][1:]
    me=bpy.data.meshes.new('t'); bm=B.new(); rings=[]
    for z,rx,ry in prof: rings.append([bm.verts.new((rx*math.cos(2*math.pi*i/48),ry*math.sin(2*math.pi*i/48),z)) for i in range(48)])
    for a,b in zip(rings,rings[1:]):
        for i in range(48): bm.faces.new((a[i],a[(i+1)%48],b[(i+1)%48],b[i]))
    bm.normal_update(); bm.to_mesh(me); o=bpy.data.objects.new('t',me); S.collection.objects.link(o); sm(o,VEL,2)
    def front(x,z,k=1.0):
        rx,ry=tx(z); return (x,-ry*math.sqrt(max(.02,1-(x/rx)**2))*k,z)
    def patch(poly,m,k,n=14):  # powierzchnia rozpięta między lewą i prawą krawędzią wzdłuż z
        me=bpy.data.meshes.new('p'); bm=B.new(); g=[]
        for l,r,z in poly: g.append([bm.verts.new(front(l+(r-l)*i/n,z,k)) for i in range(n+1)])
        for a,b in zip(g,g[1:]):
            for i in range(n): bm.faces.new((a[i],a[i+1],b[i+1],b[i]))
        bm.normal_update(); bm.to_mesh(me); o=bpy.data.objects.new('p',me); S.collection.objects.link(o); sm(o,m)
        so=o.modifiers.new('so','SOLIDIFY'); so.thickness=.035; so.offset=0; bb=o.modifiers.new('b','BEVEL'); bb.width=.012; bb.segments=3; bb.limit_method='ANGLE'; return o
    zs=[-.15+i*(1.40+.15)/16 for i in range(17)]
    patch([(-.02-.30*((z+.15)/1.55),.02+.30*((z+.15)/1.55),z) for z in zs],SHIRT,1.02)
    for s in(-1,1):
        def lap(z):
            t=(z+.2)/1.6; inn=.02+.30*max(0,t); wid=.05+.34*max(0,min(1,t/.72)) if t<.72 else .39-.75*(t-.72)
            return inn,max(inn+.03,inn+wid)
        rows=[]
        for i in range(17):
            z=-.2+i*1.58/16; a,b=lap(z); rows.append((a*s,b*s,z) if s>0 else (b*s,a*s,z))
        patch(rows,SAT,1.07)
    for z in(.35,.0): sph(front(0,z,1.08),(.045,.03,.045),GOLD)
    # muszka
    for s in(-1,1):
        o=sph((.21*s,-.47,1.33),(.22,.09,.155),GOLDS if False else RED); 
    sph((0,-.50,1.33),(.08,.085,.085),GOLD)
    # poszetka
    o=star((.60,-.52,.83),.12,GOLD,.01,.02,(math.pi/2,0,.35))
    # ręce
    def arm(s,el,ha,kind):
        sh=(.62*s,0,1.02); sph((.74*s,0,1.0),(.235,.235,.235),VEL)
        mid1=tuple((Vector(sh)*.5+Vector(el)*.5)); 
        curve([sh,mid1,el,tuple(Vector(el)*.45+Vector(ha)*.55),ha],.225,VEL,radii=[1.05,1,1,.9,.82])
        d=(Vector(ha)-Vector(el)).normalized(); q=d.to_track_quat('Z','Y'); h=Vector(ha)
        cyl(h+d*.02,.20,.10,SHIRT,q.to_euler()); 
        L=[]
        c=h+d*.24; L.append(sph(c,(.19,.15,.22),GLOVE,q.to_euler()))
        X=q@Vector((1,0,0)); 
        for i,(off,ln) in enumerate(((-.13,.20),(-.045,.25),(.045,.24),(.13,.18))):
            sp=.0 if kind=='hold' else off*1.1
            a=c+X*off+d*.12; b=a+d*ln*(.7 if kind=='hold' else 1.15)+X*sp
            if kind=='hold': b+=Vector((0,-.10,0))
            L.append(curve([tuple(a),tuple((a+b)/2),tuple(b)],.062,GLOVE,radii=[1,1.05,.9])); L.append(sph(b,.057,GLOVE))
        t0=c+X*(-.13*s); t1=t0+X*(-.17*s)+d*.13; L.append(curve([tuple(t0),tuple((t0+t1)/2),tuple(t1)],.065,GLOVE)); L.append(sph(t1,.06,GLOVE))
    if pose=='happy':
        arm(-1,(-1.35,-.15,1.15),(-1.45,-.25,2.0),'open'); arm(1,(1.35,-.15,1.15),(1.45,-.25,2.0),'open')
    elif pose=='wave':
        arm(-1,(-1.35,-.15,1.05),(-1.52,-.3,1.85),'open'); arm(1,(1.12,-.25,.25),(.50,-.80,.42),'hold')
    elif pose=='sad':
        arm(-1,(-1.18,-.3,.20),(-.62,-.80,.15),'hold'); arm(1,(1.18,-.3,.20),(.62,-.80,.15),'hold')
    else:
        arm(-1,(-1.22,-.3,.35),(-1.30,-.75,.95) if pose!='talk2' else (-1.38,-.75,1.05),'open'); arm(1,(1.12,-.25,.25),(.50,-.80,.42),'hold')
    if pose not in('happy','sad'):
        bpy.ops.mesh.primitive_cube_add(location=(.18,-.93,.52),rotation=(-.25,.12,.1)); o=bpy.context.object; o.scale=(.30,.025,.40); sm(o,CARD)
        for p in o.data.polygons: p.use_smooth=False
        b=o.modifiers.new('b','BEVEL'); b.width=.02; b.segments=3
        star((.165,-.985,.53),.17,GOLD,.004,.012,(math.pi/2-.25,.12,.1))
    cam((0,-9.6,2.0),(0,0,1.80),60,760,900)

def buzzer(down):
    world('#4a62b8',.6)
    area((-3,-4,6),(0,0,0),3,520,'#fff4e0'); area((4,2,4),(0,0,0),2,320,'#ffb36b'); area((-4,4,3),(0,0,0),2,260,'#6b9aff')
    cyl((0,0,-.25),1.62,.5,mat('base','#101a3e',.35,.6,coat=1),bev=.12); tor((0,0,.02),1.42,.13,GOLD); tor((0,0,-.30),1.63,.07,GOLD)
    n=20
    for i in range(n):
        a=2*math.pi*i/n; sph((1.42*math.cos(a),1.42*math.sin(a),.13),.075,BULB,seg=24)
    z=-.28 if down else 0
    R2=mat('btn','#e0121f',.16,coat=1,emit='#ff2a2a',es=.9 if down else .08)
    cyl((0,0,.12+z),1.18,.5,R2,bev=.1); sph((0,0,.34+z),(1.10,1.10,.42),R2,seg=128)
    cam((0,-4.6,7.4),(0,-.06,0),58,720,660)
def ex():
    world('#4a62b8',.5); area((-3,-6,5),(0,0,0),3,700,'#fff0e0'); area((4,-2,4),(0,0,0),2,400,'#ff9a6b'); area((-3,4,2),(0,0,0),2,300,'#6b9aff')
    R2=mat('x','#e30f1c',.2,coat=1,emit='#ff1a1a',es=.12)
    for g,(m,w,dy) in enumerate(((GOLD,.47,.12),(R2,.33,-.1))):
        for s in(-1,1):
            bpy.ops.mesh.primitive_cube_add(size=1,location=(0,dy-(.004 if s>0 else 0),0),rotation=(0,s*math.pi/4,0)); o=bpy.context.object
            o.scale=(w*1.5,.42,2.72 if g==0 else 2.52); bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); sm(o,m)
            b=o.modifiers.new('b','BEVEL'); b.width=.12; b.segments=6; o.modifiers.new('w','WEIGHTED_NORMAL')
    cam((-.5,-7,.5),(0,0,0),70,520,520)
def trophy():
    world('#4a62b8',.7); area((-3,-6,5),(0,0,1),3,600,'#fff0d8'); area((4,-3,3),(0,0,1),2,350,'#ff9a5a'); area((-4,3,4),(0,0,1),2,500,'#6b9aff')
    prof=[(.0,.55),(.30,.60),(.62,.80),(.86,1.15),(.95,1.6),(.98,2.05),(1.05,2.12),(1.0,2.16),(.90,2.08),(.86,1.6),(.7,1.1),(.0,.8)]
    me=bpy.data.meshes.new('t'); import bmesh as B; bm=B.new(); vs=[bm.verts.new((r,0,z)) for r,z in prof]
    es=[bm.edges.new((a,b)) for a,b in zip(vs,vs[1:])]
    B.ops.spin(bm,geom=vs+es,angle=2*math.pi,steps=96,axis=(0,0,1),cent=(0,0,0),use_merge=True); B.ops.remove_doubles(bm,verts=bm.verts,dist=.0005); B.ops.recalc_face_normals(bm,faces=bm.faces); bm.to_mesh(me)
    o=bpy.data.objects.new('t',me); S.collection.objects.link(o); sm(o,GOLD,1)
    for s in(-1,1): curve([(.86*s,0,1.95),(1.35*s,0,2.05),(1.55*s,0,1.6),(1.25*s,0,1.15),(.72*s,0,1.02)],.085,GOLD)
    cyl((0,0,.36),.14,.5,GOLD); sph((0,0,.42),(.24,.24,.12),GOLD); cyl((0,0,.08),.48,.14,GOLD,bev=.05); cyl((0,0,-.22),.66,.5,mat('b','#8d0f22',.25,coat=1),bev=.06); cyl((0,0,-.5),.78,.12,GOLD,bev=.04)
    star((0,-.93,1.5),.42,RED,.02,.05); star((0,-.62,-.22),.0001,GOLD)
    cam((0,-8.5,2.0),(0,0,.82),66,640,720)
def tvico():
    world('#4a62b8',.6); area((-3,-6,5),(0,0,0),3,520,'#fff0d8'); area((4,-3,3),(0,0,0),2,300,'#ff9a5a'); area((-4,3,4),(0,0,0),2,400,'#6b9aff')
    L=[]
    def box(loc,sc,m,bev):
        bpy.ops.mesh.primitive_cube_add(size=1,location=loc); o=bpy.context.object; o.scale=sc; bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); sm(o,m)
        b=o.modifiers.new('b','BEVEL'); b.width=bev; b.segments=6; o.modifiers.new('w','WEIGHTED_NORMAL'); L.append(o); return o
    box((0,0,0),(3.3,.34,2.05),GOLD,.13); box((0,-.13,0),(2.86,.2,1.62),mat('scr','#0b2bb8',.12,coat=1,emit='#1546ff',es=.9),.05)
    P=[]
    for i in range(11): P+= [(-1.5+.3*i,.92),(-1.5+.3*i,-.92)]
    for i in range(1,6): P+=[(-1.54,-.92+.306*i),(1.54,-.92+.306*i)]
    for x,z in P: L.append(sph((x,-.2,z),.052,BULB,seg=24))
    L.append(star((0,-.27,0),.5,GOLD,.02,.05)); box((0,0,-1.2),(.4,.25,.35),GOLD,.05); box((0,0,-1.4),(1.5,.55,.12),GOLD,.05)
    group(L,(0,0,0),(0,0,-.22)); cam((0,-9,1.0),(0,0,-.12),70,640,520)
def phoneico():
    world('#4a62b8',.6); area((-3,-6,5),(0,0,0),3,520,'#fff0d8'); area((4,-3,3),(0,0,0),2,300,'#ff9a5a'); area((-4,3,4),(0,0,0),2,400,'#6b9aff')
    L=[]
    def box(loc,sc,m,bev):
        bpy.ops.mesh.primitive_cube_add(size=1,location=loc); o=bpy.context.object; o.scale=sc; bpy.ops.object.transform_apply(location=False,rotation=False,scale=True); sm(o,m)
        b=o.modifiers.new('b','BEVEL'); b.width=bev; b.segments=8; o.modifiers.new('w','WEIGHTED_NORMAL'); L.append(o); return o
    box((0,0,0),(1.42,.24,2.7),GOLD,.115); box((0,-.10,0),(1.24,.12,2.5),mat('scr','#0b2bb8',.12,coat=1,emit='#1546ff',es=.8),.055)
    L.append(cyl((0,-.2,-.25),.46,.14,GOLD,(math.pi/2,0,0),bev=.05)); L.append(sph((0,-.28,-.25),(.38,.13,.38),mat('b','#e0121f',.16,coat=1,emit='#ff2a2a',es=.4)))
    L.append(star((0,-.18,.68),.27,GOLD,.01,.03))
    group(L,(0,0,0),(0,.12,.28)); cam((0,-9,1.0),(0,0,0),82,460,520)
if what in('buzzer','buzzer-down','puchar','tv','telefon'):
    b=GOLD.node_tree.nodes['Principled BSDF']; b.inputs['Emission Color'].default_value=hexc('#b86a08'); b.inputs['Emission Strength'].default_value=.55 if what in('tv','telefon') else .28
F={'buzzer':lambda:buzzer(0),'buzzer-down':lambda:buzzer(1),'x':ex,'puchar':trophy,'tv':tvico,'telefon':phoneico}
if what in F: F[what](); render(what)
else: karol(what); render('karol-'+what)
