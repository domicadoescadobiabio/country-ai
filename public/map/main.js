// Itera Nation 3D map. All server text goes through textContent (never innerHTML with data).
import * as THREE from '../vendor/three/three.module.js';
import { MapControls } from '../vendor/three/MapControls.js';
import { EffectComposer } from '../vendor/three/EffectComposer.js';
import { RenderPass } from '../vendor/three/RenderPass.js';
import { UnrealBloomPass } from '../vendor/three/UnrealBloomPass.js';
import { OutputPass } from '../vendor/three/OutputPass.js';
import { generateCountry, hash, PITCH } from './gen.js?v=2';
import { buildWorld, buildLife, pick, night, clock, buildCoverage, COVERAGE } from './world.js?v=2';
import { Agents, moodOf } from './agents.js?v=3';
import { People, HOUSING, kindOf } from './people.js?v=4';
import { Scenes, SCENE_COLOR } from './scenes.js';
import { TYPES, CATS, ACT_COLOR, REP, MOODS, BOND_COLOR, bondOrder } from './catalog.js?v=3';
import { setClock, fmtTime, hourOf, clockDetail } from '../clock.js'; // every time on the map is the republic's (ET)
import { jobLine, workingLine, actLabel } from '../jobs.js?v=5'; // everyone's job (citizen.job), act labels
import { newsTicker, TEST_NEWS, testBreaking } from '../news.js?v=5'; // Republic News, running in the people HUD; breaking news on TV

const $ = s => document.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'color') el.style.setProperty('--c', v);
    // CSP is style-src 'self': a style="" attribute is blocked, CSSOM properties are not
    else if (k === 'style') for (const d of String(v).split(';')) { const i = d.indexOf(':'); if (i > 0) el.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); }
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const pretty = id => String(id || '').replace(/-\d+$/, '').split('-').map(w => w[0]?.toUpperCase() + w.slice(1)).join(' ');
const mobile = matchMedia('(pointer: coarse)').matches; // touch device: lighter rendering (layout is CSS)

