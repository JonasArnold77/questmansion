// 3D-Ansicht für Quest Mansion.
// Möbel, Gartenobjekte und der Mineneingang sind echte 3D-Modelle aus Blender (assets/haus3d.glb, gebaut von
// blender/build_models.py). Sie liegen als durchsichtige Ebene zwischen dem gezeichneten Haus und den Beschriftungen.
//
// Der Blick bleibt der schräge von oben: eine Kamera ohne Fluchtpunkt, 30 Grad über der Waagerechten.
// Umrechnung aus den Bildpunkten der 2D-Welt:  x = x,  Tiefe z = 2 * y am Boden,  Höhe = Bildpunkte * 1.155.
// So landet jedes Modell genau dort, wo vorher das gezeichnete Möbel stand.
// three.js kommt aus vendor/three.bundle.min.js. Liegt die Datei nicht daneben (so in der Online-Fassung),
// wird dieselbe Version von jsDelivr geladen.
const CDN = 'https://cdn.jsdelivr.net/npm/three@0.188.0';
async function loadThree(){
  try { return await import('./vendor/three.bundle.min.js'); }
  catch (e) {
    const [T, G, B] = await Promise.all([import(CDN + '/+esm'), import(CDN + '/examples/jsm/loaders/GLTFLoader.js/+esm'), import(CDN + '/examples/jsm/utils/BufferGeometryUtils.js/+esm')]);
    return Object.assign({}, T, {GLTFLoader:G.GLTFLoader, mergeGeometries:B.mergeGeometries});
  }
}

const COS = Math.cos(Math.PI / 6), SIN = .5, HS = 1 / COS;
const PART = /__([a-z]+)_\d+$/;          // bewegliche Teile heißen modell__art_nummer