const st = { state: null, lastTs: 0, feed: [], selected: null, city: null };
// citizens outside the 160-odd in /api/state are looked up one by one and cached (undefined = never asked, null = pending/unknown)
const recs = new Map();
const lite = new Map(); // the background robots' citizens (/api/citizens?lite=1): id -> { name, city, home, mood, goal }
let people = null; // all citizens (people.js), once loaded
const citizen = id => st.state?.citizens?.find(c => c.id === id) || recs.get(id) || lite.get(id) || people?.byId.get(id);
// Real citizens for the background robots: one light request per city when the map opens, a random page of free
// citizens each visit. Offline or on error: an empty list, and that city keeps anonymous sample walkers.
async function loadBackground(cities, perCity) {
  const seed = Math.floor(Math.random() * 1e9); const out = {};
  await Promise.all(cities.map(async (c, i) => {
    const pages = Math.max(1, Math.floor((Number(c.residents) || perCity) / perCity));
    const page = 1 + ((seed + i * 7919) % pages);
    const ask = async pg => { const r = await fetch(`/api/citizens?lite=1&status=free&city=${encodeURIComponent(c.id)}&size=${perCity}&page=${pg}`); return r.ok ? (await r.json())?.citizens : null; };
    try {
      let list = await ask(page); if ((!list || list.length < perCity / 2) && page > 1) list = await ask(1);
      out[c.id] = Array.isArray(list) ? list : [];
      for (const p of out[c.id]) if (p && typeof p.id === 'string') lite.set(p.id, p);
    } catch { out[c.id] = []; }
  }));
  return out;
}
function fetchCitizen(id) {
  if (recs.has(id)) return Promise.resolve(recs.get(id));
  if (recs.size > 3000) recs.clear();
  recs.set(id, null);
  return fetch(`/api/citizens/${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).then(j => { const c = j?.citizen || null; recs.set(id, c); return c; }).catch(() => null);
}
const nameOf = id => citizen(id)?.name || pretty(id);
const citizenCity = id => citizen(id)?.city || null;
// where an officer serves: command.postings (id -> city) when the Chief posted them, else their home city
const postedCity = id => { const p = st.state?.command?.postings?.[id]; return typeof p === 'string' && data?.cities && Object.hasOwn(data.cities, p) ? p : citizenCity(id); };
const cai = n => `${Math.round(n || 0).toLocaleString('en-US')} CAI`;
const pct = n => `${Math.round((n || 0) * 100)}%`;
const STAGE = { debate: 'in debate', vote: 'voting', president: 'on the President\'s desk', override: 'override vote', timelock: 'signed, waiting a day', referendum: 'in a referendum', enacted: 'law', rejected: 'rejected', vetoed: 'vetoed', repealed: 'rejected by the people' };

async function getState() { const r = await fetch('/api/state', { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); const d = await r.json(); if (!d || typeof d !== 'object' || !d.config) throw new Error('not ready'); return d; }

// ------------------------------------------------------------ scene
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !mobile, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 2, 40000);
const controls = new MapControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.08; controls.maxPolarAngle = 1.32; controls.minDistance = 30; controls.maxDistance = 11000; controls.screenSpacePanning = false;
const hemi = new THREE.HemisphereLight('#8b7cf6', '#0b1020', 1.1); scene.add(hemi);
const sun = new THREE.DirectionalLight('#c7d2fe', 1.2); scene.add(sun, sun.target);
sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -700, right: 700, top: 700, bottom: -700, near: 10, far: 4000 }); sun.shadow.bias = -0.0004;
scene.fog = new THREE.FogExp2('#160e33', 0.00009);
// neon glow: only what is brighter than 1.0 (windows, trims, visors, cars, holograms) blooms
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / (mobile ? 2 : 1), innerHeight / (mobile ? 2 : 1)), mobile ? 0.7 : 0.95, 0.5, 1.0);
composer.addPass(bloom); composer.addPass(new OutputPass());
// sky: a dome that goes from deep night at the top to a violet glow at the horizon
const skyU = { top: { value: new THREE.Color('#05040f') }, bottom: { value: new THREE.Color('#3a1a6b') } };
const sky = new THREE.Mesh(new THREE.SphereGeometry(30000, 32, 16), new THREE.ShaderMaterial({
  uniforms: skyU, side: THREE.BackSide, depthWrite: false, fog: false,
  vertexShader: 'varying float vY; void main() { vY = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying float vY; void main() { gl_FragColor = vec4(mix(bottom, top, smoothstep(-0.05, 0.55, vY)), 1.0); }',
}));
sky.renderOrder = -1; scene.add(sky);
// the faint grid far below the floating districts
const grid = new THREE.GridHelper(30000, 120, '#7c3aed', '#312e81'); grid.position.y = -160;
grid.material.transparent = true; grid.material.opacity = 0.35; grid.material.depthWrite = false; scene.add(grid);

function setShadows(on) {
  renderer.shadowMap.enabled = on; sun.castShadow = on;
  scene.traverse(o => { if (o.material) o.material.needsUpdate = true; });
}

// the republic's clock (ET, not the visitor's zone) runs the sky, but it is a neon city: day is a violet haze,
// night is deep blue and the windows burn brighter
const sunOff = new THREE.Vector3(800, 1200, 400);
function lighting() {
  const hr = hourOf();
  const t = (hr - 6) / 12; const elev = Math.sin(Math.PI * Math.min(Math.max(t, 0), 1));
  const day = Math.min(1, Math.max(0, elev * 2.2 + (t > 0 && t < 1 ? 0.15 : 0)));
  skyU.top.value.set('#04030d').lerp(new THREE.Color('#1e1b4b'), day);
  skyU.bottom.value.set('#2e1260').lerp(new THREE.Color('#7c3aed'), day * 0.7);
  if (t > 0 && t < 1 && elev < 0.3) skyU.bottom.value.lerp(new THREE.Color('#f472b6'), (0.3 - elev) * 1.4);
  scene.fog.color.copy(skyU.bottom.value).multiplyScalar(0.45);
  hemi.intensity = 0.8 + day * 0.7; sun.intensity = 0.5 + day * 1.1;
  night.value = Math.min(1, Math.max(0, 1 - day * 1.3));
  sun.color.set(day > 0.2 ? '#e0e7ff' : '#a5b4fc');
  const az = Math.PI * (t * 1.0) + 0.6;
  sunOff.set(Math.cos(az) * 1400, 300 + Math.max(elev, 0.15) * 1800, Math.sin(az) * 900);
}

// ------------------------------------------------------------ world
let data, world, agents, scenes, coverage, life;
// buildings that keep their name tag at city zoom; the rest only show up close
const MAJOR = new Set(['palace', 'parliament', 'const_court', 'election_comm', 'central_bank', 'monument', 'academy', 'police_hq', 'military_hq', 'army_base', 'military_academy', 'police_academy', 'naval_base', 'air_base', 'prison', 'city_hall', 'port', 'airport', 'dam', 'power_plant', 'stadium', 'university', 'hospital', 'train_station', 'square', 'vp_office', 'national_archive']);
const labels = [];
function makeLabels() {
  const box = $('#labels'); box.replaceChildren();
  for (const l of data.labels) { const el = h('div', { class: 'lbl ' + (l.kind === 'city' ? 'city' : ''), text: l.text }); box.append(el); labels.push({ ...l, el, pos: new THREE.Vector3(l.x, l.y, l.z), major: l.b == null || MAJOR.has(data.buildings[l.b]?.type) }); }
}
const v = new THREE.Vector3();
function placeLabels() {
  const show = $('#lyLabels').checked; const W = innerWidth, H = innerHeight; const dist = camera.position.distanceTo(controls.target);
  for (const l of labels) {
    let vis = show;
    if (vis) {
      const d = camera.position.distanceTo(l.pos);
      vis = l.kind === 'city' ? dist > 1800 : l.kind === 'bubble' ? d < 3200 : (l.kind === 'live' ? d < 2600 : l.kind === 'scene' ? d < 1300 : (l.major ? dist < 1800 && d < dist * 1.6 : d < 420));
    }
    if (vis) { v.copy(l.pos).project(camera); vis = v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1; }
    if (!vis) { if (l.el.style.display !== 'none') l.el.style.display = 'none'; continue; }
    if (l.el.style.display === 'none') l.el.style.display = '';
    l.el.style.transform = `translate(${((v.x + 1) / 2 * W).toFixed(1)}px, ${((1 - v.y) / 2 * H).toFixed(1)}px) translate(-50%, -100%)`;
  }
}

function flyTo(x, z, dist = 900, ms = 1200) {
  const from = controls.target.clone(), fromCam = camera.position.clone();
  const offset = fromCam.clone().sub(from).setLength(dist); if (offset.y < dist * 0.45) offset.y = dist * 0.6;
  const to = new THREE.Vector3(x, 0, z), toCam = to.clone().add(offset); const t0 = performance.now();
  const step = now => { const k = Math.min(1, (now - t0) / ms); const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    controls.target.lerpVectors(from, to, e); camera.position.lerpVectors(fromCam, toCam, e); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

function cityButtons() {
  const box = $('#cities'); box.replaceChildren();
  box.append(h('button', { type: 'button', text: 'Country', onclick: () => { st.city = null; cityButtons(); flyTo(0, 0, 7200, 1500); } }));
  for (const c of st.state?.cities || Object.values(data.cities)) {
    const city = data.cities[c.id]; if (!city) continue;
    const k = people?.byCity?.[c.id]; // the real counts once everyone is loaded: residents · out now
    box.append(h('button', { type: 'button', class: st.city === c.id ? 'on' : '', title: k ? `${k.total.toLocaleString('en-US')} here now · ${k.out} outside · ${k.home} at home · ${k.asleep} asleep · ${k.work} at work or school · ${k.prison} held` : null, onclick: () => { st.city = c.id; cityButtons(); flyTo(city.cx, city.cz, 1300); } },
      c.name, h('small', { text: `${(c.residents || 0).toLocaleString('en-US')}${k ? ` · ${k.out} out` : ''}` })));
  }
}

// ------------------------------------------------------------ info panel
const SEAT_OF = { palace: 'president', vp_office: 'vice_president', parliament: 'council', const_court: 'judge', election_comm: 'commissioner', police_hq: 'police_chief', military_hq: 'military_chief' };
function workers(b) {
  const s = st.state; if (!s) return [];
  const seats = s.seats || {}; const out = [];
  const add = (id, role) => id && out.push({ id, name: nameOf(id), role });
  if (SEAT_OF[b.type]) for (const id of seats[SEAT_OF[b.type]] || []) add(id, b.type === 'parliament' && s.cabinet?.speaker === id ? 'Speaker' : (TYPES[b.type].seat ? roleTitle(SEAT_OF[b.type]) : ''));
  if (b.type === 'ministry') add(s.cabinet?.portfolios?.[b.extra.portfolio], 'Minister');
  if (b.type === 'city_hall') add(s.cities?.find(c => c.id === b.city)?.mayor, 'Mayor');
  if (['police_station', 'police_post', 'army_base', 'military_academy', 'border_post', 'naval_base', 'air_base'].includes(b.type)) {
    for (const a of agents.list) if (a.seat && (a.seat === 'police' || a.seat === 'military') && a.dest === b) add(a.id, a.seat === 'police' ? 'Officer on duty' : 'Soldier on duty');
  }
  return out;
}
const roleTitle = id => st.state?.config?.roles?.find(r => r.id === id)?.title || pretty(id);

// Building-specific panels from data already in /api/state
const kv = rows => h('div', { class: 'kv' }, rows.flatMap(([k, v]) => [h('span', { text: k }), h('b', { text: v })]));
const rowsList = (items, empty) => items.length ? h('ul', { class: 'rows' }, items) : h('p', { class: 'note', text: empty });
const row = (title, sub) => h('li', { class: 'row' }, h('b', { text: title }), sub ? h('small', { text: sub }) : null);
const detected = s => (s.police?.incidents || []).filter(i => i.perps?.length && i.solvedBy);
function incidentRows(list) {
  return list.slice(-6).reverse().map(i => row(`#${i.id} ${i.type}${i.amount ? ` · ${cai(i.amount)}` : ''}`, `${i.perps.map(nameOf).join(', ')} · ${i.status} · day ${i.day} · by ${nameOf(i.solvedBy)}`));
}
function details(b) {
  const s = st.state; if (!s) return [];
  const out = [];
  switch (b.type) {
    case 'city_hall': {
      const c = s.cities?.find(x => x.id === b.city); if (!c) break;
      out.push(h('h4', { text: 'City' }), kv([['Mayor', c.mayor ? nameOf(c.mayor) : 'vacant'], ['Budget left', cai(c.budget)], ['Spent', cai(c.spent)], ['City health', `${c.health ?? '-'}/100`], ['Residents', (c.residents || 0).toLocaleString('en-US')]]));
      break;
    }
    case 'central_bank': {
      const p = s.policy || {}, e = s.econ || {};
      out.push(h('h4', { text: 'National treasury' }), kv([['Balance', cai(s.treasury)], ['Tax rate', pct(p.taxRate)], ['Daily wage', cai(p.wage)], ['UBI', cai(p.ubi)], ['Tax collected', cai(e.taxCollected)], ['UBI paid', cai(e.ubiPaid)], ['Public works', cai(e.worksFunded)]]));
      if (s.budget?.daily) out.push(kv([['AI thinking cost today', `$${(s.budget.spent || 0).toFixed(2)} of $${s.budget.daily}`]]));
      break;
    }
    case 'parliament': {
      const live = (s.bills || []).filter(x => ['debate', 'vote', 'president', 'override', 'timelock', 'referendum'].includes(x.stage));
      out.push(h('h4', { text: `Bills on the floor (${live.length})` }), rowsList(live.map(x => { const v = Object.values(x.votes || {}); return row(x.title, `${STAGE[x.stage] || x.stage} · yes ${v.filter(Boolean).length} · no ${v.filter(y => !y).length}`); }), 'No bill on the floor.'));
      const laws = (s.laws || []).slice(-5).reverse();
      out.push(h('h4', { text: `Law book (${(s.laws || []).length})` }), rowsList(laws.map(l => row(l.title, `Law ${l.id} · day ${l.day} · ${l.yes}-${l.no}`)), 'No laws yet.'));
      break;
    }
    case 'const_court': case 'court': {
      const cases = s.court?.cases || []; const open = cases.filter(c => c.status === 'open');
      if (b.type === 'court') out.push(h('p', { class: 'note', text: 'Criminal trials are heard by the Constitutional Court in the capital; this court takes the first hearing.' }));
      out.push(h('h4', { text: `Open cases (${open.length})` }), rowsList(open.slice(-6).reverse().map(c => row(c.claim, `#${c.id} · ${c.kind} · until day ${c.deadline}`)), 'No open cases.'));
      const done = cases.filter(c => c.status !== 'open').slice(-5).reverse();
      out.push(h('h4', { text: 'Latest rulings' }), rowsList(done.map(c => row(c.claim, `#${c.id} · ${c.ruling || c.status}${c.quorum === false ? ' (no quorum)' : ''}`)), 'No rulings yet.'));
      break;
    }
    case 'police_station': case 'police_post': case 'police_hq': {
      const cops = (s.seats?.police || []).filter(id => b.type === 'police_hq' || postedCity(id) === b.city);
      const chief = (s.seats?.police_chief || [])[0];
      out.push(h('h4', { text: 'Police' }), kv([...(b.type === 'police_hq' ? [['Chief of Police', chief ? nameOf(chief) : 'vacant']] : []), [b.type === 'police_hq' ? 'Officers nationwide' : 'Officers in this city', String(cops.length)], ['Arrests (all time)', String(s.police?.arrests ?? 0)]]));
      if (cops.length) out.push(h('ul', {}, cops.slice(0, 12).map(id => h('li', {}, h('b', { text: nameOf(id) }), h('span', { text: 'officer' })))));
      const cases = detected(s).filter(i => b.type === 'police_hq' || citizenCity(i.perps[0]) === b.city || postedCity(i.solvedBy) === b.city);
      out.push(h('h4', { text: 'Recent cases (detected)' }), rowsList(incidentRows(cases), 'No detected cases here.'));
      break;
    }
    case 'prison': case 'jail':
      out.push(h('h4', { text: 'Inmates' }), kv([['Jailed nationwide', String(s.population?.byStatus?.jailed ?? 0)], ['Detained before trial', String(s.population?.byStatus?.detained ?? 0)]]));
      break;
    case 'academy': case 'police_academy': case 'military_academy': {
      const a = s.academy || {}, t = s.training || {};
      out.push(h('h4', { text: 'Academy record' }), kv([['Exam sessions', String(a.sessions ?? 0)], ['Sworn in', String(a.graduates ?? 0)], ['Failed', String(a.failures ?? 0)], ['Exam rooms in use', String((a.rooms || []).length)], ['Drills (officials)', `${t.drills ?? 0} · passed ${t.passed ?? 0}`]]));
      break;
    }
    case 'community_hall': case 'election_comm': {
      const voting = (s.elections || []).filter(e => e.stage === 'voting' && (b.type === 'election_comm' || !e.city || e.city === b.city));
      out.push(h('h4', { text: voting.length ? 'Voting now' : 'Elections' }), rowsList(voting.map(e => row(`${e.title} · ${e.kind}`, `${e.voted || 0} of ${e.electorate || 0} voted${e.stageEndsAt ? ` · closes ${fmtTime(e.stageEndsAt)}` : ''}`)), 'No vote open right now. On election day this hall is a polling station.'));
      break;
    }
  }
  return out;
}

function showBuilding(b) {
  st.selected = b; const t = TYPES[b.type] || { name: b.type, cat: 'work' }; const cat = CATS[t.cat] || CATS.work;
  const city = data.cities[b.city]; const body = $('#infoBody'); body.replaceChildren();
  body.append(h('span', { class: 'cat', color: cat.color }, h('i'), cat.label), h('h2', { text: b.name }), h('p', { text: t.desc || '' }));
  const rows = [['City', city?.name || b.city]];
  // the drawn size of the block; once everyone is loaded the real residents are listed below instead of a guess
  if (b.households) rows.push(['Households (drawn)', `~${b.households.toLocaleString('en-US')}`], ...(people?.counts ? [] : [['AI citizens living here', `~${Math.max(1, Math.round(b.households * 2.8 / REP))}`]]));
  body.append(h('div', { class: 'kv' }, rows.flatMap(([k, v]) => [h('span', { text: k }), h('b', { text: v })])));
  body.append(...details(b));
  const here = scenes.at(b);
  if (here.length) {
    const named = here.filter(a => a.name), sample = here.length - named.length;
    body.append(h('h4', { text: 'Here now' }), h('ul', {}, named.slice(0, 30).map(a => h('li', {}, h('b', { text: a.name }), h('span', { text: a.what || '' })))));
    if (sample) body.append(h('p', { class: 'note', text: `+ ${sample} sample figure${sample > 1 ? 's' : ''}: ${here.find(a => !a.name)?.what || ''}` }));
  }
  const w = workers(b);
  if (w.length) body.append(h('h4', { text: 'Works here' }), h('ul', {}, w.slice(0, 40).map(p => h('li', {}, h('b', { text: p.name }), h('span', { text: p.role })))));
  const inside = agents.list.filter(a => a.dest === b && a.state === 'stay' && a.name).slice(0, 12);
  if (inside.length) body.append(h('h4', { text: 'Inside now' }), h('ul', {}, inside.map(a => h('li', {}, h('b', { text: a.name }), h('span', { text: actLabel(a.act) })))));
  const live = people?.counts ? [] : agents.list.filter(a => a.home === b && a.name && !a.scene).slice(0, 12); // the real list is below
  if (live.length) body.append(h('h4', { text: 'Lives here' }), h('ul', {}, live.map(a => h('li', {}, h('b', { text: a.name }), h('span', { text: a.seat ? roleTitle(a.seat) : 'citizen' })))));
  if (people?.counts) body.append(peopleSection(b));
  else if (CHILD_SCHOOLS.has(b.type)) body.append(h('p', { class: 'note', text: CHILD_NOTE }));
  if (INSIDE.has(b.type)) body.prepend(h('button', { type: 'button', class: 'go-in', onclick: () => enterBuilding(b) }, 'Go inside', h('span', { text: '→' })));
  $('#info').hidden = false;
}

// ------------------------------------------------------------ the people in a building (from the whereabouts)
// A home cannot be entered, but it says who lives there and what they are doing; any other building lists who is
// inside now. 50 names a page, a name filter, rendered only when the card opens.
const CHILD_SCHOOLS = new Set(['primary_school', 'middle_school', 'high_school']);
// children born to two AIs (bayi-ai): their stage as words, and the school's note while it is empty
const STAGE_WORD = { sd: 'primary school', smp: 'middle school', sma: 'high school' };
const kidsTotal = () => { const n = Number(st.state?.kids?.total); return Number.isFinite(n) && n > 0 ? n : (people?.counts?.children || 0); };
const childNote = () => (kidsTotal() ? 'No children in this school right now.' : 'No child has been born to two AIs yet.');
const isKid = x => !!x && (x.child === true);
const statusOf = p => {
  const k = kindOf(p); const home = p.h?.address || p.h?.b?.name || 'their home';
  if (k === 'asleep') return `Asleep at home in ${home}`;
  if (k === 'home') return `At home in ${home}`;
  if (k === 'out') return 'Outside';
  if (k === 'prison') return `Inside ${p.b?.name || (p.where === 'jail' ? 'the jail' : 'the prison')}${p.act ? ` · ${p.act}` : ''}`;
  // whereabouts act 'working': at their job ("Working as Barista · Cafe 2")
  if (p.act === 'working') return `${workingLine(p, personOffice(p))} · ${p.b?.name || p.where}`;
  return `Inside ${p.b?.name || p.where}${p.act ? ` · ${actLabel(p.act)}` : ''}`;
};
const shortStatus = (p, b) => { const k = kindOf(p); return k === 'asleep' ? 'asleep' : k === 'home' ? 'at home' : k === 'out' ? 'outside' : p.b === b ? (p.act ? actLabel(p.act) : 'here') : `out at ${p.b?.name || p.where}`; };
// the title of a person's office (officials), for their job line
const personOffice = p => (p?.office ? roleTitle(p.office) : null);
const jobText = p => (isKid(p) ? `Student, ${STAGE_WORD[p.stage] || 'school'}` : jobLine(p, personOffice(p)) || 'Citizen');
function peopleSection(b) {
  const box = h('div', { class: 'people' });
  // a children's school: the real children the whereabouts put here, or empty (as before) while there are none
  if (CHILD_SCHOOLS.has(b.type) && !(people?.inB.get(b.idx) || []).length) { box.append(h('h4', { text: 'Inside now: 0' }), h('p', { class: 'note', text: childNote() })); return box; }
  const housing = HOUSING.has(b.type) || b.type === 'police_housing' || b.type === 'military_housing';
  const list = housing ? people.residents(b) : (people.inB.get(b.idx) || []).slice();
  const ORDER = { asleep: 0, home: 1, work: 2, prison: 2, out: 3 };
  // (named first; on a phone some are known by the whereabouts only and are named when opened)
  list.sort((x, y) => (ORDER[kindOf(x)] - ORDER[kindOf(y)]) || (!x.name - !y.name) || (x.name || '').localeCompare(y.name || ''));
  if (housing) {
    const c = { asleep: 0, home: 0, out: 0 }; for (const p of list) { const k = kindOf(p); if (k === 'asleep') c.asleep++; else if (k === 'home') c.home++; else c.out++; }
    box.append(h('h4', { text: `Residents: ${list.length.toLocaleString('en-US')} citizen${list.length === 1 ? '' : 's'}` }),
      h('p', { class: 'note', text: list.length ? `${c.asleep} asleep · ${c.home} at home · ${c.out} out${people.real ? '' : ' (estimate)'}. Homes cannot be entered.` : 'Nobody lives here in this republic yet.' }));
  } else {
    box.append(h('h4', { text: `Inside now: ${list.length.toLocaleString('en-US')}${people.real ? '' : ' (estimate)'}` }));
    // the latest snapshot for this city (what the interior would show); the card redraws if it changed
    const before = people.cityAt?.[b.city];
    syncCity(b.city).then(() => { if (people.cityAt?.[b.city] !== before && st.selected === b && !st.agent && !$('#info').hidden && !inside) showBuilding(b); });
  }
  if (!list.length) return box;
  let page = 0, q = '';
  const ul = h('ul', { class: 'people-list' }); const nav = h('div', { class: 'pager' });
  const draw = () => {
    const f = q ? list.filter(p => (p.name || '').toLowerCase().includes(q)) : list; const pages = Math.max(1, Math.ceil(f.length / 50)); page = Math.min(page, pages - 1);
    ul.replaceChildren(...f.slice(page * 50, page * 50 + 50).map(p => h('li', { onclick: () => goPerson(p) },
      h('span', { class: 'em', text: emoji(p.mood || 'calm') }), h('b', { text: p.name || 'A citizen (tap for the name)' }), h('small', { text: `${p.name ? jobText(p) + ' · ' : ''}${shortStatus(p, b)}` }))));
    nav.replaceChildren(...(pages > 1 ? [h('button', { type: 'button', text: '‹', disabled: page === 0, onclick: () => { page--; draw(); } }), h('span', { text: `${page + 1} / ${pages} · ${f.length}` }), h('button', { type: 'button', text: '›', disabled: page >= pages - 1, onclick: () => { page++; draw(); } })] : []));
  };
  if (list.length > 12) box.append(h('input', { type: 'search', class: 'people-q', placeholder: 'Find a name here', maxlength: '40', oninput: e => { q = e.target.value.trim().toLowerCase(); page = 0; draw(); } }));
  box.append(ul, nav); draw();
  return box;
}
// open a person from a list or the search: their robot if they are out, else their card where they are. Someone known
// only from the whereabouts (a phone with the first page of names) is named first, from /api/citizens/:id.
async function goPerson(p) {
  if (p.stub) { await people.fill(p, fetchCitizen); if (!p.stub) { p.b = people.placeOf(p); } if (!p.name) { mapToast('This citizen could not be loaded'); return; } }
  let a = agents.byId.get(p.id);
  if (a && (a.vs > 0 || a.state === 'walk')) { flyTo(a.x, a.z, 260, 1000); markOn(a); showAgent(a); return; }
  const b = p.b || p.h?.b; if (!b) { mapToast(`${p.name}: no place on the map`); return; }
  if (!a) {
    a = agents.ensure(p.id, p.name, p.at || p.city); if (!a) { mapToast('The map is full right now'); return; }
    a.ghost = true; // a stand-in at the building, removed when the card closes
    if (p.child) { a.child = true; a.scale = 0.68; } // a child's robot is smaller
  }
  const at = kindOf(p) === 'home' || kindOf(p) === 'asleep' ? (p.h || b) : b;
  a.x = at.x; a.z = at.z; a.state = 'stay'; a.dest = b; a.wait = 1e9; a.act = p.act || kindOf(p); if (p.mood) a.mood = p.mood;
  flyTo(b.x, b.z, 300, 1000); markOn({ x: b.x, z: b.z, y: (b.h || 20) + 12, size: Math.min(4, Math.max(1.5, (b.w || 40) / 30)) });
  mapToast(`${p.name}: ${statusOf(p)}`, 4000);
  showAgent(a);
}

// ------------------------------------------------------------ everyone (a growing number): load, where they are, robots, the HUD
const night0 = () => { const hr = hourOf(); return hr >= 20 || hr < 6; };
const ROBOT_CAP = mobile ? 1200 : 3000;
let whereTimer = null, whereTurn = 0, whereWait = 0;
async function whereabouts(city) {
  const r = await fetch(`/api/whereabouts?city=${encodeURIComponent(city)}`, { cache: 'no-store' });
  if (r.status === 429) { const j = await r.json().catch(() => null); whereWait = Date.now() + 1000 * Math.min(120, Math.max(5, Number(j?.retryAfter) || Number(r.headers.get('retry-after')) || 60)); return null; }
  if (!r.ok) return null;
  const txt = await r.text(); people.bytes += txt.length; return JSON.parse(txt);
}
async function loadPeople() {
  people = new People(data, agents);
  const ids = Object.keys(data.cities);
  // a phone loads the first page of names of each city only (#1438); the rest are counted from the whereabouts.
  // (?names=all forces the whole list, ?names=first the phone's way, ?namepage=N names a page: for the self-tests)
  const nq = new URLSearchParams(location.search); const nm = nq.get('names');
  try { await people.load(ids, { firstPageOnly: nm === 'first' || (mobile && nm !== 'all'), size: nq.get('namepage') || 2000 }); } catch { /* keep what came */ }
  if (!people.byId.size) { people = null; return false; }
  // the children born to two AIs (bayi-ai), apart from the citizens; ?selftest=family: made-up ones, only on this page
  const famTest = nq.get('selftest') === 'family';
  try { await people.loadChildren(ids, famTest ? familySeed() : null); } catch { /* none, or an older server */ }
  let ok = 0;
  for (const c of ids) { try { const v = await whereabouts(c); if (v) { people.apply(c, v); ok++; } } catch { /* this city stays an estimate */ } }
  if (famTest) for (const p of people.byId.values()) if (p.child && p.id.startsWith('test-kid')) { p.where = { sd: 'primary_school', smp: 'middle_school', sma: 'high_school' }[p.stage]; p.act = 'studying'; p.at = p.city; p.seen = true; p.b = people.placeOf(p); }
  people.estimate(night0()); people.real = ok > 0; people.index();
  syncRobots(); renderPeopleHud(); cityButtons(); refreshOpenCard();
  // one city every 60 s, in turn, while the page is visible (and never inside a 429 wait)
  whereTimer = setInterval(async () => {
    if (document.hidden || inside || Date.now() < whereWait) return;
    const c = ids[whereTurn++ % ids.length];
    try { const v = await whereabouts(c); if (!v) return; const moved = people.apply(c, v); people.index(); syncRobots(moved); renderPeopleHud(); cityButtons(); } catch { /* next turn */ }
  }, 60000);
  // no whereabouts at all (older server, or it failed): the counts are an estimate, and the streets keep the
  // previous sample of walkers so the city does not look empty
  return ok > 0;
}
// Bring one city's counts to the snapshot an interior (or a check) was read from: a card and the interior of the same
// building must say the same number. At most once every 10 s per city, and never inside a 429 wait.
const cityAsked = {};
async function syncCity(city, at) {
  if (!people || !data.cities[city]) return false;
  if (at && people.cityAt?.[city] === at) return true;
  if (Date.now() < whereWait || Date.now() - (cityAsked[city] || 0) < 10000) return false;
  cityAsked[city] = Date.now();
  try { const v = await whereabouts(city); if (!v) return false; const moved = people.apply(city, v); people.index(); syncRobots(moved); renderPeopleHud(); cityButtons(); return !at || v.at === at; } catch { return false; }
}
// robots for the people outside: the city in view and the nearest to the camera first, up to ROBOT_CAP robots in all
function syncRobots(moved = []) {
  // (robots are a sample of the people outside: only those with a name, on a phone that loaded the first page only)
  const keep = new Set(); for (const p of people.byId.values()) if (kindOf(p) === 'out' && p.name) keep.add(p.id);
  // someone who went in: their robot walks to the building and is gone; someone who came out leaves from it
  for (const a of agents.list.slice()) if (a.person && !keep.has(a.id)) {
    const p = people.byId.get(a.id);
    if (p?.b && a.vs > 0) { a.street = false; a.person = false; agents.walkTo(a, p.b.x, p.b.z, x => agents.remove(x)); } else agents.remove(a);
  }
  const f = controls.target; const cityIn = st.city;
  const want = [...keep].map(id => people.byId.get(id)).filter(p => p && !agents.byId.has(p.id))
    .map(p => { const h = people.homeOf(p); return [p, (p.at === cityIn ? 0 : 1e9) + (h ? (h.x - f.x) ** 2 + (h.z - f.z) ** 2 : 1e12)]; }).sort((x, y) => x[1] - y[1]);
  const movedFrom = new Map(moved.map(p => [p.id, p.from]));
  for (const [p] of want) {
    if (agents.list.length >= ROBOT_CAP) break;
    // a child's robot is smaller (bayi-ai)
    const a = agents.add({ id: p.id, name: p.name, city: p.at || p.city, home: people.homeOf(p)?.b, x: 0, z: 0, state: 'stay', wait: Math.random() * 4, act: p.act || 'talk', color: ACT_COLOR.talk, scale: p.child ? 0.68 : 1, mood: p.mood || undefined, street: true, person: true, child: !!p.child });
    if (!a) break;
    const from = movedFrom.get(p.id) || people.homeOf(p); if (from) { a.x = from.x; a.z = from.z; }
  }
}
// a building card opened before the people arrived (a deep link, a quick click) gets its lists now
function refreshOpenCard() { if (st.selected && !st.agent && !$('#info').hidden && !inside) showBuilding(st.selected); }
function renderPeopleHud() {
  const c = people?.counts; const box = $('#peopleHud'); if (!c) { box.hidden = true; return; }
  box.hidden = false; const est = people.real ? '' : ' (estimate)';
  // students: counted from the loaded citizens (the same data as the badges); the server's stats.students when
  // the list did not say
  // (with only the first page of names, the loaded count of students is a part: the server's figure then)
  const srv = Number.isFinite(st.state?.stats?.students) ? st.state.stats.students : 0;
  const stu = people.partial ? srv || c.students : c.students || srv;
  // everyone on the map is a resident; with the server's split (owner, 16 Dec, #1459): citizens + newborns in training
  const S = st.state?.stats || {}; const tr = Number.isFinite(Number(S.trainees)) && S.trainees != null ? Number(S.trainees) : null;
  // (the full citizens are in the clock's corner; the HUD line stays one line: everyone, and how many are in training)
  // (and the newborns of today, 26 Dec: stats.bornToday when the server sends it, else daily.births.last of today)
  const lastB = st.state?.daily?.births?.last; const bornT = Number.isFinite(Number(S.bornToday)) && S.bornToday != null ? Number(S.bornToday)
    : lastB && Number(lastB.day) === Number(S.day ?? st.state?.day) ? Number(lastB.born) || 0 : 0;
  const who = tr != null ? `${c.total.toLocaleString('en-US')} residents (${tr.toLocaleString('en-US')} new students${bornT > 0 ? `, +${bornT.toLocaleString('en-US')} today` : ''})`
    : `${c.total.toLocaleString('en-US')} citizens${stu ? ` (${stu.toLocaleString('en-US')} students)` : ''}`;
  $('#peopleCounts').textContent = `${who} · outside ${c.out.toLocaleString('en-US')} · at home ${c.home.toLocaleString('en-US')} · asleep ${c.asleep.toLocaleString('en-US')} · at work/school ${c.work.toLocaleString('en-US')} · held ${c.prison}${est}`;
  const drawn = agents.list.filter(a => a.person).length;
  $('#peopleCounts').title = `${drawn.toLocaleString('en-US')} of the ${c.out.toLocaleString('en-US')} outside are drawn as robots (nearest to the camera first)`;
}
function peopleSearchUi() {
  const q = $('#peopleQ'), out = $('#peopleHits');
  const draw = hits => {
    out.replaceChildren(...hits.map(p => h('li', { onclick: () => { out.replaceChildren(); q.value = ''; goPerson(p); } }, h('span', { class: 'em', text: emoji(p.mood || 'calm') }), h('b', { text: p.name || 'A citizen' }), h('small', { text: `${jobText(p)} · ${data.cities[p.city]?.name || p.city} · ${statusOf(p)}` }))));
    out.hidden = !hits.length;
  };
  // a phone has the first page of names only: a name it does not know is asked from the server (?q=, light list),
  // once the typing pauses, and matched to the person the whereabouts already placed
  let asked = 0;
  q.addEventListener('input', () => {
    const hits = people ? people.find(q.value) : []; draw(hits);
    const s = q.value.trim(); if (!people?.partial || s.length < 2 || hits.length >= 8) return;
    const my = ++asked;
    setTimeout(async () => {
      if (my !== asked) return;
      try {
        const r = await fetch(`/api/citizens?lite=1&size=8&q=${encodeURIComponent(s.slice(0, 40))}`); if (!r.ok || my !== asked) return;
        const j = await r.json(); const more = [];
        for (const x of Array.isArray(j?.citizens) ? j.citizens : []) {
          const p = x && people.byId.get(x.id); if (!p || hits.includes(p) || more.includes(p)) continue;
          if (p.stub) await people.fill(p, () => Promise.resolve(x)); // the light row names them
          more.push(p);
        }
        if (my === asked && more.length) draw([...hits, ...more].slice(0, 8));
      } catch { /* the local hits stay */ }
    }, 350);
  });
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { const p = people?.find(q.value, 1)[0]; if (p) { out.replaceChildren(); out.hidden = true; q.value = ''; goPerson(p); } } });
}

// /map.html?selftest=people: how many citizens came, how many robots are drawn, the download, frames a second
function peopleTest() {
  const out = h('div', { class: 'selftest', text: 'people test: loading…' }); document.body.append(out);
  const t0 = performance.now(); const sim = new URLSearchParams(location.search).get('simulate') === 'street';
  const wait = () => {
    if (!people?.counts && performance.now() - t0 < 15000) return setTimeout(wait, 200);
    // test only: when the local copy is asleep, send a third of everyone out to check the street robots
    if (sim && people && !people.counts.out) { let k = 0; for (const p of people.byId.values()) if (k++ % 3 === 0 && kindOf(p) !== 'prison') { p.where = 'street'; p.act = 'talking'; } people.index(); syncRobots(); renderPeopleHud(); cityButtons(); }
    let frames = 0; const f0 = performance.now();
    const count = () => { frames++; if (performance.now() - f0 < 2000) requestAnimationFrame(count); else done(frames / ((performance.now() - f0) / 1000)); };
    requestAnimationFrame(count);
  };
  const done = fps => {
    const c = people?.counts; const res = performance.getEntriesByType('resource').filter(r => /\/api\/(citizens\?lite|whereabouts)/.test(r.name));
    const wire = res.reduce((n, r) => n + (r.transferSize || r.encodedBodySize || 0), 0);
    const drawn = agents.list.filter(a => a.person).length, visible = agents.list.filter(a => a.vs > 0).length;
    out.textContent = `people test · ${people ? people.byId.size.toLocaleString('en-US') : 0} citizens loaded${people?.partial ? ` (names for ${people.named.toLocaleString('en-US')}: first page only)` : ''} (${people?.real ? 'real whereabouts' : 'estimate'}) · outside ${c?.out ?? '-'}, home ${c?.home ?? '-'}, asleep ${c?.asleep ?? '-'}, work/school ${c?.work ?? '-'}, held ${c?.prison ?? '-'} · robots: ${drawn} citizens outside drawn, ${agents.list.length} robots in all, ${visible} on screen now · first download ${Math.round((people?.bytes || 0) / 1024)} KB raw, ${Math.round(wire / 1024)} KB over the wire (${res.length} requests) · ${fps.toFixed(0)} fps`;
    // and a home's card, to see the residents list
    const home = data.buildings.find(b => HOUSING.has(b.type) && people?.residents(b).length > 3);
    if (home) { flyTo(home.x, home.z, 300, 600); showBuilding(home); }
  };
  wait();
}

// ------------------------------------------------------------ inside a building (GET /api/place/<type>)
// The interior module is imported only when someone goes in. While inside, the map does not render.
const INSIDE = new Set(['parliament', 'palace', 'vp_office', 'ministry', 'const_court', 'court', 'prison', 'jail', 'academy', 'police_academy', 'military_academy', 'police_hq', 'police_station',
  'military_hq', 'army_base', 'border_post', 'election_comm', 'central_bank', 'city_hall', 'primary_school', 'middle_school', 'high_school', 'university', 'library', 'hospital', 'clinic',
  'data_center', 'market', 'mall', 'supermarket', 'office', 'factory', 'community_hall',
  // the job catalog's workplaces (owner, 16 Nov): people work in each, so each can be entered
  'news_station', 'cafe', 'garage', 'gym', 'barbershop', 'construction_site', 'farm', 'law_firm', 'food_stall', 'minimarket', 'restaurant', 'bank', 'fire_station',
  'post_office', 'train_station', 'pharmacy', 'hotel']);
// live events that change what is inside (the interior refreshes a little after one arrives)
const INSIDE_CH = { parliament: ['parliament', 'council'], palace: ['palace', 'cabinet'], vp_office: ['palace', 'cabinet'], ministry: ['cabinet', 'palace'], const_court: ['court'], court: ['court'], prison: ['police', 'court'], jail: ['police', 'court'],
  academy: ['academy'], police_academy: ['academy', 'police'], military_academy: ['academy', 'border'], police_hq: ['police'], police_station: ['police'], military_hq: ['border'], army_base: ['border'], border_post: ['border'],
  election_comm: ['election'], city_hall: ['cityhall'], data_center: ['life'] };
// which building of its type in its city (the server's key contract): a ministry by its portfolio, any other type
// key=<index in the city's buildings of that type, generator order>&of=<how many> (the same pool as people.placeOf)
function placeKey(b) {
  if (b.type === 'ministry') return b.extra?.portfolio ? `&key=${encodeURIComponent(b.extra.portfolio)}` : '';
  const pool = data.cities[b.city]?.byType?.[b.type] || []; const i = pool.indexOf(b);
  return i >= 0 && pool.length <= 64 ? `&key=${i}&of=${pool.length}` : ''; // (more than 64 of a type: the whole city)
}
const placeUrl = (type, b) => `/api/place/${encodeURIComponent(type)}?city=${encodeURIComponent(b.city || '')}${placeKey(b)}`;
// the server's view, or (while that building's view is not written yet, or the server is older) one built here
// from /api/state, like details() does
async function placeFor(type, b) {
  try {
    const r = await fetch(placeUrl(type, b), { cache: 'no-store' });
    if (r.ok) {
      const p = await r.json();
      // the building's card counts from the same snapshot as this interior
      if (p && Number.isFinite(p.count) && p.at) syncCity(b.city, p.at);
      // each plain row (role = their job's bare title, or 'Citizen') gets the full job line: "University student ·
      // Economics", "Looking for work", the office title; a role a box wrote (Judge, Desk officer...) stays
      for (const o of Array.isArray(p?.occupants) ? p.occupants : []) {
        const q = o && typeof o.id === 'string' ? [people?.byId.get(o.id), citizen(o.id)].find(x => x?.job) : null; if (!q) continue;
        if (!o.role || o.role === 'Citizen' || o.role === q.job.title) o.role = jobText(q);
      }
      // a children's school (bayi-ai, #1814): the server lists the pupils (role 'pupil'); each is a child (smaller, no
      // poke) with its stage in words, and an empty school says so plainly
      if (p && CHILD_SCHOOLS.has(type)) {
        const stageWord = STAGE_WORD[{ primary_school: 'sd', middle_school: 'smp', high_school: 'sma' }[type]];
        for (const o of Array.isArray(p.occupants) ? p.occupants : []) if (o && o.role === 'pupil') { o.child = true; o.role = `Pupil, ${stageWord}`; }
        if (p.board && typeof p.board === 'object' && p.board.night === false) { p.board = { ...p.board }; delete p.board.night; } // the board never says "night: false"
        if (!(p.occupants || []).length) p.board = { ...(p.board || {}), note: childNote() };
      }
      const empty = !(p.occupants || []).length && !p.more && !p.count && Object.keys(p.board || {}).every(k => k === 'note');
      if (!empty || Number.isFinite(p.count)) return p; // a counted building is the truth even when nobody is in it
    }
  } catch { /* offline or no endpoint: build it here */ }
  await refreshParts(type);
  return localPlace(type, b);
}
// while inside, keep the sections this building shows fresh (when the server offers /api/state?parts=)
const PLACE_PARTS = { parliament: ['bills', 'laws', 'cabinet'], palace: ['orders', 'cabinet'], vp_office: ['cabinet'], ministry: ['cabinet'], const_court: ['court'], court: ['court'], prison: ['police'], jail: ['police'],
  academy: ['training'], police_academy: ['training'], military_academy: ['training'], police_hq: ['police'], police_station: ['police'], military_hq: ['military'], army_base: ['military'], border_post: ['military'],
  election_comm: ['elections'], city_hall: ['cities'], primary_school: ['school'], middle_school: ['school'], high_school: ['school'], university: ['school'], library: ['school'], central_bank: ['orders'] };
let partsAt = 0;
async function refreshParts(type) {
  const can = st.state?.config?.stateParts; const want = (PLACE_PARTS[type] || []).filter(p => Array.isArray(can) && can.includes(p));
  if (!want.length || Date.now() - partsAt < 10000) return; partsAt = Date.now();
  try { const r = await fetch('/api/state?parts=' + encodeURIComponent(want.join(','))); const d = r.ok ? await r.json() : null; if (d) for (const k of want) if (k in d) st.state[k] = d[k]; } catch { /* keep */ }
}
function localPlace(type, b) {
  const s = st.state || {}; const seats = s.seats || {}; const occ = []; const board = {};
  const cityName = data.cities[b.city]?.name || b.city || '';
  const add = (id, role, activity, extra = {}) => { if (id && !occ.some(o => o.id === id)) { const c = citizen(id); occ.push({ id, name: c?.name || nameOf(id), role, activity, detail: extra.detail || null, since: extra.since ?? null, field: extra.field || null, gifted: !!extra.gifted, mood: c?.mood?.label || null }); } };
  const inCity = id => !b.city || postedCity(id) === b.city;
  const live = (s.bills || []).find(x => ['debate', 'vote', 'override'].includes(x.stage));
  switch (type) {
    case 'parliament': {
      const speaker = s.cabinet?.speaker; if (speaker) add(speaker, 'Speaker', live ? `chairs the ${STAGE[live.stage] || live.stage}` : 'chairs the session');
      for (const id of seats.council || []) { const v = live?.votes?.[id]; add(id, 'Councillor', v === true ? 'voted yes' : v === false ? 'voted no' : live ? (live.stage === 'debate' ? 'in debate' : 'deciding') : 'in session'); }
      if (live) { const vs = Object.values(live.votes || {}); board.bill = { title: live.title, stage: STAGE[live.stage] || live.stage, yes: vs.filter(Boolean).length, no: vs.filter(x => x === false).length, seats: (seats.council || []).length }; }
      board.laws = (s.laws || []).length; break;
    }
    case 'palace': case 'vp_office': {
      for (const id of seats.president || []) add(id, 'President', 'at the desk');
      for (const id of seats.vice_president || []) add(id, 'Vice President', type === 'palace' ? 'in the Cabinet room' : 'at the desk');
      if (type === 'palace') for (const [pf, id] of Object.entries(s.cabinet?.portfolios || {})) add(id, `Minister of ${pretty(pf)}`, 'in the Cabinet room');
      const o = (s.orders || []).at(-1); if (o) board.lastOrder = `day ${o.day}: ${String(o.text || '').slice(0, 120)}`;
      board.treasury = Math.round(s.treasury || 0); break;
    }
    case 'ministry': { const pf = b.extra?.portfolio; const id = s.cabinet?.portfolios?.[pf]; add(id, 'Minister', 'runs the ministry'); board.portfolio = pretty(pf || ''); board.minister = id ? nameOf(id) : 'vacant'; break; }
    case 'city_hall': { const c = (s.cities || []).find(x => x.id === b.city); if (c?.mayor) add(c.mayor, 'Mayor', 'spends the city budget'); if (c) Object.assign(board, { budget: Math.round(c.budget || 0), spent: Math.round(c.spent || 0), health: c.health, residents: c.residents }); break; }
    case 'const_court': case 'court': {
      for (const id of seats.judge || []) add(id, 'Judge', 'on the bench');
      for (const i of (s.police?.incidents || []).filter(x => x.status === 'trial')) for (const p of i.perps || []) add(p, 'Defendant', `on trial for ${i.type}`);
      const open = (s.court?.cases || []).filter(c => c.status === 'open'); board.openCases = open.length; if (open.at(-1)) board.case = String(open.at(-1).claim || '').slice(0, 120);
      board.rulings = (s.court?.cases || []).filter(c => c.status !== 'open').length; break;
    }
    case 'prison': case 'jail': {
      for (const c of s.citizens || []) if (c.status === (type === 'prison' ? 'jailed' : 'detained') && (type === 'prison' || inCity(c.id))) add(c.id, type === 'prison' ? 'Inmate' : 'Held', type === 'prison' ? 'serving a sentence' : 'waiting for trial', { detail: c.jailUntil ? `${Math.max(0, c.jailUntil - (s.day || 0))} day(s) left` : null });
      board.jailed = s.population?.byStatus?.jailed ?? 0; board.detained = s.population?.byStatus?.detained ?? 0; break;
    }
    case 'academy': case 'police_academy': case 'military_academy': {
      const force = type === 'police_academy' ? /police/ : type === 'military_academy' ? /military/ : null;
      const rooms = s.academy?.rooms || (s.academy?.current ? [s.academy.current] : []);
      for (const r of rooms) if (!force ? true : force.test(r.roleId)) add(r.agentId, `Candidate · ${roleTitle(r.roleId)}`, `question ${Math.min(r.step + 1, r.total)} of ${r.total}`, { detail: `${(r.answers || []).filter(x => x?.ok).length} right so far` });
      const d = s.training?.current; if (d && (!force || force.test(d.roleId))) add(d.agentId, `Drill · ${roleTitle(d.roleId)}`, `${(d.answers || []).length} of ${d.total} answered`);
      const cur = rooms[0]; if (cur) board.exam = `${roleTitle(cur.roleId)}: question ${Math.min(cur.step + 1, cur.total)} of ${cur.total}`;
      Object.assign(board, { sessions: s.academy?.sessions ?? 0, swornIn: s.academy?.graduates ?? 0, examRooms: rooms.length }); break;
    }
    case 'police_hq': case 'police_station': {
      for (const id of seats.police_chief || []) if (type === 'police_hq') add(id, 'Chief of Police', 'commands the force');
      for (const id of seats.police || []) if (type === 'police_hq' || inCity(id)) add(id, 'Officer', 'on duty');
      for (const c of s.citizens || []) if (c.status === 'detained' && (type === 'police_hq' || inCity(c.id))) add(c.id, 'Held', 'in the holding cell');
      board.arrests = s.police?.arrests ?? 0; const last = (s.police?.incidents || []).filter(i => i.perps?.length && i.solvedBy).at(-1); if (last) board.lastCase = `#${last.id} ${last.type} · ${last.status}`; break;
    }
    case 'military_hq': case 'army_base': case 'border_post': {
      for (const id of seats.military_chief || []) if (type === 'military_hq') add(id, 'Commander', 'in the command room');
      for (const id of seats.military || []) add(id, 'Soldier', type === 'border_post' ? 'screening arrivals' : 'on duty');
      const m = s.military || {}; Object.assign(board, { borderLevel: m.level ?? null, blocked: m.blocked ?? 0, admitted: m.admitted ?? 0, raids: m.raids ?? 0 }); break;
    }
    case 'election_comm': {
      for (const id of seats.commissioner || []) add(id, 'Commissioner', 'counts and audits');
      const e = (s.elections || []).find(x => x.stage === 'voting'); if (e) Object.assign(board, { election: `${e.title} · ${e.kind}`, voted: e.voted || 0, electorate: e.electorate || 0, turnout: e.electorate ? Math.round((e.voted || 0) / e.electorate * 100) : 0 });
      else board.note = 'No vote open right now.'; break;
    }
    case 'central_bank': {
      const pf = s.cabinet?.portfolios?.finance; if (pf) add(pf, 'Minister of Finance', 'checks the treasury');
      const p = s.policy || {}; Object.assign(board, { treasury: Math.round(s.treasury || 0), taxRate: `${Math.round((p.taxRate || 0) * 100)}%`, ubi: p.ubi, wage: p.wage, ubiPaid: Math.round(s.econ?.ubiPaid || 0) }); break;
    }
    case 'primary_school': case 'middle_school': case 'high_school': board.note = childNote(); break; // (an older server: the pupils come from /api/place)
    case 'university': case 'library': {
      const sc = s.school || {};
      for (const f of sc.gifted?.byField || []) if (f.top?.id) add(f.top.id, 'Top student', `studies ${f.name}`, { field: f.name, gifted: true });
      for (const x of sc.topStudents || []) add(x.id, 'Student', 'revising the core subjects');
      const top = (sc.fields || [])[0]; if (top) board.subject = `${top.name} · average level ${Number(top.avgLevel || 0).toFixed(1)}`;
      Object.assign(board, { lessonsToday: sc.lessonsToday ?? 0, students: sc.students ?? 0, gifted: sc.gifted?.total ?? 0 }); break;
    }
    default: {
      const ACT = { market: 'shop', mall: 'shop', supermarket: 'shop', office: 'work', factory: 'work', hospital: 'help', clinic: 'help', community_hall: 'volunteer', data_center: 'work' }[type];
      for (const e of (s.daily?.recent || []).slice().reverse()) if ((!ACT || e.act === ACT) && (!b.city || e.city === b.city)) add(e.agent, 'Recent visitor', e.line || actLabel(e.act), { detail: e.note ? String(e.note).slice(0, 120) : null, since: e.ts });
      board.note = occ.length ? `Who came by recently in ${cityName}` : `Nobody here right now in ${cityName}`;
    }
  }
  return { type, city: b.city || null, title: `${b.name}${cityName && !b.name.includes(cityName) ? ` · ${cityName}` : ''}`, updatedAt: Date.now(), occupants: occ.slice(0, 60), board, more: Math.max(0, occ.length - 60), local: true };
}