export async function init(api){
  const {
    Scene, OrthographicCamera, WebGLRenderer, Group, Mesh, PlaneGeometry, BoxGeometry, CircleGeometry, BufferAttribute,
    MeshLambertMaterial, MeshBasicMaterial, ShadowMaterial, SpriteMaterial, Sprite, CanvasTexture, Vector3, Matrix4,
    HemisphereLight, DirectionalLight, PCFShadowMap, SRGBColorSpace, AdditiveBlending, GLTFLoader, mergeGeometries
  } = await loadThree();
  const LDIR = new Vector3(-.3, .86, .42).normalize();   // Licht von vorn links oben
  const renderer = new WebGLRenderer({canvas:api.canvas, alpha:true, antialias:true, powerPreference:'high-performance'});
  renderer.setClearColor(0x000000, 0);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = PCFShadowMap;
  let dead = false;
  api.canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); dead = true; if (api.lost) api.lost(); });

  const scene = new Scene(), cam = new OrthographicCamera(-1, 1, 1, -1, 10, 9000);
  scene.add(new HemisphereLight(0xffffff, 0x9a94b8, Math.PI * .62));
  const sun = new DirectionalLight(0xfff4e0, Math.PI * .8);
  sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -.0004; sun.shadow.normalBias = 1.2;
  scene.add(sun, sun.target);

  /* ---------- Modelle laden und je Materialart zu einer Geometrie zusammenfassen ---------- */
  const gltf = await new GLTFLoader().loadAsync(new URL('./assets/haus3d.glb', import.meta.url).href);
  gltf.scene.updateMatrixWorld(true);
  const MAT = {
    c:new MeshLambertMaterial({vertexColors:true}),
    e:new MeshBasicMaterial({vertexColors:true}),
    a:new MeshLambertMaterial({vertexColors:true, transparent:true, opacity:.4, depthWrite:false})
  };
  const S100 = new Matrix4().makeScale(100, 100, 100), tmp = new Matrix4(), lib = {};
  function bake(obj){
    const inv = new Matrix4().copy(obj.matrixWorld).invert(), bins = {c:[], e:[], a:[]};
    const visit = o => {
      if (o !== obj && PART.test(o.name)) return;
      if (o.isMesh){
        const geo = o.geometry.clone();
        for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal') geo.deleteAttribute(k);
        geo.applyMatrix4(tmp.multiplyMatrices(inv, o.matrixWorld).premultiply(S100));
        const n = geo.attributes.position.count, col = new Float32Array(n * 3), c = o.material.color;
        for (let i = 0; i < n; i++){ col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
        geo.setAttribute('color', new BufferAttribute(col, 3));
        (bins[(o.material.name || 'c')[0]] || bins.c).push(geo);
      }
      for (const ch of o.children) visit(ch);
    };
    visit(obj);
    const out = {};
    for (const k in bins) if (bins[k].length) out[k] = bins[k].length > 1 ? mergeGeometries(bins[k], false) : bins[k][0];
    return out;
  }
  for (const root of gltf.scene.children){
    const u = root.userData || {}, L = {kind:u.kind || 'floor', shadow:u.shadow !== 0, layer:!!u.layer, geos:bake(root), parts:[], glow:[]};
    try { if (u.glow) L.glow = JSON.parse(u.glow); } catch (e) {}
    for (const ch of root.children){
      const m = PART.exec(ch.name); if (!m) continue;
      const pu = ch.userData || {};
      L.parts.push({anim:m[1], amp:+pu.amp || 0, freq:+pu.freq || 1, pivot:ch.position.clone().multiplyScalar(100), geos:bake(ch)});
    }
    lib[root.name] = L;
  }

  /* ---------- Lichtschein: weiche, helle Scheibe, die immer zur Kamera zeigt ---------- */
  const glowTex = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const q = c.getContext('2d'), gr = q.createRadialGradient(32, 32, 2, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(.35, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); q.fillStyle = gr; q.fillRect(0, 0, 64, 64); return new CanvasTexture(c); })();
  const glowMats = {};
  const glowMat = (col, al) => glowMats[col + al] || (glowMats[col + al] = new SpriteMaterial({map:glowTex, color:col, opacity:al, transparent:true, blending:AdditiveBlending, depthWrite:false}));

  const live = new Set();
  function make(name){
    const L = lib[name], gp = new Group(), parts = [];
    const fill = (parent, geos) => { for (const k of ['c', 'e', 'a']) if (geos[k]){ const m = new Mesh(geos[k], MAT[k]); if (k === 'c'){ m.castShadow = L.shadow; m.receiveShadow = true; } if (k === 'a') m.renderOrder = 4; parent.add(m); } };
    fill(gp, L.geos);
    for (const p of L.parts){ const pg = new Group(); pg.position.copy(p.pivot); fill(pg, p.geos); gp.add(pg); parts.push({o:pg, anim:p.anim, amp:p.amp, freq:p.freq, by:p.pivot.y, ph:Math.random() * 6.283}); }
    for (const q of L.glow){ const s = new Sprite(glowMat(q[4], q[5])); s.position.set(q[0], q[2], -q[1]); s.scale.set(q[3] * 2, q[3] * 2, 1); s.renderOrder = 5; gp.add(s); }
    gp.userData.parts = parts; gp.userData.model = name; scene.add(gp); live.add(gp);
    return gp;
  }
  const drop = gp => { scene.remove(gp); live.delete(gp); };

  /* ---------- Schattenfänger: zeigen nur den Schatten, der Rest bleibt durchsichtig ---------- */
  const unitPlane = new PlaneGeometry(1, 1), unitBox = new BoxGeometry(1, 1, 1);
  const shadowMat = new ShadowMaterial({opacity:.3, color:0x0a0618, depthWrite:false});
  const hideMat = new MeshBasicMaterial({colorWrite:false});                       // verdeckt, was hinter einer Wand liegt
  const castMat = new MeshBasicMaterial({colorWrite:false, depthWrite:false});     // wirft nur Schatten
  const ground = new Mesh(unitPlane, shadowMat); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.renderOrder = 1; scene.add(ground);
  const struct = new Group(); scene.add(struct);
  function rebuild(){
    struct.clear();
    const {ROOMS, ROWS, TH, WALLH, FD, HY, WW, WH} = api, wh = WALLH * HS;
    for (const r of ROOMS){ if (!(r.w > 0)) continue;
      const m = new Mesh(unitPlane, shadowMat); m.scale.set(r.w, wh, 1); m.position.set(r.x + r.w / 2, wh / 2, 2 * r.fy + .3); m.receiveShadow = true; m.renderOrder = 1; struct.add(m); }
    ROWS.forEach((row, rr) => {
      const fy = HY + TH + rr * (TH + WALLH + FD) + WALLH;
      const b = new Mesh(unitBox, hideMat); b.scale.set(row.tw, wh, 2 * TH); b.position.set(row.x0 + row.tw / 2, wh / 2, 2 * fy - TH); struct.add(b);
      let x = row.x0;
      const side = () => { const s = new Mesh(unitBox, castMat); s.scale.set(TH, wh, 2 * FD); s.position.set(x + TH / 2, wh / 2, 2 * fy + FD); s.castShadow = true; struct.add(s); };
      for (const r of row){ side(); x += TH + r.w; } side();
    });
    ground.scale.set(WW + 3000, 2 * WH + 3000, 1); ground.position.set(WW / 2, 0, WH);
    sun.target.position.set(WW / 2, 0, WH); sun.position.copy(sun.target.position).addScaledVector(LDIR, 1600);
    const R = Math.max(WW / 2, WH) + 280, sc = sun.shadow.camera;
    sc.left = -R; sc.right = R; sc.top = R; sc.bottom = -R; sc.near = 200; sc.far = 3400; sc.updateProjectionMatrix();
  }

  /* ---------- Möbel folgen den Stücken im Spielstand ---------- */
  const inst = new Map();
  const nameOf = it => it.id === 'trophaee' && it.past && lib.trophaee_past ? 'trophaee_past' : it.id;
  const has = it => !!lib[nameOf(it)] && lib[nameOf(it)].kind !== 'garden';
  function syncItems(){
    const {items, ROOMS, ITEMS, WALLH, held} = api, seen = new Set();
    for (const it of items){
      const nm = nameOf(it), L = lib[nm], r = ROOMS[it.room]; if (!L || L.kind === 'garden' || !r) continue;
      let gp = inst.get(it); if (gp && gp.userData.model !== nm){ drop(gp); gp = null; }
      if (!gp){ gp = make(nm); inst.set(it, gp); }
      seen.add(it);
      const up = it === held, d = ITEMS[it.id];
      if (L.kind === 'wall') gp.position.set(r.x + it.x, (WALLH - it.y) * HS, 2 * r.fy + (up ? 6 : 0));
      else gp.position.set(r.x + it.x, up ? 9 : 0, 2 * (r.fy + it.y));
      let sx = 1, sy = 1;
      if (up) sx = sy = 1.07; else if (it.drop > 0){ const k = Math.sin(it.drop / .28 * Math.PI) * .12; sx = 1 + k; sy = 1 - k; }
      gp.scale.set(sx * (it.flip && !(d && d.custom) ? -1 : 1), sy, sx);
    }
    for (const [it, gp] of inst) if (!seen.has(it)){ drop(gp); inst.delete(it); }
  }

  /* ---------- Garten: Bäume, Büsche, Blumen, Lampen, Mine ---------- */
  const pool = [];
  function syncGarden(){
    const list = api.garden(); let n = 0;
    for (const q of list){ if (!lib[q.m]) continue;
      let gp = pool[n]; if (gp && gp.userData.model !== q.m){ drop(gp); gp = null; }
      if (!gp) gp = pool[n] = make(q.m);
      gp.position.set(q.x, 0, 2 * q.y); gp.scale.setScalar(q.s); n++; }
    while (pool.length > n) drop(pool.pop());
  }

  /* ---------- Dämon: bleibt die gezeichnete Figur, steht aber als Aufsteller mitten in der Szene ---------- */
  const dcv = document.createElement('canvas'); dcv.width = dcv.height = 256;
  const dctx = dcv.getContext('2d'), dtex = new CanvasTexture(dcv); dtex.colorSpace = SRGBColorSpace;
  const demon = new Mesh(new PlaneGeometry(96, 96 * HS), new MeshBasicMaterial({map:dtex, transparent:true, depthWrite:false})); demon.renderOrder = 3;
  const blob = new Mesh(new CircleGeometry(1, 24), new MeshBasicMaterial({color:0x000000, transparent:true, opacity:.3, depthWrite:false})); blob.rotation.x = -Math.PI / 2; blob.scale.set(14, 7, 1); blob.renderOrder = 2;
  scene.add(demon, blob);
  function syncDemon(){
    const dm = api.dm, r = api.ROOMS[dm.room]; if (!r) return;
    // Die Zeichnung des Dämons wird so fein aufgelöst, wie er gerade im Bild zu sehen ist (nah heran: mehr Bildpunkte)
    const fein = Math.min(1024, Math.max(256, 2 ** Math.ceil(Math.log2(96 * api.sc * api.dpr))));
    if (fein !== dcv.width){ dcv.width = dcv.height = fein; dtex.dispose(); }
    api.paintDemon(dctx, dcv.width); dtex.needsUpdate = true;
    const x = r.x + dm.x, z = 2 * (r.fy + dm.y);
    demon.position.set(x, 36 * HS, z + 1); blob.position.set(x, .4, z + 2);
  }

  function animate(){
    const t = api.now, d = new Date(), mi = d.getMinutes() / 60 * 6.2832, ho = (d.getHours() % 12 + d.getMinutes() / 60) / 12 * 6.2832;
    for (const gp of live) for (const p of gp.userData.parts){ const o = p.o;
      if (p.anim === 'sway' || p.anim === 'swing') o.rotation.z = Math.sin(t * p.freq + p.ph) * p.amp;
      else if (p.anim === 'spiny') o.rotation.y = t * p.freq;
      else if (p.anim === 'spinz') o.rotation.z = -t * p.freq;
      else if (p.anim === 'flick') o.scale.set(1 + Math.sin(t * 7 + p.ph) * .07, 1 + Math.sin(t * 9 + p.ph) * .13, 1 + Math.sin(t * 7 + p.ph) * .07);
      else if (p.anim === 'bob') o.position.y = p.by + Math.sin(t * p.freq + p.ph) * p.amp;
      else if (p.anim === 'hour') o.rotation.z = -ho;
      else if (p.anim === 'min') o.rotation.z = -mi; }
  }

  let lw = 0, lh = 0, ld = 0, lsig = '';
  function render(){
    if (dead) return;
    const {W, H, dpr, sc, ox, oy} = api;
    if (W !== lw || H !== lh || dpr !== ld){ renderer.setPixelRatio(dpr); renderer.setSize(W, H, false); lw = W; lh = H; ld = dpr; }
    const sig = api.WW + '|' + api.ROOMS.map(r => r.x + ',' + r.w + ',' + r.fy).join('|');
    if (sig !== lsig){ lsig = sig; rebuild(); }
    // Kamera: der Bodenpunkt in der Bildmitte, von dort 30 Grad nach oben und zum Betrachter hin
    const xc = (W / 2 - ox) / sc, yc = (H / 2 - oy) / sc;
    cam.left = -W / (2 * sc); cam.right = W / (2 * sc); cam.top = H / (2 * sc); cam.bottom = -H / (2 * sc);
    cam.position.set(xc, 3000 * SIN, 2 * yc + 3000 * COS); cam.lookAt(xc, 0, 2 * yc); cam.updateProjectionMatrix();
    syncItems(); syncGarden(); syncDemon(); animate();
    renderer.render(scene, cam);
  }
  return {
    render, has,
    get ok(){ return !dead; },
    models:() => Object.keys(lib),
    info:() => ({models:Object.keys(lib).length, items:inst.size, garden:pool.length, calls:renderer.info.render.calls, tris:renderer.info.render.triangles})
  };
}