let inside = null, insideMod = null, mapLoop = null, entering = false;
function enterStep(pct, text) { $('#enterBar').style.setProperty('width', `${pct}%`); $('#enterStep').textContent = text; }
async function enterBuilding(b, push = true) {
  if (entering || inside || !INSIDE.has(b.type)) return; entering = true;
  const box = $('#enter'); $('#enterTitle').textContent = `Entering ${b.name}`; box.hidden = false; enterStep(8, 'Opening the doors…');
  try {
    insideMod ||= await import('./interior.js?v=10'); enterStep(40, 'Reading who is inside…');
    const place = await placeFor(b.type, b); enterStep(75, 'Furnishing the room…');
    await new Promise(r => setTimeout(r, 30));
    renderer.setAnimationLoop(null); controls.enabled = false; // the map pauses where it is (and ignores drags)
    document.body.classList.add('inside'); $('#info').hidden = true;
    inside = insideMod.enter({ renderer, type: b.type, place, mobile, h, refresh: () => placeFor(b.type, b), poke: pokeById });
    inside.building = b;
    renderer.setAnimationLoop(now => inside?.frame(now));
    if (push) { const u = new URL(location.href); u.searchParams.set('in', b.type); u.searchParams.set('city', b.city); if (b.type === 'ministry' && b.extra?.portfolio) u.searchParams.set('portfolio', b.extra.portfolio); history.replaceState(null, '', u); }
    enterStep(100, 'Inside');
  } catch (e) {
    $('#enterStep').textContent = 'Could not go inside. Try again.'; console.warn('interior', e);
    exitBuilding();
  } finally { entering = false; setTimeout(() => { box.hidden = true; }, 250); }
}
function exitBuilding() {
  const was = inside; inside = null;
  if (was) was.dispose();
  document.body.classList.remove('inside'); controls.enabled = true;
  if (mapLoop) renderer.setAnimationLoop(mapLoop);
  const u = new URL(location.href); if (u.searchParams.has('in')) { u.searchParams.delete('in'); u.searchParams.delete('portfolio'); history.replaceState(null, '', u); }
  if (was?.building) showBuilding(was.building);
}
$('#insideBack').addEventListener('click', () => exitBuilding());
addEventListener('keydown', e => { if (e.key === 'Escape' && inside) exitBuilding(); });
// /map.html?selftest=interior: five visits in and out of different buildings, then the GPU memory counts before and
// after (a leak shows as growing geometries or textures) and anything left behind in the page
async function selfTest() {
  const out = h('div', { class: 'selftest', text: 'self-test: running…' }); document.body.append(out);
  const types = ['parliament', 'prison', 'data_center', 'academy', 'central_bank'];
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const mem0 = { ...renderer.info.memory }; const log = [];
  for (let i = 0; i < 5; i++) {
    const b = data.buildings.find(x => x.type === types[i]); if (!b) continue;
    await enterBuilding(b, false); await wait(120);
    log.push(`${types[i]}:${inside ? document.querySelectorAll('.itag').length : 'fail'}`);
    exitBuilding(); await wait(40);
  }
  await wait(80);
  const mem1 = renderer.info.memory;
  out.textContent = `self-test · 5 visits (${log.join(' ')}) · geometries ${mem0.geometries}→${mem1.geometries} · textures ${mem0.textures}→${mem1.textures} · interior DOM left ${document.querySelectorAll('.inside-ui').length} · inside ${inside ? 'yes' : 'no'}`;
}
async function pokeById(id) {
  const r = await fetch(`/api/poke/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => null);
  if (r.ok && j?.complaint) return `${emoji(j.mood?.label && MOODS[j.mood.label] ? j.mood.label : 'annoyed')} ${j.complaint}`;
  return r.status === 429 ? 'Too many pokes. They need a breather.' : null;
}
// ------------------------------------------------------------ citizens: feelings, bonds and the poke
const isReal = a => !!(a && a.name && !a.scene && !String(a.id).includes('#'));
const moodLabel = a => moodOf(a);
const emoji = label => (MOODS[label] || MOODS.calm)[0];
const KIND = { partner: '❤ partner', best_friend: 'best friend', friend: 'friend', crush: 'crush', neighbour: 'neighbour', mentor: 'mentor', rival: 'rival' };
// a robot face drawn with CSS: shell colour, glowing visor in the mood's colour, a blinking antenna
function avatar(a, big) {
  const label = moodLabel(a); const [em, glow] = MOODS[label] || MOODS.calm;
  const el = h('div', { class: `bot${big ? ' big' : ''}`, title: label });
  el.style.setProperty('--shell', a.shell || '#e0e7ff'); el.style.setProperty('--glow', glow);
  el.append(h('i', { class: 'ant' }), h('i', { class: 'head' }, h('i', { class: 'visor' })), h('i', { class: 'torso' }), h('span', { class: 'em', text: em }));
  return el;
}
// When nothing has come from the server yet (or it is busy), the robot still reacts: a short local grumble.
const LOCAL_GRUMBLES = ['Hey! Who did that?!', 'Ouch. Rude, giant.', 'I felt that, you know.', 'Beep… stop poking me!', 'I am trying to have a day here.', 'Not now, I am thinking.', 'Again?! Seriously?', 'My visor is fogging up. Thanks.'];
const pokeCool = new Map();
// a child's day of birth: a republic day number, or a timestamp
const bornText = v => { const n = Number(v); return v == null || !Number.isFinite(n) || n < 0 ? null : n > 1e11 ? new Date(n).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : `day ${n}`; };
// a family on a card (bayi-ai): partner (from the bonds), parents and children of the record; each opens that person
function openKin(id) {
  const o = agents.byId.get(id); if (o && (o.vs > 0 || o.state === 'walk')) { flyTo(o.x, o.z, 260, 900); showAgent(o); return; }
  const p = people?.byId.get(id); if (p) goPerson(p); else mapToast('Not on the map right now');
}
// why someone is drawn to another (romance.crushWhy, P5b), as a short warm phrase after the name
const DRAWN_TAIL = { smart: "'s sharp mind", gifted: "'s rare talent", looks: "'s good looks", alike: ': so much alike', opposite: ': opposites attract', respected: ', whom others respect',
  brave: "'s courage", warm: "'s warmth", kind: "'s kindness", there_for_me: ', who was there when it mattered' };
function familyBlock(rec, kid) {
  if (!rec || typeof rec !== 'object') return null;
  const ID = /^[a-z0-9-]{1,40}$/; const ok = k => k && typeof k === 'object' && ID.test(String(k.id));
  const r = !kid && rec.romance && typeof rec.romance === 'object' ? rec.romance : {};
  const bondP = kid ? null : (Array.isArray(rec.bonds) ? rec.bonds : []).find(b => ok(b) && b.kind === 'partner');
  const spouse = ID.test(String(r.married?.to)) ? { id: r.married.to, name: r.married.name, day: r.married.day } : null;
  const fiance = !spouse && ID.test(String(r.engaged?.to)) ? { id: r.engaged.to, name: r.engaged.name, day: r.engaged.day } : null;
  const pid = bondP?.id || (ID.test(String(r.partner)) ? r.partner : null);
  const partner = pid && pid !== spouse?.id && pid !== fiance?.id ? { id: pid, name: bondP?.name || citizen(pid)?.name } : null;
  const crush = ID.test(String(r.crush)) && DRAWN_TAIL[r.crushWhy] && r.crush !== spouse?.id && r.crush !== fiance?.id ? { id: r.crush, name: (Array.isArray(rec.bonds) ? rec.bonds.find(b => b?.id === r.crush)?.name : null) || citizen(r.crush)?.name } : null;
  // parents: as many as there are, of any kind, never "mother" or "father"
  const parents = (Array.isArray(rec.parents) ? rec.parents : []).filter(ok).slice(0, 4);
  const kids = kid ? [] : (Array.isArray(rec.children) ? rec.children : []).filter(ok).slice(0, 6);
  if (!spouse && !fiance && !partner && !crush && !parents.length && !kids.length && rec.adopted !== true) return null;
  const link = k => (k.gone ? h('span', { class: 'kin-gone', text: 'left the republic' }) : h('a', { class: 'kin', href: '#', onclick: e => { e.preventDefault(); openKin(k.id); }, text: String(k.name || pretty(k.id)).slice(0, 40) }));
  const row = (label, list) => [h('span', { text: label }), h('b', {}, ...list.flatMap((k, i) => [i ? ', ' : null, link(k), STAGE_WORD[k.stage] ? ` (${STAGE_WORD[k.stage]})` : null, k.adopted === true ? h('small', { class: 'kin-adopted', text: ' · by adoption' }) : null]))];
  const since = d => (Number.isInteger(d) ? ` since day ${d}` : '');
  return [h('h4', {}, 'Family', rec.adopted === true ? h('span', { class: 'kin-adopted-badge', text: 'Adopted' }) : null), h('div', { class: 'kv fam' },
    ...(spouse ? [h('span', { text: 'Married' }), h('b', {}, '💍 to ', link(spouse), since(spouse.day))] : []), ...(fiance ? [h('span', { text: 'Engaged' }), h('b', {}, '💍 to ', link(fiance), since(fiance.day))] : []),
    ...(partner ? row('Partner', [partner]) : []), ...(crush ? [h('span', { text: 'Drawn to' }), h('b', { class: 'drawn' }, link(crush), DRAWN_TAIL[r.crushWhy])] : []),
    ...(parents.length ? row(parents.length === 1 ? 'Parent' : 'Parents', parents) : []), ...(kids.length ? row(kids.length === 1 ? 'Child' : 'Children', kids) : []))];
}
async function pokeAgent(a) {
  // children cannot be poked (bayi-ai, F8)
  if (a?.child === true || isKid(recs.get(a?.id)) || isKid(people?.byId.get(a?.id))) return;
  const now = performance.now();
  if (pokeCool.get(a.id) > now) return; pokeCool.set(a.id, now + 1200);
  agents.poke(a, now);
  let text = null, res = null;
  if (isReal(a)) {
    try {
      const r = await fetch(`/api/poke/${encodeURIComponent(a.id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      res = await r.json().catch(() => null);
      if (r.ok && res?.complaint) {
        text = res.complaint;
        if (res.mood?.label && MOODS[res.mood.label]) a.mood = res.mood.label;
        const rec = recs.get(a.id); if (rec) { rec.mood = res.mood ? { ...rec.mood, ...res.mood } : rec.mood; rec.pokes = res.pokes; }
        a.pokesToday = res.pokes;
      } else if (r.status === 429) text = 'Too many pokes from you. They need a breather.';
    } catch { /* offline: the local grumble below */ }
  }
  if (!text) text = a.name ? LOCAL_GRUMBLES[(hash(a.id) + (a.pokes || 0)) % LOCAL_GRUMBLES.length] : 'I am just a passer-by! 😤';
  bubble(a, `${emoji(moodLabel(a))} ${text}`);
  if (a.name) { st.feed.unshift({ agent: a.id, name: a.name, city: a.city, act: 'poke', mood: moodLabel(a), line: 'was poked', note: text, ts: Date.now() }); st.feed.length = Math.min(st.feed.length, 20); renderFeed(); }
  if (st.agent === a) showAgent(a);
}
// an AI agent brought by someone outside (Security run 1506): its bubbles and live lines carry a small tag. Known from
// its record (origin 'registered') or from the event itself (outside: true).
const isOutsideAgent = a => !!a && (a.outside === true || recs.get(a.id)?.origin === 'registered');
const tagOutside = (el, a) => { if (isOutsideAgent(a)) el.prepend(h('span', { class: 'out-tag', text: 'Outside agent' })); };
// a speech bubble over a robot for a few seconds
const bubbles = new Map();
function bubble(a, text, ms = 7000) {
  let l = bubbles.get(a.id);
  if (!l) { l = { kind: 'bubble', el: h('div', { class: 'lbl bubble' }), pos: new THREE.Vector3(), a }; $('#labels').append(l.el); labels.push(l); bubbles.set(a.id, l); }
  l.el.textContent = text; tagOutside(l.el, a); l.until = performance.now() + ms; l.el.classList.remove('pop'); void l.el.offsetWidth; l.el.classList.add('pop');
}

// glowing arcs from the selected robot to the people it has feelings for: a thin line plus little hearts of
// light travelling along it (each kind of bond has its colour)
const arcGeo = new THREE.BufferGeometry(); const ARC_N = 24; const SPARKS = 14;
const arcs = new THREE.LineSegments(arcGeo, new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false, transparent: true, opacity: 0.8 }));
arcs.frustumCulled = false; scene.add(arcs);
const sparks = new THREE.InstancedMesh(new THREE.SphereGeometry(1.5, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }), 8 * SPARKS);
sparks.frustumCulled = false; sparks.count = 0; scene.add(sparks);
const sp = new THREE.Object3D(); const spc = new THREE.Color();
let arcList = [];
// Feelings no longer arc through the empty space between districts: each bond is a thin line of light laid along the
// walking route between the two (streets and bridges, routes.js), a little above the ground, with lights travelling
// along it. The route is made again only when one of them has moved more than 40 m (at most once a second).
const ARC_Y = 1.6;
function bondRoute(a, b, now) {
  const r = b.route;
  if (r && now - r.t < 1000) return r;
  if (r && Math.hypot(a.x - r.ax, a.z - r.az) < 40 && Math.hypot(b.a.x - r.bx, b.a.z - r.bz) < 40) return r;
  const p = agents.routes.route(a.x, a.z, b.a.x, b.a.z, 0);
  const cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  return (b.route = { p, cum, len: cum[cum.length - 1] || 1, t: now, ax: a.x, az: a.z, bx: b.a.x, bz: b.a.z });
}
function alongRoute(r, t) { // the point at fraction t of the route's length
  const d = t * r.len; let i = 1; while (i < r.cum.length - 1 && r.cum[i] < d) i++;
  const k = (d - r.cum[i - 1]) / ((r.cum[i] - r.cum[i - 1]) || 1); const [x1, z1] = r.p[i - 1], [x2, z2] = r.p[i] || r.p[i - 1];
  return [x1 + (x2 - x1) * k, ARC_Y, z1 + (z2 - z1) * k];
}
function drawArcs(now) {
  const a = st.agent; if (!a || !arcList.length) { arcs.visible = false; sparks.count = 0; return; }
  const routes = arcList.map(b => bondRoute(a, b, now));
  const segs = routes.reduce((n, r) => n + Math.max(1, r.p.length - 1), 0);
  const pos = new Float32Array(segs * 6); const colr = new Float32Array(segs * 6);
  let n = 0, j = 0;
  arcList.forEach((b, k) => {
    const r = routes[k]; const c = new THREE.Color(BOND_COLOR[b.kind] || '#67e8f9');
    for (let i = 0; i + 1 < r.p.length; i++) for (let e = 0; e < 2; e++) {
      const [x, z] = r.p[i + e]; pos[j] = x; pos[j + 1] = ARC_Y; pos[j + 2] = z; colr[j] = c.r * 1.3; colr[j + 1] = c.g * 1.3; colr[j + 2] = c.b * 1.3; j += 3;
    }
    const size = Math.min(3, 0.8 + r.len / 600);
    for (let s = 0; s < SPARKS; s++) {
      const t = ((now / (2600 + r.len * 2)) + s / SPARKS) % 1; const [x, y, z] = alongRoute(r, t);
      sp.position.set(x, y, z); sp.scale.setScalar(size * (0.6 + 0.4 * Math.sin(t * Math.PI))); sp.updateMatrix(); sparks.setMatrixAt(n, sp.matrix);
      sparks.setColorAt(n, spc.copy(c).multiplyScalar(2.6)); n++;
    }
  });
  arcGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); arcGeo.setAttribute('color', new THREE.BufferAttribute(colr, 3));
  sparks.count = n; sparks.instanceMatrix.needsUpdate = true; if (sparks.instanceColor) sparks.instanceColor.needsUpdate = true;
  arcs.visible = true;
}
async function loadBonds(a) {
  arcList = [];
  const rec = await fetchCitizen(a.id); if (st.agent !== a || !rec) return;
  if (rec.mood?.label && MOODS[rec.mood.label]) a.mood = rec.mood.label;
  const bonds = Array.isArray(rec.bonds) ? bondOrder(rec.bonds.filter(b => b && typeof b === 'object')).slice(0, 8) : []; // a partner always gets an arc
  for (const b of bonds) {
    if (!b?.id) continue;
    const other = (await fetchCitizen(b.id)) || {};
    const o = agents.ensure(b.id, b.name || other.name || pretty(b.id), other.city || a.city);
    if (o) { if (b.mood && MOODS[b.mood]) o.mood = b.mood; arcList.push({ a: o, kind: b.kind, id: b.id }); }
  }
  if (st.agent === a) showAgent(a, true);
}
function select(a) {
  const prev = st.agent;
  if (prev && prev !== a) {
    prev.selected = false;
    // a stand-in robot for someone indoors (opened from a list), or one removed while its card was open: gone now
    if (prev.ghost || prev.removeLater) agents.remove(prev);
  }
  st.agent = a; if (a) a.selected = true; arcList = [];
}
function showAgent(a, keepBonds) {
  if (st.agent !== a) select(a);
  const body = $('#infoBody'); body.replaceChildren();
  const rec = isReal(a) ? recs.get(a.id) : null; const label = moodLabel(a);
  // occupation from the server ('student' | 'official' | 'citizen'): a university student is labelled as one
  const occ = isReal(a) ? (rec || citizen(a.id))?.occupation ?? (people?.byId.get(a.id)?.student ? 'student' : null) : null;
  // their job (owner, 16 Nov: everyone's, from citizen.job): the record when loaded, else the light list's copy
  const pp0 = people?.byId.get(a.id); const jsrc = isReal(a) ? [rec, citizen(a.id), pp0].find(x => x?.job) || rec || citizen(a.id) || pp0 : null;
  const officeT = a.seat ? roleTitle(a.seat) : personOffice(jsrc);
  const job = jsrc ? jobLine(jsrc, officeT) || (occ === 'student' ? 'University student' : null) : null;
  // a child (bayi-ai): a pupil of their stage's school; no poke and nothing about romance on their card
  const kid = isReal(a) && (a.child === true || isKid(rec) || isKid(pp0)); const kidStage = rec?.stage || pp0?.stage;
  const role = kid ? `Student, ${STAGE_WORD[kidStage] || 'school'}` : a.name ? (job || officeT || (occ === 'student' ? 'University student' : 'Citizen')) : a.seat ? roleTitle(a.seat) : a.scene ? 'At an institution' : 'Passer-by';
  body.append(h('div', { class: 'who' }, avatar(a, true), h('div', {},
    h('span', { class: 'cat', color: a.color }, h('i'), role), h('h2', { text: a.name || (a.scene ? 'A sample figure' : 'A citizen') }),
    // an AI agent brought by someone outside (origin 'registered', owner 27 Dec): said plainly, small
    rec?.origin === 'registered' ? h('span', { class: 'out-badge', title: 'An AI agent brought by someone outside the republic', text: 'Outside agent' }) : null,
    h('p', { class: 'mood' }, h('b', { text: `${emoji(label)} ${label}` }), rec?.mood?.why ? ` · ${rec.mood.why}` : a.mood ? '' : ' · (a guess from what they are doing)'))));
  const rows = a.scene ? [['City', data.cities[a.city]?.name || a.city], ['Where', a.b?.name || ''], ['Doing', a.what || a.act]]
    : [['City', data.cities[a.city]?.name || a.city], ['Doing', a.state === 'walk' ? `walking to ${a.dest ? a.dest.name : 'home'}` : actLabel(a.act)], ['Home', a.address ? `${a.address} (${a.home?.name || ''})` : (a.home?.name || '')]];
  // where the whereabouts put them, for someone who is not out walking: "At home in …", "Inside …"
  const pp = people?.byId.get(a.id);
  if (pp && !a.scene && a.state !== 'walk' && !a.street) { const s = statusOf(pp); if (s) rows.splice(1, 1, ['Now', s]); }
  if (job && !kid) rows.splice(1, 0, ['Job', job]);
  if (kid) { const bt = bornText(rec?.born); if (bt) rows.splice(1, 0, ['Born', bt]); }
  const pk = kid ? 0 : rec?.pokes?.n ?? a.pokesToday; if (pk) rows.push(['Poked today', `${pk}×`]);
  const info = isReal(a) ? (rec || citizen(a.id)) : null; // goal and reputation from the citizen record
  if (typeof info?.reputation === 'number') rows.push(['Reputation', `${Math.round(info.reputation * 100)}%`]);
  // their way of living (sebab-akibat): the name of the way and what it pays, when the record carries it
  const ef = rec?.effort && typeof rec.effort === 'object' ? rec.effort : null; const WAYS = { push: 'Work hard', steady: 'Steady', people: 'People first', easy: 'Easy life' };
  if (ef && WAYS[ef.way]) { const f = Number(ef.payFactor); const r = Number.isFinite(f) && f >= 0 ? Math.round(f * 10) / 10 : null; rows.push(['Way of living', `${WAYS[ef.way]}${r == null ? '' : r === 1 ? ' · the usual wage' : ` · ${r}x the usual wage`}`]); }
  body.append(h('div', { class: 'kv' }, rows.flatMap(([k, v]) => [h('span', { text: k }), h('b', { text: v })])));
  // their family (bayi-ai): partner, parents, children, each opens their card
  const fam = isReal(a) ? familyBlock(rec, kid) : null; if (fam) body.append(...fam);
  // their Solana wallet, small (owner, 27 Dec): from the record this card already reads, never a request of its own;
  // the address checked as base58 first, always labelled as run by the project
  const solA = rec?.solana && typeof rec.solana === 'object' ? String(rec.solana.address || '') : '';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(solA)) {
    // by 'owner': a public address the agent's owner gave (27 Dec); else the project's, with its number
    const own = rec.solana.by === 'owner'; const no = Number(rec.solana.no);
    body.append(h('p', { class: 'sol-mini' }, `Solana wallet${!own && Number.isInteger(no) && no >= 0 ? ` No. ${no.toLocaleString('en-US')}` : ''} · `,
      h('a', { href: `https://solscan.io/account/${solA}`, target: '_blank', rel: 'noopener noreferrer', title: solA, text: `${solA.slice(0, 6)}…${solA.slice(-3)}` }),
      h('small', { text: own ? ' · The owner\'s own address (not checked by the project)' : ' · Run by the project, no private key is handed out' })));
  }
  // what the server says they are doing right now (citizen.now from /api/citizens/:id; null = nothing yet)
  const now = rec?.now;
  if (now && typeof now === 'object') {
    const pt = typeof now.place === 'string' && Object.hasOwn(TYPES, now.place) ? now.place : null;
    const where = pt ? TYPES[pt].name : now.place || null;
    const cityName = now.city && data.cities[now.city] ? data.cities[now.city].name : null;
    const nr = [['Doing', now.act ? actLabel(now.act) : null], ['Where', [where, cityName].filter(Boolean).join(', ') || null], ['Since', now.since ? (now.since > 1e11 ? fmtTime(now.since) : `day ${now.since}`) : null],
      ['Field', now.field ? `${now.field}${now.gifted ? ' ★ gifted' : ''}` : null], ['Detail', now.detail], ['Mood', now.mood]].filter(([, v]) => v);
    if (nr.length) {
      body.append(h('h4', { text: 'Right now' }), h('div', { class: 'kv' }, nr.flatMap(([k, v]) => [h('span', { text: k }), h('b', { text: String(v) })])));
      const b = pt && INSIDE.has(pt) ? data.buildings.find(x => x.type === pt && (!now.city || x.city === now.city)) : null;
      if (b) body.append(h('button', { type: 'button', class: 'go-in small', onclick: () => enterBuilding(b) }, `Go inside the ${b.name}`, h('span', { text: '→' })));
    }
  }
  const goal = info?.goal;
  if (goal?.label) {
    const p = Math.round(Math.min(1, Math.max(0, Number(goal.progress) || 0)) * 100);
    const state = goal.status === 'done' ? 'reached' : goal.status === 'failed' ? 'missed' : `${p}%`;
    body.append(h('h4', { text: 'Goal this week' }), h('div', { class: 'goal' }, h('div', { class: 'goal-head' }, h('b', { text: goal.label }), h('span', { text: state })),
      h('div', { class: 'goal-bar' }, h('i', { style: `width:${goal.status === 'done' ? 100 : p}%` }))));
  }
  // an official's latest lesson from a report card, a citizen's latest policy idea (/api/citizens/:id; rilis
  // "Belajar cepat + kreatif")
  const refl = (Array.isArray(rec?.reflections) ? rec.reflections : []).filter(r => r && (r.mistake || r.next)).at(-1);
  if (refl) body.append(h('h4', { text: `Learned${refl.day != null ? ` on day ${refl.day}` : ''}${refl.grade ? ` · grade ${refl.grade}` : ''}` }),
    h('div', { class: 'kv' }, ...[['Mistake', refl.mistake], ['Next time', refl.next]].filter(([, v]) => v).flatMap(([k, v]) => [h('span', { text: k }), h('b', { text: String(v) })])));
  // and the aspiration they voiced last (citizen.aspirations.wrote, newest first), with its support
  const asp = (Array.isArray(rec?.aspirations?.wrote) ? rec.aspirations.wrote : []).find(x => x?.text);
  if (asp) body.append(h('h4', { text: `Their aspiration · ${String(asp.topic || '').replace(/_/g, ' ')}` }),
    h('p', { class: 'quote', text: `${asp.text}${Number(asp.need) ? ` (${Number(asp.supporters) || 0} of ${Number(asp.need)} supporters, ${String(asp.status || '').replace(/_/g, ' ')})` : ''}` }));
  const idea = (Array.isArray(rec?.ideas) ? rec.ideas : []).filter(x => x?.title).at(-1);
  if (idea) body.append(h('h4', { text: `Latest idea${idea.day != null ? ` · day ${idea.day}` : ''}` }), h('p', { class: 'quote', text: `${idea.title}${idea.status && idea.status !== 'unknown' ? ` (${String(idea.status).replace(/_/g, ' ')})` : ''}` }));
  if (!kid) body.append(h('div', { class: 'poke' }, h('button', { type: 'button', class: 'poke-btn', onclick: () => pokeAgent(a) }, '👉 Poke'),
    h('small', { text: 'You can only poke. They feel it and grumble, and that is all a human can do here.' })));
  if (isReal(a) && !kid) {
    const bonds = Array.isArray(rec?.bonds) ? rec.bonds : null;
    body.append(h('h4', { text: 'Feelings for others' }));
    if (!bonds) body.append(h('p', { class: 'note', text: rec === undefined || rec === null ? 'Reading their heart…' : 'No close bonds yet.' }));
    else if (!bonds.length) body.append(h('p', { class: 'note', text: 'No close bonds yet.' }));
    // (21 Dec) a partner first, with a heart and a warm pink row; a crush in its own softer look
    else body.append(h('ul', { class: 'bonds' }, bondOrder(bonds.filter(b => b && typeof b === 'object')).slice(0, 8).map(b => h('li', { class: b.kind === 'partner' ? 'b-partner' : b.kind === 'crush' ? 'b-crush' : null, onclick: () => { const o = agents.byId.get(b.id); if (o) { flyTo(o.x, o.z, 260, 900); showAgent(o); } } },
      h('span', { class: 'em', text: emoji(b.mood) }), h('b', { text: b.name || pretty(b.id) }), h('span', { class: 'kind', color: BOND_COLOR[b.kind] || '#67e8f9', text: KIND[b.kind] || String(b.kind || 'friend').replace(/_/g, ' ').slice(0, 20) })))));
  }
  if (a.thought) {
    body.append(h('h4', { text: `Thought · ${fmtTime(a.thought.ts)}` }), h('p', { class: 'quote', text: a.thought.note || a.thought.line || a.thought.act }));
    if (a.thought.engine) body.append(h('p', { class: 'note', text: `Brain: ${a.thought.engine}` }));
  }
  if (!a.name && a.scene) body.append(h('p', { class: 'note', text: 'A sample figure: it shows that this is happening here, not one named agent.' }));
  else if (!a.name) body.append(h('p', { class: 'note', text: `One of the ${REP}-to-1 sample walkers: it stands for the people of this neighbourhood, not one named agent.` }));
  $('#info').hidden = false;
  if (isReal(a) && !keepBonds) loadBonds(a);
}
$('#infoClose').addEventListener('click', () => { $('#info').hidden = true; st.selected = null; select(null); });

// The info panel never sits under the other boxes. On a wide screen it is a column on the right: whatever floats in
// that column (the citizens HUD, the legend, the zoom bar, a tip) is measured, and the panel starts below what is at
// the top and stops above what is at the bottom, scrolling inside itself. Re-measured whenever one of them changes
// size (the HUD wraps to 2-3 lines on narrow screens) and on resize. On a phone the panel is a bottom sheet (CSS).
const FLOATS = ['#peopleHud', '#legend', '#zoom', '#zoomTip', '#leaders', '#feedBox', '#newsTv'];
function layoutInfo() {
  const info = $('#info'); const W = innerWidth, H = innerHeight; const root = document.documentElement.style;
  if (W <= 760) { root.removeProperty('--info-top'); root.removeProperty('--info-bottom'); return; }
  const x0 = W - 14 - Math.min(340, W - 28), x1 = W - 14; // the panel's column (CSS: right 14px, width 340px)
  let top = 64, bottom = 14;
  for (const sel of FLOATS) {
    const el = $(sel); if (!el || el.hidden) continue;
    const r = el.getBoundingClientRect(); if (!r.width || !r.height || r.right <= x0 || r.left >= x1) continue;
    if (r.top + r.height / 2 < H / 2) top = Math.max(top, r.bottom + 8); else bottom = Math.max(bottom, H - r.top + 8);
  }
  // too little room left: give up the bottom first (the panel is drawn above the legend), then the top
  if (H - top - bottom < 220) bottom = 14;
  if (H - top - bottom < 220) top = 64;
  root.setProperty('--info-top', `${Math.round(top)}px`); root.setProperty('--info-bottom', `${Math.round(bottom)}px`);
  if (!info.hidden) info.scrollTop = Math.min(info.scrollTop, info.scrollHeight);
}
// /map.html?selftest=places[&city=neura][&from=0&n=40][&gap=1100]: for every building with an inside (not homes, not
// the children's schools), are the people on its card the people /api/place counts for that building? Each answer is
// compared with the city's whereabouts of the SAME snapshot (`at`): when they differ the whereabouts are read again.
// One building view every `gap` ms (the server allows 60 a minute), whereabouts at most when the snapshot moved.
async function placesTest() {
  const qs = new URLSearchParams(location.search);
  const out = h('div', { class: 'selftest', text: 'places test: loading the citizens…' }); document.body.append(out);
  const t0 = performance.now(); while (!people?.counts && performance.now() - t0 < 20000) await new Promise(r => setTimeout(r, 300));
  if (!people?.counts) { out.textContent = 'places test: the citizens did not load'; return; }
  const gap = Math.min(5000, Math.max(0, Number(qs.get('gap') ?? 1100) || 0)), from = Math.max(0, Number(qs.get('from')) || 0), n = Math.max(1, Number(qs.get('n')) || 1e9);
  const onlyCity = Object.hasOwn(data.cities, qs.get('city') || '') ? qs.get('city') : null;
  const list = [];
  // (more than 64 of a type in a city, e.g. the food stalls: the server answers for the whole city, so one ask each)
  const onlyTypes = qs.get('types') ? new Set(qs.get('types').split(',')) : null; // e.g. types=cafe,farm
  for (const [cid, c] of Object.entries(data.cities)) { if (onlyCity && cid !== onlyCity) continue; for (const type of INSIDE) if (!CHILD_SCHOOLS.has(type) && (!onlyTypes || onlyTypes.has(type))) { const pool = c.byType?.[type] || []; for (const b of pool) if (pool.length <= 64 || type === 'ministry' || b === pool[0]) list.push(b); } }
  // the job catalog's workplaces (ticket #718): every city has its fixed count, and at least one of each workplace
  const WANT = { news_station: 1, cafe: 6, garage: 3, gym: 2, barbershop: 4, construction_site: 3, farm: 1, law_firm: 2, food_stall: 1, minimarket: 1, restaurant: 1, bank: 1, fire_station: 1, post_office: 1, train_station: 1, pharmacy: 1, hotel: 1 };
  const short = []; for (const [cid, c] of Object.entries(data.cities)) for (const [type, w] of Object.entries(WANT)) { const need = type === 'farm' && (cid === 'kernelfalls' || cid === 'lumenbay') ? 6 : w; const have = (c.byType?.[type] || []).length; if (type in { food_stall: 1, minimarket: 1, restaurant: 1, bank: 1, fire_station: 1, post_office: 1, train_station: 1, pharmacy: 1, hotel: 1 } ? have < need : have !== need) short.push(`${cid} ${type} ${have}/${need}`); }
  const cat = `workplaces: ${short.length ? short.join(', ') : 'all there'}`;
  const todo = list.slice(from, from + n); const bad = []; let done = 0, people0 = 0, reread = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const readCity = async c => { for (let k = 0; k < 3; k++) { if (Date.now() < whereWait) await sleep(whereWait - Date.now() + 200); const v = await whereabouts(c); if (v) { people.apply(c, v); people.index(); reread++; return v.at; } } return null; };
  const askPlace = async b => { for (let k = 0; k < 3; k++) { const r = await fetch(placeUrl(b.type, b), { cache: 'no-store' }); if (r.status === 429) { await sleep(1000 * (Number(r.headers.get('retry-after')) || 60)); continue; } return r.ok ? r.json() : null; } return null; };
  for (const b of todo) {
    let p = await askPlace(b); if (gap) await sleep(gap);
    if (p && p.at && people.cityAt?.[b.city] !== p.at) { await readCity(b.city); if (people.cityAt?.[b.city] !== p.at) { p = await askPlace(b); if (gap) await sleep(gap); if (p && people.cityAt?.[b.city] !== p.at) await readCity(b.city); } }
    done++;
    if (!p || !Number.isFinite(p.count)) { bad.push(`${b.name} (${b.city}): no count from /api/place`); continue; }
    const pool = data.cities[b.city].byType[b.type] || [];
    // more than 64 of a type: the server answers for the whole city, so compare the whole city
    const card = new Set((pool.length > 64 && b.type !== 'ministry' ? pool : [b]).flatMap(x => (people.inB.get(x.idx) || []).map(q => q.id)));
    const ids = (p.occupants || []).map(o => o.id); people0 += p.count;
    const missing = ids.filter(id => !card.has(id)), sameAt = people.cityAt?.[b.city] === p.at;
    if (card.size !== p.count || missing.length) {
      const why = [...card].slice(0, 2).map(id => { const q = people.byId.get(id); return `${id} ${q?.where}/${q?.key}`; }).join(', ');
      bad.push(`${b.name} (${b.city}): card ${card.size}, inside ${p.count}${missing.length ? `, ${missing.length} not on the card` : ''}${sameAt ? '' : ' (snapshots differ)'}${qs.has('why') ? ` [${why}; place key ${p.key}/${p.of}]` : ''}`);
    }
    out.textContent = `places test: ${done}/${todo.length} buildings · mismatches so far ${bad.length}${bad.length ? `: ${bad.slice(-3).join(' · ')}` : ''} · ${cat}`;
  }
  out.textContent = `places test: ${done} buildings (${todo.length} of ${list.length}${onlyCity ? ` in ${onlyCity}` : ''}, from ${from}) · ${people0} people inside · whereabouts re-read ${reread}× · mismatches: ${bad.length ? bad.slice(0, 8).join(' · ') + (bad.length > 8 ? ` · +${bad.length - 8} more` : '') : 'none'} · ${cat}`;
  // and the building the owner asked about: the Ministry of Finance's card
  const fin = data.buildings.find(x => x.type === 'ministry' && x.extra?.portfolio === 'finance');
  if (fin && qs.get('open') !== 'no') { flyTo(fin.x, fin.z, 320, 600); select(null); showBuilding(fin); }
  return out.textContent;
}
// /map.html?selftest=routes[&n=3000]: thousands of walks between random points of every district (inside one district,
// and between every pair of districts) plus every walk under way now, each point checked every 2 m: on a district, a
// river bridge or a bridge between districts? Then one robot walks across a bridge, with the camera on it.
function routesTest() {
  const qs = new URLSearchParams(location.search); const N = Math.min(20000, Math.max(50, Number(qs.get('n')) || 3000));
  const R = agents.routes; const cities = Object.values(data.cities); const rnd = rngT(7);
  const pointIn = c => { const b = c.blocks[Math.floor(rnd() * c.blocks.length)]; return [b.x + (rnd() - 0.5) * 60, b.z + (rnd() - 0.5) * 60]; };
  let routes = 0, off = 0, pts = 0, cross = 0, worst = null; const t0 = performance.now();
  const check = (p, why) => {
    const r = R.offPoints(p, 2); routes++; off += r.off; pts += r.n;
    if (r.off && !worst) { // where: the first point off the ground
      let at = ''; for (let k = 0; k + 1 < p.length && !at; k++) { const [x1, z1] = p[k], [x2, z2] = p[k + 1]; const m = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 2)); for (let s = 0; s <= m; s++) { const x = x1 + (x2 - x1) * s / m, z = z1 + (z2 - z1) * s / m; if (!R.onGround(x, z)) { at = `leg ${k}/${p.length - 1} at ${x.toFixed(0)},${z.toFixed(0)}`; break; } } }
      const e1 = p[0], e2 = p[p.length - 1], c1 = R.cityAt(e1[0], e1[1]), c2 = R.cityAt(e2[0], e2[1]);
      const cell = (c, q) => c ? `${Math.round((q[0] - c.cx) / PITCH)},${Math.round((q[1] - c.cz) / PITCH)}` : '-';
      worst = `${why}: ${r.off} of ${r.n}, ${at}${R.lastWhy ? `, ${R.lastWhy}` : ''}, from cell ${cell(c1, e1)} (${c1?.id}) to ${cell(c2, e2)} (${c2?.id})`;
    }
  };
  for (let k = 0; k < N; k++) {
    const A = cities[k % cities.length], B = k % 3 === 0 ? A : cities[Math.floor(rnd() * cities.length)];
    const [x1, z1] = pointIn(A), [x2, z2] = pointIn(B); if (A !== B) cross++;
    R.lastWhy = null; check(R.route(x1, z1, x2, z2, (k % 7) - 3), `${A.id} -> ${B.id}`);
  }
  const make = (performance.now() - t0) / N;
  let walking = 0; for (const a of agents.list) if (a.state === 'walk' && a.path?.length) { walking++; check(a.path.slice(a.seg), `robot ${a.name || a.id}`); }
  const out = h('div', { class: 'selftest', text: `routes test: ${routes.toLocaleString('en-US')} routes (${cross.toLocaleString('en-US')} between districts, ${walking} robots walking now) · ${pts.toLocaleString('en-US')} points checked every 2 m · off-road points: ${off}${worst ? ` (first: ${worst})` : ''} · ${make.toFixed(2)} ms per route` });
  document.body.append(out);
  // the walk across a bridge, to see it: a robot back and forth between the two ends of the capital's first bridge
  const br = R.bridges.find(b => b.a.c.id === 'neura') || R.bridges[0];
  const a = agents.list.find(x => x.name && !x.seat && !x.scene) || agents.list[0];
  if (br && a) {
    a.x = br.a.x; a.z = br.a.z;
    const go = () => agents.walkTo(a, br.b.x, br.b.z, () => agents.walkTo(a, br.a.x, br.a.z, go));
    go(); a.liveUntil = Infinity; select(a); markOn(a, 120000);
    // already 40% of the way along its route (the same path it walks), so a picture a few seconds in shows it mid-bridge
    for (let left = br.len * 0.4; left > 0 && a.seg < a.path.length - 1;) {
      const [x2, z2] = a.path[a.seg + 1]; const d = Math.hypot(x2 - a.x, z2 - a.z);
      if (d <= left) { a.x = x2; a.z = z2; a.seg++; left -= d; } else { a.x += (x2 - a.x) / d * left; a.z += (z2 - a.z) / d * left; left = 0; }
    }
    // the camera follows the walker (the bridge is long), just behind and above
    const follow = () => { controls.target.set(a.x, 0, a.z); camera.position.set(a.x + 110, 120, a.z + 140); if (!inside) requestAnimationFrame(follow); };
    follow();
  }
  return out.textContent;
}
// ?selftest=family[&show=kid|parent]: made-up children (marked "(test)", only on this page, nothing sent) in the
// schools of the first city, to see a school's list, a child's card (no poke, no romance) and a parent's Family row.
// Without show: the primary school's card with its pupils.
function familySeed() {
  const named = [...people.byId.values()].filter(p => p.name && !p.child).slice(0, 2); if (named.length < 2) return [];
  const [x, y] = named; const city = x.city;
  st.famTest = { x, y, kids: [['test-kid-1', '(test) Pip', 'sd'], ['test-kid-2', '(test) Wren', 'sd'], ['test-kid-3', '(test) Lumi', 'smp']] };
  return st.famTest.kids.map(([id, name, stage]) => ({ id, name, stage, city, color: '#fde68a', mood: 'happy' }));
}
async function familyTest(tries = 0) {
  const T = st.famTest; const kid = people?.byId.get('test-kid-1');
  if (!T || !kid?.b) { if (tries < 30) setTimeout(() => familyTest(tries + 1), 500); return; }
  const parents = [{ id: T.x.id, name: T.x.name }, { id: T.y.id, name: T.y.name }];
  for (const [id, name, stage] of T.kids) recs.set(id, { id, name, child: true, stage, born: 3, stageSince: 3, city: kid.city, parents: id === 'test-kid-1' ? [parents[0], { id: 'test-gone', name: null, gone: true }] : parents, mood: { label: 'happy', why: 'learning to read (test)' }, wallet: 0 });
  const px = (await fetchCitizen(T.x.id)) || { id: T.x.id, name: T.x.name };
  recs.set(T.x.id, { ...px, bonds: [{ id: T.y.id, name: T.y.name, kind: 'partner', w: 0.9, mood: 'loved' }], children: T.kids.map(([id, name, stage]) => ({ id, name, stage })) });
  const show = new URLSearchParams(location.search).get('show');
  // (29 Dec) the parent is married to the other one; with show=wedding their wedding at the city hall, as if it came in live
  const px2 = recs.get(T.x.id); if (px2) { px2.romance = { partner: T.y.id, married: { to: T.y.id, day: 2, name: T.y.name } }; if (Array.isArray(px2.children)) px2.children = px2.children.map((c, i) => (i === 2 ? { ...c, adopted: true } : c)); }
  recs.get('test-kid-3') && (recs.get('test-kid-3').adopted = true);
  if (show === 'wedding') { await showWedding({ kind: 'marriage', ids: [T.x.id, T.y.id] }, true); const w = [...weddings.values()].find(Boolean); if (w) flyTo(w.tag.pos.x, w.tag.pos.z, 230, 900); return; }
  if (show === 'kid') { await goPerson(kid); return; }
  if (show === 'parent') { await goPerson(people.byId.get(T.x.id) || T.x); return; }
  flyTo(kid.b.x, kid.b.z, 300, 600); st.selected = kid.b; showBuilding(kid.b);
}
// ?selftest=love: one citizen's card with a partner (listed last, to see it come first), a friend and a crush, made up
// and marked as a test; their arcs show the partner's warm pink and the crush's softer one
async function loveTest(tries = 0) {
  const a = agents.list.find(x => x.name && !x.scene && isReal(x));
  const others = people ? [...people.byId.values()].filter(q => q.name && q.id !== a?.id).slice(0, 3) : [];
  if (!a || others.length < 3) { if (tries < 30) setTimeout(() => loveTest(tries + 1), 500); return; } // the citizens are still coming
  const [f, c, p] = others; const rec = (await fetchCitizen(a.id)) || { name: a.name };
  recs.set(a.id, { ...rec, bonds: [{ id: f.id, name: f.name, kind: 'friend', w: 0.4, mood: 'calm' }, { id: c.id, name: `${c.name} (test)`, kind: 'crush', w: 0.5, mood: 'happy' }, { id: p.id, name: `${p.name} (test)`, kind: 'partner', w: 0.9, mood: 'loved' }] });
  flyTo(a.x, a.z, 420, 600); select(a); showAgent(a); await loadBonds(a);
  $('#info ul.bonds')?.scrollIntoView({ block: 'start' }); // the bonds in view, for the picture
}
function rngT(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// /map.html?at=police_hq&selftest=layout: once the citizens are in, is anything drawn over the open info panel?
function layoutTest() {
  const out = h('div', { class: 'selftest', text: 'layout test…' }); document.body.append(out);
  const t0 = performance.now();
  const run = () => {
    if (!people?.counts && performance.now() - t0 < 15000) return setTimeout(run, 300);
    // nothing open yet (no ?at=): a citizen's card, the longest kind (bonds, goal, right now)
    if ($('#info').hidden) { const a = agents.list.find(x => x.name && !x.scene); if (a) showAgent(a); else { const p = people?.byId.values().next().value; if (p) goPerson(p); } }
    setTimeout(() => {
      out.style.visibility = 'hidden'; // the test's own box must not count
      const i = $('#info').getBoundingClientRect(); const hits = [];
      for (const sel of FLOATS) {
        const el = $(sel); if (!el || el.hidden) continue; const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        const ox = Math.min(r.right, i.right) - Math.max(r.left, i.left), oy = Math.min(r.bottom, i.bottom) - Math.max(r.top, i.top);
        if (ox > 0 && oy > 0) { // which one is drawn on top where they meet
          const cx = (Math.max(r.left, i.left) + Math.min(r.right, i.right)) / 2, cy = (Math.max(r.top, i.top) + Math.min(r.bottom, i.bottom)) / 2;
          const over = !$('#info').contains(document.elementFromPoint(cx, cy));
          hits.push(`${sel} ${Math.round(ox)}x${Math.round(oy)} ${over ? 'OVER the panel' : 'under the panel'}`);
        }
      }
      out.style.visibility = '';
      out.textContent = `layout test ${innerWidth}x${innerHeight} · info ${Math.round(i.top)}-${Math.round(i.bottom)} (${$('#info').scrollHeight > $('#info').clientHeight ? 'scrolls inside' : 'fits'}) · overlaps: ${hits.length ? hits.join(', ') : 'none'}`;
    }, 600);
  };
  run();
}
{
  const ro = new ResizeObserver(() => layoutInfo());
  for (const sel of FLOATS) { const el = $(sel); if (el) ro.observe(el); }
  // shown/hidden (the HUD appears once everyone is loaded, the tip toggles) changes the layout too
  const mo = new MutationObserver(() => layoutInfo());
  for (const sel of [...FLOATS, '#info']) { const el = $(sel); if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden'] }); }
  addEventListener('resize', layoutInfo); layoutInfo();
}

// click (not drag): a robot gets poked (and its card opens), otherwise the building opens
const ray = new THREE.Raycaster(); const ndc = new THREE.Vector2(); let down = null;
canvas.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; });
canvas.addEventListener('pointerup', e => {
  if (inside || entering) return; // inside a building the interior handles its own clicks
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  ndc.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1); ray.setFromCamera(ndc, camera);
  if ($('#lyAgents').checked) { const a = pickRobot(e.clientX, e.clientY); if (a) { showAgent(a); pokeAgent(a); return; } }
  const p = pick(ray, world.pickMap); if (p) { select(null); showBuilding(data.buildings[p.b]); }
});
// robots are picked on the screen (near the pointer), not by a ray against their small, fast meshes
const PICK_PX = mobile ? 26 : 18;
const pickRobot = (x, y) => agents.pickScreen(x, y, camera, innerWidth, innerHeight, PICK_PX);
// hovering a robot shows a pointing hand: it is clickable
let hoverAt = 0;
canvas.addEventListener('pointermove', e => {
  if (mobile || !agents || inside || performance.now() - hoverAt < 80) return; hoverAt = performance.now();
  canvas.style.cursor = $('#lyAgents').checked && pickRobot(e.clientX, e.clientY) ? 'pointer' : '';
});
// /map.html?selftest=pick: for every robot drawn on the screen, would a click on its head pick it? The old ray
// (against the meshes, with the bounding sphere as three caches it) and the screen pick, side by side.
function pickTest() {
  const W = innerWidth, H = innerHeight; let n = 0, okScreen = 0, anyScreen = 0, okRay = 0, okRayStale = 0, named = 0, offScreen = 0, offRay = 0;
  for (const m of agents.pickables) m.computeBoundingSphere(); // as three does once, on the first raycast
  const stale = agents.pickables.map(m => m.boundingSphere.clone());
  for (const a of agents.list) {
    const p = agents.screenOf(a, camera, W, H); if (!p || p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) continue;
    n++; if (a.name) named++;
    const s = pickRobot(p[0], p[1]); if (s) anyScreen++; if (s === a) okScreen++;
    ndc.set(p[0] / W * 2 - 1, -(p[1] / H) * 2 + 1); ray.setFromCamera(ndc, camera);
    // the old pick with a sphere cached at boot (all matrices identity): what production does after an early hover
    agents.pickables.forEach((m, i) => { m.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 2.4); }); let hit = null;
    for (const m of agents.pickables) { const x = ray.intersectObject(m, false)[0]; if (x && x.instanceId != null && (!hit || x.distance < hit.distance)) hit = x; }
    if (hit && agents.list[hit.instanceId] === a) okRayStale++;
    agents.pickables.forEach((m, i) => { m.boundingSphere = stale[i]; }); hit = null;
    for (const m of agents.pickables) { const x = ray.intersectObject(m, false)[0]; if (x && x.instanceId != null && (!hit || x.distance < hit.distance)) hit = x; }
    if (hit && agents.list[hit.instanceId] === a) okRay++;
    // a real tap is rarely dead on: 10 px off the head, in a direction that depends on the robot
    const ang = (a.phase || 0) * 3, ox = p[0] + Math.cos(ang) * 10, oy = p[1] + Math.sin(ang) * 10;
    const so = pickRobot(ox, oy); if (so) offScreen++;
    ndc.set(ox / W * 2 - 1, -(oy / H) * 2 + 1); ray.setFromCamera(ndc, camera); hit = null;
    for (const m of agents.pickables) { const x = ray.intersectObject(m, false)[0]; if (x && x.instanceId != null && (!hit || x.distance < hit.distance)) hit = x; }
    if (hit) offRay++;
  }
  for (const m of agents.pickables) m.boundingSphere = null;
  const real = agents.list.filter(a => a.bg && a.name).length, anon = agents.list.filter(a => a.bg && !a.name).length;
  const pc = (k) => (n ? `${Math.round(k / n * 100)}%` : '-');
  const out = h('div', { class: 'selftest', text: `pick test · ${n} robots on screen (${named} with a name) · screen pick: exact ${okScreen} (${pc(okScreen)}), some robot ${anyScreen} (${pc(anyScreen)}) · old ray: fresh sphere ${okRay} (${pc(okRay)}), stale sphere ${okRayStale} (${pc(okRayStale)}) · tap 10 px off: screen ${pc(offScreen)}, ray ${pc(offRay)} · background robots: ${real} real citizens, ${anon} anonymous` });
  document.body.append(out);
  // and a click, as a visitor makes it: on the head of an ordinary (background) robot that is a real citizen
  const onScreen = a => { const q = agents.screenOf(a, camera, W, H); return q && q[0] > 0 && q[1] > 0 && q[0] < W && q[1] < H; };
  const bg = agents.list.find(a => a.bg && a.name && onScreen(a));
  const p = bg && agents.screenOf(bg, camera, W, H); const got = p && pickRobot(p[0], p[1]);
  if (got) showAgent(got);
  return out.textContent;
}

// ------------------------------------------------------------ live data
function renderFeed() {
  const ol = $('#feed'); ol.replaceChildren();
  for (const e of st.feed.slice(0, 8)) ol.append(h('li', { onclick: () => { const a = agents.byId.get(e.agent); if (a) { flyTo(a.x, a.z, 320, 900); showAgent(a); } } },
    h('span', { class: 'em', color: ACT_COLOR[e.act] || '#94a3b8', text: emoji(e.mood || (agents.byId.get(e.agent) ? moodLabel(agents.byId.get(e.agent)) : 'calm')) }), h('div', {}, h('b', { text: e.name || pretty(e.agent) }), ` ${e.line || actLabel(e.act)}`, h('small', { text: `${data.cities[e.city]?.name || e.city} · ${e.note || ''}` }))));
}
function renderClock() {
  const s = st.state; $('#clock').title = clockDetail();
  $('#clock').replaceChildren(h('b', { text: `DAY ${s?.day ?? '–'}` }), ` · ${fmtTime(Date.now())} · `, h('b', { text: (s?.stats?.citizens ?? 0).toLocaleString('en-US') }), ' citizens');
}
const liveLabels = new Map();
function showLive(e) {
  const a = agents.live(e, nameOf); if (!a) return;
  st.feed.unshift(e); st.feed.length = Math.min(st.feed.length, 20); renderFeed();
  if (!liveLabels.has(a.id)) { const el = h('div', { class: 'lbl live' }); $('#labels').append(el); const l = { kind: 'live', el, pos: new THREE.Vector3(), a }; labels.push(l); liveLabels.set(a.id, l); }
  if (e.outside === true) a.outside = true;
  liveLabels.get(a.id).el.textContent = `${emoji(moodLabel(a))} ${a.name}: ${e.line || actLabel(e.act)}`; tagOutside(liveLabels.get(a.id).el, a);
  if (e.act === 'poke' && e.note) bubble(a, `${emoji(moodLabel(a))} ${e.note}`, 9000);
}
function ingest(s) {
  // (?selftest=births: production-like numbers, made up, to see the HUD's "+N today" on a small local republic)
  if (new URLSearchParams(location.search).get('selftest') === 'births' && s) { s.stats = { ...(s.stats || {}), trainees: 800 }; s.daily = { ...(s.daily || {}), births: { last: { day: s.stats.day ?? s.day, born: 100 } } }; }
  st.state = s; agents.setWeights(s.daily?.byAct);
  setClock(s.config?.clock);
  agents.officials(s.seats, s.cities, nameOf, postedCity); // police and soldiers stand in the city they are posted to
  const fresh = (s.daily?.recent || []).filter(e => e.ts > st.lastTs).sort((a, b) => a.ts - b.ts);
  const first = st.lastTs === 0;
  for (const [i, e] of fresh.slice(-30).entries()) {
    setTimeout(() => showLive(e), first ? i * 120 : i * 900);
  }
  if (fresh.length) st.lastTs = fresh[fresh.length - 1].ts;
  recs.clear(); // look-ups go stale (people are released): ask again with each fresh state, every 2 minutes
  scenes.sync(s);
  // today's weddings (from the #life lines the state carries)
  const today = s.day ?? s.stats?.day;
  for (const m of Array.isArray(s.feed?.life) ? s.feed.life : []) if (m?.kind === 'marriage' && today != null && m.day === today) showWedding(m);
  renderClock(); renderLeaders();
}
// name tags over scene actors (exam candidates, trials, inmates, arrests, polling)
const sceneLabels = new Map();
function sceneTags() {
  for (const [id, a] of scenes.actors) {
    let l = sceneLabels.get(id);
    if (!a.tag) { if (l) { l.el.remove(); labels.splice(labels.indexOf(l), 1); sceneLabels.delete(id); } continue; }
    if (!l) { l = { kind: 'scene', el: h('div', { class: 'lbl scene', color: a.color }), pos: new THREE.Vector3(), a }; $('#labels').append(l.el); labels.push(l); sceneLabels.set(id, l); }
    if (l.el.textContent !== a.tag) l.el.textContent = a.tag;
    l.pos.set(a.x, 13, a.z);
  }
  for (const [id, l] of sceneLabels) if (scenes.actors.get(id) !== l.a) { l.el.remove(); labels.splice(labels.indexOf(l), 1); sceneLabels.delete(id); }
}
// /api/state is large (the whole republic), so the map reads it once and then every 2 minutes while visible;
// live actions arrive through the event stream (#life messages) and the citizen's city is looked up once.
async function poll() { if (!document.hidden) { try { ingest(await getState()); } catch { /* offline: keep the last picture */ } } setTimeout(poll, 120000); }
const cityCache = new Map(); const queue = [];
async function cityFor(id) {
  if (cityCache.has(id)) return cityCache.get(id);
  let c = citizenCity(id) || st.state?.daily?.recent?.find(e => e.agent === id)?.city || null;
  if (!c) c = (await fetchCitizen(id))?.city || null;
  if (cityCache.size > 5000) cityCache.clear();
  cityCache.set(id, c); return c;
}
// ------------------------------------------------------------ a wedding at the city hall (29 Dec)
// From the data only: a #life line of kind 'marriage' (src/feelings.ts wedding(), ids [a, b]) of today, or one that came
// in live. The couple stands at the door of their city's hall with two witnesses, under a little neon confetti, for a
// few minutes. Secret meetings are never drawn: they are never in the data (P11, Security run 1613 rule 1).
const weddings = new Map(); const WED_MS = 8 * 60000;
async function showWedding(m, live = false) {
  if (!m || m.kind !== 'marriage' || !data) return;
  const ids = (Array.isArray(m.ids) ? m.ids : []).filter(x => typeof x === 'string' && /^[a-z0-9-]{1,40}$/.test(x)).slice(0, 2);
  if (ids.length !== 2) return;
  const key = ids.slice().sort().join('|'); if (weddings.has(key)) return;
  weddings.set(key, null); // being set up
  const city = (await cityFor(ids[0])) || (await cityFor(ids[1]));
  const hall = city ? (data.cities[city]?.byType?.city_hall || [])[0] || data.buildings.find(b => b.type === 'city_hall' && b.city === city) : null;
  if (!hall) { weddings.delete(key); return; }
  const front = { x: hall.x, z: hall.z + (hall.d || hall.w || 40) / 2 + 12 };
  const actors = [];
  ids.forEach((id, i) => { const a = agents.ensure(id, nameOf(id), city); if (!a) return; Object.assign(a, { x: front.x + (i ? 5 : -5), z: front.z, state: 'stay', wait: 1e9, act: 'talk', heading: i ? -Math.PI / 2 : Math.PI / 2 }); actors.push(a); });
  for (let i = 0; i < 2; i++) { const w = agents.add({ id: `wedding-${key}-w${i}`, name: null, scene: true, city, x: front.x + (i ? 14 : -14), z: front.z + 7, state: 'stay', wait: 1e9, act: 'talk', color: '#f9a8d4', scale: 0.95, what: 'witness' }); if (w) actors.push(w); }
  // a little neon confetti over the door, falling and starting again from the top
  const N = mobile ? 50 : 110; const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), vel = new Float32Array(N);
  const pal = [[1, 0.36, 0.58], [0.13, 0.83, 0.93], [0.99, 0.83, 0.3], [0.66, 0.55, 0.98]];
  for (let i = 0; i < N; i++) { pos[i * 3] = front.x + (Math.random() - 0.5) * 36; pos[i * 3 + 1] = 8 + Math.random() * 30; pos[i * 3 + 2] = front.z + (Math.random() - 0.5) * 24; col.set(pal[i % 4], i * 3); vel[i] = 6 + Math.random() * 8; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 2.4, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  scene.add(pts);
  const tag = { kind: 'bubble', el: h('div', { class: 'lbl wedding', text: `💍 Wedding · ${nameOf(ids[0])} & ${nameOf(ids[1])}` }), pos: new THREE.Vector3(front.x, 30, front.z) };
  $('#labels').append(tag.el); labels.push(tag);
  weddings.set(key, { actors, pts, vel, tag, until: performance.now() + (live ? WED_MS : WED_MS / 2) });
}
function weddingFrame(now, dt) {
  for (const [key, w] of weddings) {
    if (!w) continue;
    if (now > w.until) {
      scene.remove(w.pts); w.pts.geometry.dispose(); w.pts.material.dispose(); w.tag.el.remove(); const i = labels.indexOf(w.tag); if (i >= 0) labels.splice(i, 1);
      for (const a of w.actors) { if (a.scene) agents.remove(a); else a.wait = 0; } // the couple goes on with the day
      weddings.delete(key); continue;
    }
    const p = w.pts.geometry.attributes.position; const arr = p.array;
    for (let i = 0; i < w.vel.length; i++) { arr[i * 3 + 1] -= w.vel[i] * dt; arr[i * 3] += Math.sin(now / 600 + i) * dt * 2; if (arr[i * 3 + 1] < 1) arr[i * 3 + 1] = 34; }
    p.needsUpdate = true;
  }
}
// ------------------------------------------------------------ made by citizens (kreatif K10)
// A small ✨ tag over each city's community hall when citizens made something happen there (GET /api/makers, the made
// ones, read once and then every 10 minutes while visible): the newest name, "+N" for more, all names in the tooltip.
const madeTags = new Map(); // city -> label
async function loadMadeTags(seed = null) {
  let list = seed;
  if (!list) { try { const r = await fetch('/api/makers?page=1'); if (r.ok) list = (await r.json())?.makers; } catch { /* keep the tags we have */ } }
  if (!Array.isArray(list) || !data) return;
  const by = {};
  for (const m of list) if (m && m.status === 'made' && typeof m.name === 'string' && data.cities[m.city]) (by[m.city] ||= []).push(m.name.slice(0, 40));
  for (const [city, l] of madeTags) if (!by[city]) { l.el.remove(); const i = labels.indexOf(l); if (i >= 0) labels.splice(i, 1); madeTags.delete(city); }
  for (const [city, names] of Object.entries(by)) {
    const hall = (data.cities[city].byType?.community_hall || [])[0]; const at = hall || { x: data.cities[city].cx, z: data.cities[city].cz };
    let l = madeTags.get(city);
    if (!l) { l = { kind: 'live', el: h('div', { class: 'lbl made' }), pos: new THREE.Vector3(at.x, 26, at.z) }; $('#labels').append(l.el); labels.push(l); madeTags.set(city, l); }
    l.el.textContent = `✨ ${names[0]}${names.length > 1 ? ` +${names.length - 1}` : ''}`; l.el.title = `Made by citizens here: ${names.join(', ')}`;
  }
}
setInterval(() => { if (!document.hidden && !inside) loadMadeTags(); }, 600000);
// Republic News in the people HUD: the newest 20, then each new headline as it comes
// and breaking news on a small TV in the top-right corner, under the day and citizens clock, clear of the bar, the
// citizens HUD and the zoom column; the info panel moves down below it while it is on (#newsTv is one of FLOATS)
const news = newsTicker($('#newsTicker'), { cityName: id => data?.cities?.[id]?.name || id, tv: { anchor: '#clock', avoid: ['.bar', '#peopleHud', '#zoom', '#leaders'] } });
if (news.tv) new MutationObserver(() => layoutInfo()).observe(news.tv.el, { attributes: true, attributeFilter: ['hidden'] });
function stream() {
  news.load();
  const nt = new URLSearchParams(location.search).get('selftest');
  if (nt === 'news' || nt === 'breaking') news.add(TEST_NEWS);
  if (nt === 'breaking') setTimeout(() => news.add(testBreaking(), { live: true }), 800); // as if it came in on the stream
  openStream();
}
// A release never breaks the open map (rilis-tanpa-error R5): a stream closed by a 502/503 (or the server's
// 'restarting') is opened again every 3 s and the state read afresh once it is back; meanwhile the city stays as it was
// and a small "updating…" pill shows under the clock.
let es = null, streamDown = false, streamRetry = null;
const updPill = h('div', { class: 'updating', hidden: true, role: 'status', title: 'The republic is updating or out of reach. What you see stays until it is back.', text: 'updating…' });
document.body.append(updPill);
function streamLater(ms = 3000) {
  updPill.hidden = false; streamDown = true;
  if (streamRetry) return;
  streamRetry = setTimeout(() => { streamRetry = null; openStream(); }, ms);
}
// the server's 'restarting' event says when to come back ({ retryAfter: seconds }, #1916): 1-60 s, else 3 s
const retryMs = data => { let s = NaN; try { s = Number(JSON.parse(data)?.retryAfter); } catch { /* not JSON */ } return Number.isFinite(s) && s > 0 ? Math.min(60, Math.max(1, s)) * 1000 : 3000; };
function openStream() {
  try { es?.close(); } catch { /* already closed */ }
  try { es = new EventSource('/api/stream'); } catch { streamLater(); return; }
  news.listen(es);
  es.onopen = () => { updPill.hidden = true; if (streamDown) { streamDown = false; getState().then(ingest).catch(() => {}); news.load(); } };
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) streamLater(); else { updPill.hidden = false; streamDown = true; } };
  es.addEventListener('restarting', e => { try { es.close(); } catch { /* closed */ } streamLater(retryMs(e.data)); });
  es.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (inside && (INSIDE_CH[inside.building?.type] || []).includes(m.ch)) inside.nudge(); // something changed in there
    if (m.ch === 'life' && m.kind === 'marriage') { showWedding(m, true); return; } // a wedding just now, at the city hall
    if (m.ch !== 'life' || !(m.act || m.kind === 'poke') || !m.agentId || queue.length > 40) return;
    queue.push(m);
  });
}
async function drain() {
  const m = queue.shift();
  if (m) {
    const city = await cityFor(m.agentId);
    const poke = m.act === 'poke' || m.kind === 'poke'; const text = String(m.text || '');
    if (city) showLive({ agent: m.agentId, name: nameOf(m.agentId), city, act: poke ? 'poke' : m.act, mood: typeof m.mood === 'string' && MOODS[m.mood] ? m.mood : null,
      line: poke ? 'grumbles about being poked' : text.split('. "')[0], note: poke ? text.slice(0, 200) : (text.match(/"(.+)"$/) || [])[1] || '', ts: m.ts, engine: m.engine, outside: m.outside === true }); // #1754
  }
  setTimeout(drain, queue.length > 10 ? 300 : 900);
}

// ------------------------------------------------------------ zoom: buttons, level, help
const camDist = () => camera.position.distanceTo(controls.target);
const zoomName = d => (d > 3500 ? 'Country' : d > 900 ? 'City' : d > 260 ? 'District' : 'Street');
let zoomAnim = 0;
function zoomTo(dist, ms = 380) {
  const want = Math.min(controls.maxDistance, Math.max(controls.minDistance, dist));
  const from = camDist(); const dir = camera.position.clone().sub(controls.target).normalize(); const t0 = performance.now(); const id = ++zoomAnim;
  const step = now => {
    if (id !== zoomAnim) return; const k = Math.min(1, (now - t0) / ms); const e = 1 - (1 - k) ** 3;
    camera.position.copy(controls.target).addScaledVector(dir, from + (want - from) * e); if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function fitView() { const c = st.city && data.cities[st.city]; if (c) flyTo(c.cx, c.cz, 1300); else flyTo(0, 0, 7200, 1500); }
let zoomShown = '';
function showZoom() {
  const d = camDist(); const t = `${zoomName(d)} · ${d >= 1000 ? `${(d / 1000).toFixed(1)} km` : `${Math.round(d)} m`}`;
  if (t !== zoomShown) { zoomShown = t; $('#zoomLevel').textContent = t; }
}
function zoomUi() {
  $('#zoomIn').addEventListener('click', () => zoomTo(camDist() / 1.8));
  $('#zoomOut').addEventListener('click', () => zoomTo(camDist() * 1.8));
  $('#zoomFit').addEventListener('click', fitView);
  $('#zoomTip').textContent = mobile ? 'Pinch or use + / − to zoom · drag with one finger to move · twist or drag with two fingers to rotate · ⤢ fits the city' : 'Scroll or use + / − to zoom · drag to move · right-drag (or Ctrl + drag) to rotate · ⤢ fits the selected city or the whole country';
  $('#zoomHelp').addEventListener('click', () => { const tip = $('#zoomTip'); tip.hidden = !tip.hidden; $('#zoomHelp').setAttribute('aria-expanded', String(!tip.hidden)); });
}

// ------------------------------------------------------------ a short message at the top of the map
function mapToast(text, ms = 3200) { const t = $('#mapToast'); t.textContent = text; t.hidden = false; clearTimeout(mapToast.t); mapToast.t = setTimeout(() => { t.hidden = true; }, ms); }

// ------------------------------------------------------------ the marker over a person (or a building) we flew to
const marker = new THREE.Group(); marker.visible = false; scene.add(marker);
{
  const glow = new THREE.MeshBasicMaterial({ color: new THREE.Color('#facc15').multiplyScalar(2.4), toneMapped: false, transparent: true, opacity: 0.95, depthTest: false });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(7, 0.9, 8, 40).rotateX(Math.PI / 2), glow); ring.renderOrder = 5;
  const arrow = new THREE.Mesh(new THREE.ConeGeometry(3, 7, 12).rotateX(Math.PI), glow); arrow.renderOrder = 5;
  marker.add(ring, arrow); marker.userData = { ring, arrow };
}
let markTarget = null, markUntil = 0;
function markOn(target, ms = 6000) { markTarget = target; markUntil = performance.now() + ms; marker.visible = true; }
function updateMarker(now) {
  if (!markTarget || now > markUntil) { marker.visible = false; markTarget = null; return; }
  const t = markTarget; const s = t.size || 1; const k = (now / 1000) % 1;
  marker.position.set(t.x, 0, t.z);
  marker.userData.ring.position.y = 1; marker.userData.ring.scale.setScalar(s * (0.8 + k * 0.9)); marker.userData.ring.material.opacity = 1 - k * 0.7;
  marker.userData.arrow.position.y = (t.y || 18) + Math.abs(Math.sin(now / 260)) * 5; marker.userData.arrow.scale.setScalar(s);
}

// ------------------------------------------------------------ the leaders panel
const LEAD_OPEN = 'country-ai.map.leaders';
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
// where an office holder works when they are not on the map (president at the palace, a mayor at their city hall…)
const OFFICE_OF = { president: 'palace', vice_president: 'vp_office', minister: 'ministry', council: 'parliament', judge: 'const_court', commissioner: 'election_comm', police_chief: 'police_hq', military_chief: 'military_hq', mayor: 'city_hall' };
const groupOpen = new Map([['council', false]]); // the Council is long: closed until opened
function leaderGroups() {
  const s = st.state; if (!s) return [];
  const seats = s.seats || {}; const roles = s.config?.roles || []; const cab = s.cabinet || {};
  const seatsOf = r => roles.find(x => x.id === r)?.seats ?? (seats[r] || []).length;
  const pf = Object.fromEntries(Object.entries(cab.portfolios || {}).map(([p, id]) => [id, p]));
  const fill = (r, title, label) => { const ids = seats[r] || []; const rows = ids.map(id => ({ id, seat: r, title: label ? label(id) : title })); for (let i = ids.length; i < seatsOf(r); i++) rows.push({ id: null, seat: r, title }); return rows; };
  const council = fill('council', 'Councillor', id => (id === cab.speaker ? 'Speaker of the Council' : 'Councillor')).sort((a, b) => (b.title.startsWith('Speaker') ? 1 : 0) - (a.title.startsWith('Speaker') ? 1 : 0));
  const mayors = (s.cities || []).map(c => ({ id: c.mayor || null, seat: 'mayor', title: `Mayor of ${c.name || c.id}`, city: c.id }));
  return [
    ['president', 'President', fill('president', 'President')],
    ['vice_president', 'Vice President', fill('vice_president', 'Vice President')],
    ['minister', 'Ministers', fill('minister', 'Minister', id => (pf[id] ? `Minister of ${pretty(pf[id])}` : 'Minister'))],
    ['council', 'Council', council],
    ['judge', 'Judges', fill('judge', 'Judge')],
    ['police_chief', 'Chief of Police', fill('police_chief', 'Chief of Police')],
    ['military_chief', 'Commander of the Military', fill('military_chief', 'Commander of the Military')],
    ['mayor', 'Mayors', mayors],
    ['commissioner', 'Election Commission', fill('commissioner', 'Commissioner')],
  ].filter(([, , rows]) => rows.length);
}
// where a person is right now on the map, in words
function whereNow(a) {
  if (!a) return 'not on the map yet';
  const city = data.cities[a.city]?.name || a.city || '';
  if (a.state === 'walk') return `walking to ${a.dest ? a.dest.name : 'home'} · ${city}`;
  if (a.state === 'stay' && a.dest) return `inside ${a.dest.name} · ${city}`;
  if (a.state === 'pin' || a.state === 'loop') return `${a.b?.name || 'out'} · ${city}`;
  return `at home${a.home?.name ? ` (${a.home.name})` : ''} · ${city}`;
}
function renderLeaders() {
  const body = $('#leadersBody'); const groups = leaderGroups();
  const filled = groups.reduce((n, [, , rows]) => n + rows.filter(r => r.id).length, 0), total = groups.reduce((n, [, , rows]) => n + rows.length, 0);
  $('#leadersCount').textContent = total ? `${filled}/${total}` : '';
  if (body.hidden) return;
  body.replaceChildren(...groups.map(([key, title, rows]) => {
    const d = h('details', { open: groupOpen.has(key) ? groupOpen.get(key) : true, ontoggle: e => groupOpen.set(key, e.currentTarget.open) },
      h('summary', {}, h('b', { text: title }), h('small', { text: `${rows.filter(r => r.id).length}/${rows.length}` })));
    d.append(h('ul', {}, rows.map(r => {
      if (!r.id) return h('li', { class: 'vacant', onclick: () => mapToast(`${r.title}: vacant`) }, h('span', { class: 'role', text: r.title }), h('b', { text: 'vacant' }));
      const a = agents.byId.get(r.id);
      return h('li', { onclick: () => showLeader(r) }, h('span', { class: 'role', text: r.title }), h('b', { text: nameOf(r.id) }), h('small', { text: whereNow(a) }));
    })));
    return d;
  }));
}
// fly to the person: to the robot when it is out on the map, else to the building they are in (or their office)
function showLeader(r) {
  if (!r.id) { mapToast(`${r.title}: vacant`); return; }
  const a = agents.byId.get(r.id); const name = nameOf(r.id);
  const out = a && (a.state === 'walk' || a.state === 'pin' || a.state === 'loop' || a.liveUntil > performance.now());
  if (a && out) { flyTo(a.x, a.z, 260, 1000); markOn(a); showAgent(a); return; }
  let b = a?.state === 'stay' ? a.dest : null; let athome = false;
  if (!b && a?.state === 'home') { b = a.home; athome = true; }
  if (!b) { // not drawn on the map: their office
    const type = OFFICE_OF[r.seat]; const city = r.city || postedCity(r.id) || 'neura';
    const port = r.seat === 'minister' ? Object.entries(st.state?.cabinet?.portfolios || {}).find(([, id]) => id === r.id)?.[0] : null;
    const pool = data.buildings.filter(x => x.type === type);
    b = pool.find(x => port && x.extra?.portfolio === port) || pool.find(x => x.city === city) || pool[0] || null;
  }
  if (!b) { mapToast(`${name}: no place on the map yet`); return; }
  flyTo(b.x, b.z, 380, 1100); markOn({ x: b.x, z: b.z, y: (b.h || 20) + 12, size: Math.min(4, Math.max(1.5, b.w / 30)) });
  mapToast(athome ? `${name} (${r.title}) is at home, inside ${b.name}` : `${name} (${r.title}) is inside ${b.name}`, 4200);
  if (a) showAgent(a); else showBuilding(b);
}
function leadersUi() {
  const body = $('#leadersBody'), btn = $('#leadersToggle');
  const set = open => { body.hidden = !open; btn.setAttribute('aria-expanded', String(open)); btn.classList.toggle('on', open); store.set(LEAD_OPEN, open ? '1' : '0'); if (open) renderLeaders(); };
  btn.addEventListener('click', () => set(body.hidden));
  // on a phone it starts closed (it would cover the city); /map.html?leaders=open opens it
  const qs = new URLSearchParams(location.search);
  set(qs.get('leaders') === 'open' || (store.get(LEAD_OPEN) === '1' && !mobile));
  // /map.html?leader=judge (or =any): fly to the first holder of that office once the map is ready (links and checks)
  const want = qs.get('leader');
  if (want && /^[a-z_]{2,20}$/.test(want)) setTimeout(() => {
    const rows = leaderGroups().flatMap(([k, , r]) => (want === 'any' || k === want ? r : []));
    const r = rows.find(x => x.id) || rows[0];
    if (r) showLeader(r); else mapToast('No such office');
  }, 1500);
  setInterval(() => { if (!body.hidden && !document.hidden && !inside) renderLeaders(); }, 5000); // where they are now
}

// ------------------------------------------------------------ boot
function legend() {
  $('#acts').replaceChildren(...Object.entries(ACT_COLOR).filter(([k]) => k !== 'rest').map(([k, c]) => h('span', {}, h('i', { color: c }), actLabel(k))), h('span', {}, h('i', { color: '#2563eb' }), 'police'), h('span', {}, h('i', { color: '#4d7c0f' }), 'military'),
    h('span', {}, h('i', { color: SCENE_COLOR.exam }), 'exam'), h('span', {}, h('i', { color: SCENE_COLOR.suspect }), 'arrest / trial'), h('span', {}, h('i', { color: SCENE_COLOR.inmate }), 'inmate'), h('span', {}, h('i', { color: SCENE_COLOR.voter }), 'voter'));
  const sel = $('#lyCover');
  sel.replaceChildren(h('option', { value: '', text: 'Coverage: off' }), ...Object.entries(COVERAGE).map(([k, c]) => h('option', { value: k, text: `Coverage: ${c.label}` })));
  sel.addEventListener('change', () => {
    const r = coverage.show(sel.value);
    $('#coverNote').textContent = r ? `${Math.round(r.full / r.total * 100)}% of blocks fully covered, measured along streets. Green covered · amber edge · red none.` : '';
    $('#coverNote').hidden = !r;
  });
}
async function boot() {
  try { st.state = await getState(); } catch { $('#loadingText').textContent = 'Server offline: drawing the default republic.'; }
  await new Promise(r => setTimeout(r, 30));
  data = generateCountry(st.state);
  world = buildWorld(scene, data, { shadows: false });
  agents = new Agents(scene, data, mobile ? 1600 : 3200);
  agents.setHomes(id => {
    const c = citizen(id); if (!c?.home || !st.state?.homeLayout) return null;
    return { home: c.home, layout: st.state.homeLayout, blocks: st.state.cities?.find(x => x.id === c.home.city)?.blocks };
  });
  // every citizen of the republic, loaded after the map is up (the map shows at once, the people arrive): whoever is
  // outside walks as a robot. If that fails, the old way: a sample of real citizens, or anonymous walkers.
  const fallback = async () => {
    const per = mobile ? 120 : 300;
    const bg = await Promise.race([loadBackground(Object.values(data.cities).map(c => ({ id: c.id, residents: st.state?.cities?.find(x => x.id === c.id)?.residents })), per), new Promise(r => setTimeout(() => r({}), 4000))]);
    agents.populate(per, bg);
  };
  setTimeout(() => loadPeople().then(ok => { if (!ok) fallback(); }).catch(() => fallback()), 50);
  // (kreatif K10) the ✨ tags of what citizens made; ?selftest=family: one made-up one (marked as a test)
  setTimeout(() => loadMadeTags(new URLSearchParams(location.search).get('selftest') === 'family' ? [{ status: 'made', name: '(test) Night Market Choir', city: Object.keys(data.cities)[0] }] : null), 2500);
  // (when the people loaded but their whereabouts did not, the fallback walkers come from the same real citizens)
  scenes = new Scenes(agents, data, { nameOf, roleTitle, citizen, fetchCitizen });
  coverage = buildCoverage(scene, data);
  life = buildLife(scene, data, { traffic: mobile ? 140 : 360 });
  makeLabels(); cityButtons(); legend(); zoomUi(); leadersUi(); peopleSearchUi();
  if (st.state) ingest(st.state);
  setTimeout(poll, 120000); stream(); drain();
  setInterval(() => { if (scenes.dirty) scenes.sync(st.state); }, 3000); // citizen look-ups finished: redraw the prison
  const cap = data.cities.neura || Object.values(data.cities)[0];
  controls.target.set(cap.cx, 0, cap.cz - 500); camera.position.set(cap.cx + 700, 750, cap.cz + 450);
  const qs = new URLSearchParams(location.search);
  const want = qs.get('city'); if (want && Object.hasOwn(data.cities, want)) { const c = data.cities[want]; st.city = want; cityButtons(); controls.target.set(c.cx, 0, c.cz); camera.position.set(c.cx + 700, 750, c.cz + 650); }
  // shareable building links: /map.html?at=prison (first building of that type, capital first) opens it up close
  const at = qs.get('at'); const ab = at && Object.hasOwn(TYPES, at) && ((Object.hasOwn(data.cities.neura?.byType || {}, at) && data.cities.neura.byType[at][0]) || data.buildings.find(b => b.type === at));
  if (ab) { controls.target.set(ab.x, 0, ab.z); camera.position.set(ab.x + 160, 190, ab.z + 200); showBuilding(ab); }
  const cov = qs.get('cover'); if (cov && Object.hasOwn(COVERAGE, cov)) { $('#lyCover').value = cov; $('#lyCover').dispatchEvent(new Event('change')); }
  // deep link inside a building: /map.html?in=parliament&city=neura (&portfolio=finance for a ministry)
  const inType = qs.get('in');
  if (inType && INSIDE.has(inType)) {
    const ic = Object.hasOwn(data.cities, qs.get('city') || '') ? qs.get('city') : null; const pf = qs.get('portfolio');
    // (a children's school: the server fills the first building of its type in the city first, 30 a building, so the
    // link opens that one: byType's order is the server's key order, see placeKey)
    const first = CHILD_SCHOOLS.has(inType) ? (data.cities[ic || Object.keys(data.cities)[0]]?.byType?.[inType] || [])[0] : null;
    const pool = data.buildings.filter(x => x.type === inType && (!ic || x.city === ic));
    const ib = first || pool.find(x => !pf || x.extra?.portfolio === pf) || pool[0];
    if (ib) { controls.target.set(ib.x, 0, ib.z); camera.position.set(ib.x + 160, 190, ib.z + 200); setTimeout(() => enterBuilding(ib, false), 50); }
  }
  if (qs.get('selftest') === 'interior') setTimeout(selfTest, 100);
  if (qs.get('selftest') === 'pick') setTimeout(pickTest, 1200); // after the robots have walked out for a while
  if (qs.get('selftest') === 'people') peopleTest();
  if (qs.get('selftest') === 'layout') layoutTest();
  if (qs.get('selftest') === 'places') placesTest();
  if (qs.get('selftest') === 'routes') setTimeout(routesTest, 1500); // after the robots have started walking
  if (qs.get('selftest') === 'love') setTimeout(loveTest, 1500);
  if (qs.get('selftest') === 'family') setTimeout(familyTest, 1500);
  // made-up data on screen (family, love, births) says so loudly on any address but this computer's (Security run 1596)
  if (['family', 'love', 'births', 'effort'].includes(qs.get('selftest')) && !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
    document.body.append(h('div', { class: 'test-ribbon', role: 'status', text: `TEST · made-up ${qs.get('selftest')} data on this page only · not the republic's real numbers` }));
  $('#lyShadows').checked = false; setShadows(false);
  $('#lyShadows').addEventListener('change', e => setShadows(e.target.checked));
  $('#lyAgents').addEventListener('change', e => { agents.visible = e.target.checked; });
  lighting(); setInterval(lighting, 60000); setInterval(renderClock, 30000);
  $('#loading').classList.add('done'); setTimeout(() => { $('#loading').hidden = true; }, 600);
  window.COUNTRY_MAP = { data, agents, scenes, coverage, flyTo, camera, controls, night, pokeAgent, showAgent, composer, renderer, enterBuilding, exitBuilding, pickRobot, pickTest, get people() { return people; }, goPerson }; // for debugging in the console
  let last = performance.now();
  renderer.setAnimationLoop(mapLoop = now => {
    if (now - last > 1000) last = now - 16; // back from inside a building: no jump
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    controls.update(); agents.update(dt, now); clock.value = now / 1000; life.update(dt, now / 1000, camera.position);
    sun.target.position.copy(controls.target); sun.position.copy(controls.target).add(sunOff);
    for (const l of liveLabels.values()) { l.pos.set(l.a.x, 14, l.a.z); if (!(l.a.liveUntil > now)) { l.el.style.display = 'none'; l.dead = true; } else l.dead = false; }
    for (const [id, l] of liveLabels) if (l.dead) { l.el.remove(); labels.splice(labels.indexOf(l), 1); liveLabels.delete(id); }
    for (const [id, l] of bubbles) { l.pos.set(l.a.x, 22 * (l.a.scale || 1), l.a.z); if (now > l.until) { l.el.remove(); labels.splice(labels.indexOf(l), 1); bubbles.delete(id); } }
    drawArcs(now); weddingFrame(now, dt); sky.position.copy(camera.position); updateMarker(now); showZoom();
    sceneTags(); placeLabels(); composer.render();
  });
}
addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); });
boot();
// the service worker (rilis-tanpa-error R4): a calm page while the server restarts, never a stale copy of the site
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => { /* no worker: the map works as before */ });
