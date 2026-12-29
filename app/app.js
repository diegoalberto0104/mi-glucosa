/*PARSE-START*/
// --- Protocolo Bluetooth estándar de glucómetros (Glucose Profile) ---
function sfloat(raw){
  if ([0x07FF,0x0800,0x07FE,0x0802,0x0801].includes(raw)) return NaN;
  let m = raw & 0x0FFF; if (m >= 0x0800) m -= 0x1000;
  let e = raw >> 12; if (e >= 8) e -= 16;
  return m * Math.pow(10, e);
}
const pad = n => String(n).padStart(2,'0');
function parseMedicion(dv){
  let o = 0;
  const flags = dv.getUint8(o); o += 1;
  const seq = dv.getUint16(o, true); o += 2;
  const y = dv.getUint16(o, true), mo = dv.getUint8(o+2), d = dv.getUint8(o+3),
        h = dv.getUint8(o+4), mi = dv.getUint8(o+5), s = dv.getUint8(o+6); o += 7;
  let off = 0;
  if (flags & 0x01){ off = dv.getInt16(o, true); o += 2; }
  let valor = null;
  if (flags & 0x02){
    const v = sfloat(dv.getUint16(o, true)); o += 3;
    // bit 2: 0 = kg/L, 1 = mol/L
    valor = Math.round((flags & 0x04) ? v * 1000 * 18.016 : v * 100000);
  }
  const t = new Date(Date.UTC(y, mo-1, d, h, mi, s) + off * 60000);
  return {
    seq,
    fecha: `${t.getUTCFullYear()}-${pad(t.getUTCMonth()+1)}-${pad(t.getUTCDate())}`,
    hora: `${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`,
    valor
  };
}
function parseContexto(dv){
  let o = 0;
  const flags = dv.getUint8(o); o += 1;
  const seq = dv.getUint16(o, true); o += 2;
  if (flags & 0x80) o += 1;   // flags extendidos
  if (flags & 0x01) o += 3;   // carbohidratos
  const comida = (flags & 0x02) ? dv.getUint8(o) : 0; // 1 antes, 2 después, 3 ayunas
  return { seq, comida };
}
// previo: momento de la medición anterior del mismo día. quien la usa mide en ayunas y 1 h después de cada comida,
// así que nunca se sugiere un momento anterior al siguiente del día (un 8:10 tras ayunas es desayuno)
function momentoSugerido(hora, comida, previo){
  const h = +hora.slice(0,2), orden = ['ayunas','desayuno','almuerzo','cena'];
  if (comida === 3) return 'ayunas';
  let m = (h >= 4 && h < 9) ? 'ayunas' : (h >= 9 && h < 12) ? 'desayuno' : (h >= 12 && h < 17) ? 'almuerzo' : 'cena';
  if (comida === 2 && m === 'ayunas') m = 'desayuno';
  const p = orden.indexOf(previo);
  if (p >= 0) m = orden[Math.max(orden.indexOf(m), Math.min(p + 1, 3))];
  return m;
}
const idDe = (fecha, hora, valor) => `${fecha}T${hora}|${valor}`;
const minutos = hora => +hora.slice(0,2) * 60 + +hora.slice(3,5);
/*PARSE-END*/

// --- Estado ---
const $ = s => document.querySelector(s);
const LS = {
  get(k, d){ try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch(e){ return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} }
};
let cfg = Object.assign({ nombre:'', url:'', clave:'', ayunas:90, despues:140 }, LS.get('mg_cfg', {}));
let regs = LS.get('mg_regs', []);
let borrados = LS.get('mg_borrados', []);
let hojaUrl = LS.get('mg_hoja', '');
const guardarLocal = () => { LS.set('mg_regs', regs); LS.set('mg_borrados', borrados); };
const previoDe = (f, h) => regs.filter(x => x.fecha === f && x.hora < h && x.momento !== 'otro').reduce((p, x) => (!p || x.hora > p.hora) ? x : p, null)?.momento;

const K = ['ayunas','desayuno','almuerzo','cena'];
const NOM = {ayunas:'Ayunas', desayuno:'Después del desayuno', almuerzo:'Después del almuerzo', cena:'Después de la cena', otro:'Otro momento'};
const NP = {ayunas:'ayunas', desayuno:'después del desayuno', almuerzo:'después del almuerzo', cena:'después de la cena'};
const NC = {ayunas:'Ayunas', desayuno:'Desayuno', almuerzo:'Almuerzo', cena:'Cena', otro:'Otro momento'};
const SINT = ['Bien','Con mareo','Con náuseas','Cansada','Con dolor de cabeza','Sudando','Con temblor','Con la vista borrosa'];
const DS = ['dom','lun','mar','mié','jue','vie','sáb'], MS = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
const FRASES = [
  'Qué bueno tenerte por aquí hoy.', 'Ponte cómoda, que hoy no hay afán.', 'Tómate un tecito y siéntate un ratico.',
  'Un ratico de música buena te cae de maravilla.', 'Mira por la ventana un momento, el día está lindo.',
  'Hoy es un buen día para consentirte un poquito.', 'Que hoy te abracen bastante.', 'Que hoy no haya afán.',
  'Que hoy te llegue una buena noticia.', 'Que hoy alguien te haga reír.', 'Ojalá tengas una tarde tranquila.', 'Que hoy te toque un ratico de sol.'
];

const meta = r => r.momento === 'ayunas' ? +cfg.ayunas : K.includes(r.momento) ? +cfg.despues : null;
const metaDe = m => m === 'ayunas' ? +cfg.ayunas : +cfg.despues;
const estado = r => { const m = meta(r); return m == null ? 'neutro' : (r.valor < m ? 'ok' : 'alto'); };
const okV = (m, v) => v < metaDe(m);
const orden = (a, b) => (b.fecha + b.hora).localeCompare(a.fecha + a.hora);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const iso = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const hoyISO = () => iso(new Date());
const sumar = (f, n) => { const [y, m, d] = f.split('-').map(Number); return iso(new Date(y, m-1, d+n)); };
const dow = f => new Date(f + 'T12:00:00').getDay();
const fecha = f => `${DS[dow(f)]} ${+f.slice(8)} ${MS[+f.slice(5,7)-1]}`;
const DL = ['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];
const flarga = f => (f === hoyISO() ? 'Hoy, ' + DL[dow(f)] : DL[dow(f)].charAt(0).toUpperCase() + DL[dow(f)].slice(1)) + ` ${+f.slice(8)} de ${MS[+f.slice(5,7)-1]}`;
const fcorta = f => `${+f.slice(8)} ${MS[+f.slice(5,7)-1]}`;
const cuando = f => f === hoyISO() ? 'hoy' : fecha(f);
const h12 = h => { let [a, b] = h.split(':').map(Number); const s = a >= 12 ? 'p. m.' : 'a. m.'; a = a % 12 || 12; return `${a}:${pad(b)} ${s}`; };
const separarNota = n => { const m = /^\[(.*?)\]\s*/.exec(n || ''); return { sint: m ? m[1].split(', ').filter(Boolean) : [], texto: m ? n.slice(m[0].length) : (n || '') }; };
const esGluc = r => r.origen !== 'manual';
const primera = () => regs.reduce((m, r) => r.fecha < m ? r.fecha : m, hoyISO());

// --- Datos por día ---
function dia(f){
  const rs = regs.filter(r => r.fecha === f).sort((a, b) => a.hora.localeCompare(b.hora));
  const r = {}; K.forEach(m => r[m] = rs.filter(x => x.momento === m));
  return { d:f, r, otros: rs.filter(x => !K.includes(x.momento)) };
}
const dias = (a, b) => { const o = []; for (let f = a; f <= b; f = sumar(f, 1)) o.push(dia(f)); return o; };
const lastN = n => dias(sumar(hoyISO(), -(n-1)), hoyISO());
const flat = ds => ds.flatMap(d => K.flatMap(m => d.r[m].map(x => ({ d:d.d, m, v:x.valor, h:x.hora, c:x.comida, x }))));
const mejor = a => a.length ? a.reduce((p, c) => c.valor > p.valor ? c : p) : null;
function stats(ds){
  const all = flat(ds), ay = all.filter(x => x.m === 'ayunas'), de = all.filter(x => x.m !== 'ayunas');
  const c = a => a.filter(x => okV(x.m, x.v)).length, pct = (a, b) => b ? Math.round(a/b*100) : 0, por = {};
  K.forEach(m => { const a = all.filter(x => x.m === m); por[m] = { n:a.length, ok:c(a), avg:a.length ? Math.round(a.reduce((s, x) => s + x.v, 0) / a.length) : 0 }; });
  return { all, ayN:ay.length, ayOk:c(ay), deN:de.length, deOk:c(de), ayP:pct(c(ay), ay.length), deP:pct(c(de), de.length), por };
}

// --- Iconos ---
const ICO = {
  home:'<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>', hist:'<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>', chart:'<path d="M5 20V10M12 20V4M19 20v-7"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', minus:'<path d="M5 12h14"/>', back:'<path d="M15 5l-7 7 7 7"/>', right:'<path d="M9 5l7 7-7 7"/>',
  close:'<path d="M6 6l12 12M18 6L6 18"/>', drop:'<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z"/>',
  fork:'<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 2-3 5-3 8h3v10"/>',
  bt:'<path d="M7 7l10 10-5 4V3l5 4L7 17"/>', warn:'<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>', check:'<path d="M5 12l5 5 9-10"/>',
  gear:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'
};
const ic = (n, s=18) => `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[n]}</svg>`;
const icc = (n, c='') => `<span class="icc ${c}">${ic(n, 16)}</span>`;
const pill = (r, st='', cm=false) => { const m = meta(r); if (m == null) return ''; const o = r.valor < m;
  return `<span class="pill ${o ? '' : 'alto'}" style="${st}" aria-label="${o ? 'En meta' : 'Por encima de tu meta'}">${o ? 'En meta' : 'Por encima'}${cm ? ` (&lt; ${m})` : ''}</span>`; };

// --- Minigráficas ---
function rangeBars(ds, h){
  const W = 100, step = W / ds.length, bw = 6;
  const yy = v => h - 2 - (h-4) * (Math.min(Math.max(v, 70), 190) - 70) / 120;
  let s = `<svg class="mini" viewBox="0 0 ${W} ${h}" width="100%" height="${h}" aria-hidden="true">`;
  ds.forEach((d, i) => { const ms = flat([d]); if (!ms.length) return;
    const vs = ms.map(x => x.v), lo = yy(Math.min(...vs)), hi = yy(Math.max(...vs)), over = ms.some(x => !okV(x.m, x.v));
    s += `<rect x="${i*step+(step-bw)/2}" y="${hi}" width="${bw}" height="${Math.max(bw, lo-hi)}" rx="3" fill="${over ? '#FF7A6B' : 'rgba(255,255,255,.4)'}"/>`; });
  return s + '</svg>';
}
function barsAy(ds, h){
  const W = 100, step = W / ds.length, bw = 8, yy = v => h - (h-4) * (Math.min(Math.max(v, 60), 100) - 60) / 40;
  let s = `<svg class="mini" viewBox="0 0 ${W} ${h}" width="100%" height="${h}" aria-hidden="true"><line x1="0" x2="${W}" y1="${yy(+cfg.ayunas)}" y2="${yy(+cfg.ayunas)}" stroke="var(--soft2)" stroke-dasharray="3 2" stroke-width=".8"/>`;
  ds.forEach((d, i) => { const x = mejor(d.r.ayunas); if (!x) return; const t = yy(x.valor);
    s += `<rect x="${i*step+(step-bw)/2}" y="${t}" width="${bw}" height="${h-t}" rx="2" fill="${okV('ayunas', x.valor) ? 'var(--soft2)' : 'var(--alto)'}"/>`; });
  return s + '</svg>';
}
function dotMatrix(ds){
  const step = 100 / ds.length;
  let s = `<svg class="mini" viewBox="0 0 100 32" width="100%" height="32" aria-hidden="true">`;
  ds.forEach((d, i) => ['desayuno','almuerzo','cena'].forEach((m, j) => { const x = mejor(d.r[m]), cx = step*(i+.5), cy = 5 + 11*j;
    s += !x ? `<circle cx="${cx}" cy="${cy}" r="1.5" fill="var(--soft2)"/>` : okV(m, x.valor) ? `<circle cx="${cx}" cy="${cy}" r="3.4" fill="var(--card)" stroke="var(--ink)" stroke-width="1.4"/>` : `<circle cx="${cx}" cy="${cy}" r="3.6" fill="var(--alto)"/>`; }));
  return s + '</svg>';
}
function spark(ds){
  const pts0 = ds.map((d, i) => { const x = mejor(d.r.ayunas); return x ? [i, x.valor] : null; }).filter(Boolean);
  if (pts0.length < 2) return `<svg class="mini" viewBox="0 0 100 38" width="100%" height="38" aria-hidden="true"><line x1="0" x2="100" y1="30" y2="30" stroke="var(--soft2)" stroke-dasharray="3 2"/></svg>`;
  const mn = 70, mx = 100, step = 100 / (ds.length - 1);
  const pts = pts0.map(([i, v]) => `${(i*step).toFixed(1)},${(34 - 30*(Math.min(Math.max(v, mn), mx) - mn)/(mx-mn)).toFixed(1)}`);
  const last = pts[pts.length-1].split(',');
  return `<svg class="mini" viewBox="-3 0 106 38" width="100%" height="38" aria-hidden="true"><polyline points="${pts.join(' ')}" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${last[0]}" cy="${last[1]}" r="3.5" fill="var(--ink)"/></svg>`;
}
const stripDias = (fs, sel, attr) => `<div class="strip">${fs.map(f => `<button class="${f === sel ? 'on' : ''}" ${attr}="${esc(f)}" aria-label="${fecha(f)}" aria-pressed="${f === sel}"><span>${DS[dow(f)]}</span><b>${+f.slice(8)}</b></button>`).join('')}</div>`;

// --- Análisis en palabras (reglas fijas, datos reales) ---
function analisis(){
  const d7 = lastN(7), prev = dias(sumar(hoyISO(), -13), sumar(hoyISO(), -7)), s = stats(d7), p = stats(prev), out = [];
  if (!s.ayN && !s.deN) return { out:['Aún no hay mediciones de esta semana. Cuando te midas, aquí te contamos cómo vas.'], s, p, t:null };
  if (s.ayN) out.push(`Tus ayunas estuvieron en meta ${s.ayOk} de ${s.ayN} ${s.ayN === 1 ? 'día' : 'días'}.`);
  if (s.deN) out.push(`Después de comer, ${s.deOk} de ${s.deN} ${s.deN === 1 ? 'medición quedó' : 'mediciones quedaron'} en meta.`);
  const ms = ['desayuno','almuerzo','cena'].filter(m => s.por[m].n).sort((a, b) => s.por[b].avg - s.por[a].avg);
  if (ms.length > 1){
    const top = ms[0], dif = s.por[top].avg - s.por[ms[ms.length-1]].avg;
    if (dif >= 10) out.push(`En promedio, los valores más altos fueron ${NP[top]} (${s.por[top].avg} mg/dL).`);
    else {
      const fuera = s.all.filter(x => x.m !== 'ayunas' && !okV(x.m, x.v)), arroz = fuera.filter(x => /arroz/i.test(x.c)).length;
      if (arroz) out.push(`De las ${fuera.length} veces que pasaste la meta después de comer, ${arroz} fueron con arroz.`);
    }
  }
  return { out:out.slice(0, 3), s, p, t:(s.deN && p.deN) ? s.deP - p.deP : null };
}

// --- Vistas ---
let V = 'inicio';                 // inicio | historia | reporte | sync | manual
const TABS = ['inicio','historia','reporte'];
let nubeTxt = '', ayudaH = false, prevV = '';
let HD = hoyISO();                // día abierto en Historia
let SY = { st:'lista', txt:'', items:[], open:{}, err:{}, tok:0 };
let BS = null;                    // formulario de anotar / editar

function inicio(){
  const hoy = hoyISO(), d7 = lastN(7), s = stats(d7), u = regs[0], hr = dia(hoy), nh = K.filter(m => hr.r[m].length).length;
  const frase = FRASES[Math.floor(Date.parse(hoy + 'T12:00:00Z') / 864e5) % FRASES.length];
  const { out, p, t } = analisis(), tot = s.ayN + s.deN, okn = s.ayOk + s.deOk, pc = tot ? Math.round(okn / tot * 100) : 0;
  const mc = (go, ico, lab, num, sub, mini, t) => `<button class="card mc" data-go="${go}"><span class="mh">${icc(ico, t)}${lab}</span><span class="num2">${num}</span><span class="sub" style="display:block">${sub}</span><span class="mw">${mini}</span></button>`;
  const tr = t == null ? null : t > 5 ? ['check','Más mediciones en meta después de comer'] : t < -5 ? ['chart','Menos mediciones en meta después de comer'] : ['chart','Parecido a la semana anterior después de comer'];
  const ang = Math.PI * pc / 100, mx = 120 - 100 * Math.cos(ang), my = 120 - 100 * Math.sin(ang);
  const est = u ? estado(u) : 'neutro';
  return `<header class="cab"><div><p class="hola">Hola${cfg.nombre ? ', ' + esc(cfg.nombre) : ''}<span id="spillw">${spillHTML()}</span></p><h1 class="frase">${frase}</h1></div>
      <button class="icbtn" data-ajustes="1" aria-label="Ajustes">${ic('gear', 22)}</button></header>
  ${stripDias(d7.map(d => d.d), hoy, 'data-cday')}
  ${(() => { const sc = regs.filter(r => estado(r) === 'alto' && !r.comida); return sc.length ? `<button class="aviso" data-edit="${esc(sc[0].id)}"><span>${sc.length === 1 ? 'Tienes 1 pico' : `Tienes ${sc.length} picos`} sin anotar qué comiste</span><span aria-hidden="true" style="flex:none">›</span></button>` : ''; })()}
  ${u ? `<button class="card dk ${est === 'alto' ? 'hi' : est === 'ok' ? '' : 'neu'}" data-cday="${esc(u.fecha)}" style="margin-top:14px">
    <span class="lbl">Última medición</span><span class="sub">${NOM[u.momento] || 'Otro momento'}, ${cuando(u.fecha)} ${h12(u.hora)}</span>
    <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;margin-top:10px">
      <div><span class="num">${esc(u.valor)}</span><span class="unit">mg/dL</span><br>${pill(u, '', true)}</div>
      <div style="width:104px">${rangeBars(d7, 56)}</div></div></button>`
  : `<div class="card dk neu cen" style="margin-top:14px"><span class="lbl">Última medición</span><p style="font-size:20px;font-weight:600;margin:10px 0 4px">Aún no hay mediciones</p><p class="sub">Toca el + para traer las de tu glucómetro.</p></div>`}
  <h2 class="sec">Tu semana</h2>
  <div class="grid2">
    ${mc('reporte','drop','Ayunas', s.ayN ? `${s.ayOk} de ${s.ayN}` : '—', 'días en meta', barsAy(d7, 40), 't1')}
    ${mc('reporte','fork','Comidas', s.deN ? `${s.deOk} de ${s.deN}` : '—', 'en meta después de comer', dotMatrix(d7), 't2')}
    ${mc('reporte','chart','Promedio', s.ayN ? `${s.por.ayunas.avg}<span class="unit">mg/dL</span>` : '—', 'ayunas, 7 días', spark(d7), 't3')}
    ${mc('historia','hist','Hoy', `${nh} de 4`, 'mediciones', `<svg class="mini" viewBox="0 0 100 20" width="100%" height="20" aria-hidden="true">${K.map((m, i) => { const x = mejor(hr.r[m]); return x ? `<circle cx="${12+i*25}" cy="10" r="7" fill="${okV(m, x.valor) ? 'var(--card)' : 'var(--alto)'}" stroke="${okV(m, x.valor) ? 'var(--ink)' : 'var(--alto)'}" stroke-width="2"/>` : `<circle cx="${12+i*25}" cy="10" r="6" fill="none" stroke="var(--soft2)" stroke-dasharray="3 2"/>`; }).join('')}</svg>`, 't4')}
  </div>
  <h2 class="sec">Resumen de la semana</h2>
  <div class="card" style="text-align:center"><span class="lbl">Mediciones en meta, últimos 7 días</span>
    ${tot ? `<svg viewBox="0 0 240 140" width="100%" role="img" aria-label="${pc} % de las mediciones en meta" style="display:block;max-width:300px;margin:6px auto 0">
      <path d="M20 120 A100 100 0 0 1 220 120" pathLength="100" fill="none" style="stroke:var(--tile)" stroke-width="20" stroke-linecap="round"/>
      ${pc ? `<path d="M20 120 A100 100 0 0 1 220 120" pathLength="100" fill="none" style="stroke:var(--ok)" stroke-width="20" stroke-linecap="round" stroke-dasharray="${pc} 100"/>` : ''}
      <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="9" style="fill:var(--card);stroke:var(--ink)" stroke-width="3"/>
      <text x="120" y="102" font-size="40" font-weight="700" text-anchor="middle" style="fill:var(--ink)">${pc} %</text><text x="120" y="126" font-size="15" text-anchor="middle">${okn} de ${tot}</text></svg>
    <div class="leg" style="justify-content:center;margin-top:8px"><span>En meta ${pc} %</span><span>Por encima ${100 - pc} %</span></div>
    <div class="stats3"><div><b>${tot}</b><span>mediciones</span></div><div><b>${pc} %</b><span>en meta</span></div><div><b style="color:${tot - okn ? 'var(--alto-ink)' : 'inherit'}">${tot - okn}</b><span>picos</span></div></div>` : `<p class="sub" style="margin:14px 0 6px">Aún no hay mediciones esta semana.</p>`}</div>
  ${tr ? `<h2 class="sec">Esta semana frente a la anterior</h2>
  <div class="card" style="display:flex;gap:12px;align-items:center"><span class="icc" style="width:44px;height:44px">${ic(tr[0], 22)}</span><div><b>${tr[1]}</b><br><span class="sub">${p.deP} % → ${s.deP} % frente a la semana anterior</span></div></div>` : ''}
  <div class="card ana" style="margin-top:12px">${out.map(x => `<p>${x}</p>`).join('')}<p class="sub">Esto no reemplaza a tu médico.</p></div>
  <p class="pie"><span style="opacity:.7">· ${VERSION}</span><br><a id="lnkHoja" href="${esc(hojaUrl)}" target="_blank" rel="noopener" ${hojaUrl ? '' : 'hidden'}>Abrir mi hoja de Google</a></p>`;
}

function spillHTML(){
  const n = regs.filter(r => r.pend).length;
  if (!cfg.url) return '<span class="spill">Sin conectar</span>';
  if (/^La clave/.test(nubeTxt)) return '<span class="spill">Revisa la clave</span>';
  if (/^Sin conexi/.test(nubeTxt)) return `<span class="spill">Sin conexión${n ? ` · ${n} por guardar` : ''}</span>`;
  return '';
}
// ---- Sincronización (hoja inferior) ----
const AYUDA = 'Cuando termines de medirte, toca Sincronizar; tienes unos 2 minutos.';
const AYUDA2 = AYUDA;
function sincro(){
  const st = SY.st; let body = '', foot = '';
  if (st === 'lista') body = `<div class="cen" style="padding:8px 4px 16px">
    <div class="circ">${ic('bt', 44)}</div>
    <h2 style="font-size:22px">Trae tus mediciones del glucómetro</h2>
    <p class="sub" style="margin:8px 0 20px">Es la forma más fácil: no tienes que escribir nada.</p>
    <button class="btn p big" data-sync="1">Sincronizar glucómetro</button>
    <p class="ayuda">${navigator.bluetooth ? AYUDA : 'Para sincronizar abre esta página en la app Bluefy. Aquí puedes ver tus datos y anotar a mano.'}</p>
    <button class="btn t" data-manual="1">Anotar a mano</button></div>`;
  else if (st === 'buscando') body = `<div class="cen" style="padding:8px 4px 16px" role="status" aria-live="polite">
    <div class="circ pulse">${ic('bt', 44)}</div>
    <h2 style="font-size:22px">Buscando tu glucómetro...</h2>
    <p class="sub" style="margin:8px 0 20px" id="syTxt">${esc(SY.txt)}</p>
    <button class="btn t" data-cancelsync="1">Cancelar</button></div>`;
  else if (st === 'alDia') body = `<div class="cen" style="padding:8px 4px 16px"><div class="circ">${ic('check', 40)}</div>
    <h2 style="font-size:22px">${esc(SY.err.titulo)}</h2><p class="sub" style="margin:8px 0 20px">${esc(SY.err.sub)}</p>
    <button class="btn p big" data-closesheet="1">Listo</button></div>`;
  else if (st === 'error') body = `<div class="cen" style="padding:8px 4px 16px" role="alert">
    <div class="circ">${ic('warn', 40)}</div>
    <h2 style="font-size:22px">${esc(SY.err.titulo)}</h2>
    <p class="sub" style="margin:8px 0 20px;font-size:15px">${esc(SY.err.sub)}</p>
    ${SY.err.sinBT ? '' : `<button class="btn p big" data-sync="1">Intentar de nuevo</button>`}
    <button class="btn ${SY.err.sinBT ? 'p big' : 't'}" style="margin-top:8px" data-manual="1">Anotar a mano</button>
    ${SY.err.det ? `<details class="det"><summary>Ver detalle</summary>${esc(SY.err.det)}</details>` : ''}</div>`;
  else {
    const mom = [...K, 'otro'], its = SY.items;
    body = `<div class="cen" style="margin:0 0 14px"><span class="icc" style="width:40px;height:40px">${ic('check', 22)}</span>
    <h2 style="font-size:22px;margin-top:6px">${its.length} ${its.length === 1 ? 'medición nueva' : 'mediciones nuevas'}</h2>
    <p class="sub">Cuéntanos un poquito de cada una.</p>${SY.unidas ? `<p class="sub" style="margin-top:4px">${SY.unidas} ${SY.unidas === 1 ? 'unida' : 'unidas'} con lo que anotaste a mano.</p>` : ''}</div>
  <div class="stack f">${its.map((x, i) => { const r = { valor:x.v, momento:x.m }; return `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:8px"><div><span class="num" style="font-size:56px">${x.v}</span><span class="unit">mg/dL</span></div><div style="text-align:right"><span class="sub">${cuando(x.f)}, ${h12(x.h)}</span><br>${pill(r)}</div></div>
    <span class="fl">¿En qué momento fue?</span>
    <div class="chips">${mom.map(m => `<button class="chip ${x.m === m ? 'on' : ''}" data-sm="${i}|${m}" aria-pressed="${x.m === m}">${NC[m]}</button>`).join('')}</div>
    <button class="btn t" style="margin-top:6px;text-decoration:none;justify-content:flex-start;display:flex;align-items:center;gap:6px" data-sd="${i}" aria-expanded="${!!SY.open[i]}">${ic(SY.open[i] ? 'minus' : 'plus', 16)}${SY.open[i] ? 'Ocultar detalles' : 'Agregar detalles (si quieres)'}</button>
    ${SY.open[i] ? `<label for="sc${i}">¿Qué comiste?</label><input id="sc${i}" type="text" value="${esc(x.c)}" placeholder="Ej. arroz con pollo">
    <span class="fl">¿Cómo te sentiste?</span>
    <div class="chips">${listaSint(x.s).map((t, j) => `<button class="chip soft ${x.s.includes(t) ? 'on' : ''}" data-ss="${i}|${j}" aria-pressed="${x.s.includes(t)}">${esc(t)}</button>`).join('')}</div>
    <label for="sn${i}">¿Algo más que quieras contar? (opcional)</label><textarea id="sn${i}">${esc(x.n)}</textarea>` : ''}</div>`; }).join('')}</div>
  ${SY.resto ? `<p class="sub cen" style="margin-top:12px">Otras ${SY.resto} mediciones más antiguas también quedaron guardadas.</p>` : ''}`;
    foot = `<button class="btn p" data-savesync="1">Guardar ${its.length === 1 ? 'medición' : its.length + ' mediciones'}</button>`;
  }
  return `<div class="sheet-bg" data-closesheet="1"></div><div class="sheet ${SY.anim ? 'in' : ''}" role="dialog" aria-modal="true" aria-label="Agregar medición">
  <div class="grab" aria-hidden="true"><i></i></div>
  <div class="sh-top"><b>Agregar medición</b><button class="icbtn" data-closesheet="1" aria-label="Cerrar">${ic('close', 22)}</button></div>
  <div class="sheet-body f">${body}</div>${foot ? `<div class="sheet-foot">${foot}</div>` : ''}</div>`;
}
const listaSint = sel => [...SINT, ...sel.filter(s => !SINT.includes(s))];

// ---- Anotar a mano / editar ----
function bsNuevo(f, m){ const t = new Date(), h = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  BS = { id:null, g:false, f:f || hoyISO(), v:'', h, m: m || momentoSugerido(h, 0, previoDe(f || hoyISO(), h)), tocoM: !!m, c:'', s:[], n:'', err:'' }; }
function bsEditar(r){ const n = separarNota(r.notas);
  BS = { id:r.id, g:esGluc(r), f:r.fecha, v:r.valor, h:r.hora, m:r.momento || 'otro', tocoM:true, c:r.comida || '', s:n.sint, n:n.texto, err:'' }; }
function manual(){
  const ops = [...K, 'otro'], ed = !!BS.id;
  const mt = BS.m === 'otro' ? 'Para este momento no hay meta.' : `Tu meta para este momento: menos de ${metaDe(BS.m)} mg/dL.`;
  return `<div class="top"><button class="icbtn" data-go="${ed ? 'historia' : 'inicio'}" aria-label="Cerrar">${ic('close', 22)}</button><b>${ed ? 'Editar medición' : 'Anotar a mano'}</b></div>
  ${BS.g ? `<div class="card" style="text-align:center;padding:20px 16px"><span class="tag">${ic('bt', 14)}del glucómetro</span>
    <div style="margin-top:10px"><span class="num">${BS.v}</span><span class="unit">mg/dL</span></div>
    <p class="sub" style="margin-top:6px">${cuando(BS.f)}, ${h12(BS.h)} El valor y la hora vienen del glucómetro y no se cambian.</p>
    <p class="sub">${mt}</p></div>
  <div class="stack f" style="margin-top:12px;gap:8px">` : `<div class="card f" style="text-align:center;padding:20px 16px"><span class="lbl">¿Cuánto marcó?</span>
    <div class="stepper"><button class="rb" data-step="-1" aria-label="Restar 1">${ic('minus', 24)}</button>
      <input id="bv" class="bigin" type="number" inputmode="numeric" value="${BS.v}" placeholder="--" aria-label="Valor en mg/dL">
      <button class="rb" data-step="1" aria-label="Sumar 1">${ic('plus', 24)}</button></div>
    <span class="unit" style="margin:0">mg/dL</span>
    <p class="aux" id="auxV" ${BS.v === '' ? '' : 'hidden'}>Toca para escribir</p>
    <p class="${BS.err ? 'err' : 'sub'}" style="margin-top:10px" role="status">${BS.err || mt}</p></div>
  <div class="stack f" style="margin-top:12px;gap:8px">
    <div class="card row2"><b>¿Qué día fue?</b><input id="bf" type="date" value="${esc(BS.f)}" max="${hoyISO()}" aria-label="Día de la medición"></div>
    <div class="card row2"><b>¿A qué hora fue?</b><input id="bh" type="time" value="${esc(BS.h)}" aria-label="Hora de la medición"></div>`}
    <div class="card"><span class="fl" style="margin-top:0">¿En qué momento fue?</span>
      <div class="chips">${ops.map(m => `<button class="chip ${m === BS.m ? 'on' : ''}" data-mom="${m}" aria-pressed="${m === BS.m}">${NC[m]}</button>`).join('')}</div>
      <p class="sub" style="margin-top:8px">${BS.g || ed ? 'Si fue otro momento, puedes cambiarlo.' : 'Lo elegimos según la hora; si fue otro momento, puedes cambiarlo.'}</p>
      <label for="bc">¿Qué comiste?</label><input id="bc" type="text" value="${esc(BS.c)}" placeholder="Ej. arepa con queso">
      <span class="fl">¿Cómo te sentiste?</span>
      <div class="chips">${listaSint(BS.s).map((t, j) => `<button class="chip soft ${BS.s.includes(t) ? 'on' : ''}" data-bs="${j}" aria-pressed="${BS.s.includes(t)}">${esc(t)}</button>`).join('')}</div>
      <label for="bn">¿Algo más que quieras contar? (opcional)</label><textarea id="bn" placeholder="Lo que quieras recordar o decirle a tu médico">${esc(BS.n)}</textarea></div>
  </div>
  <button class="btn p" style="margin-top:16px" data-save="1">Guardar medición</button>
  ${ed ? '<button class="btn t" style="margin-top:4px;color:var(--alto-ink)" data-borrar="1">Borrar medición</button>' : '<button class="btn t" style="margin-top:4px" data-save="otra">Guardar y anotar otra</button>'}`;
}
const BIDS = { bv:'v', bh:'h', bc:'c', bn:'n', bf:'f' };

// ---- Historia ----
const minF = () => { const p = primera(), l = sumar(hoyISO(), -6); return p < l ? p : l; };
function historia(){
  const hoy = hoyISO(), mn = minF(), d = dia(HD), n = K.filter(m => d.r[m].length), o = K.reduce((s, m) => s + d.r[m].filter(x => okV(m, x.valor)).length, 0), tt = K.reduce((s, m) => s + d.r[m].length, 0);
  let ws = sumar(HD, -3); if (ws > sumar(hoy, -6)) ws = sumar(hoy, -6); if (ws < mn) ws = mn;
  const fs = Array.from({ length:7 }, (_, i) => sumar(ws, i));
  const card = (x, m) => { const n2 = separarNota(x.notas);
    return `<button class="card" data-edit="${esc(x.id)}" style="padding:14px"><span class="mh" style="margin-bottom:4px">${NC[m]}, ${h12(x.hora)} · ${esGluc(x) ? 'del glucómetro' : 'a mano'}</span>
      <span style="display:flex;justify-content:space-between;align-items:center"><span><span class="num2">${x.valor}</span><span class="unit">mg/dL</span></span>${pill(x, 'margin:0')}</span>
      ${x.comida ? `<span class="sub" style="display:block;margin-top:8px"><b>¿Qué comiste?</b> ${esc(x.comida)}</span>` : ''}
      ${n2.sint.length ? `<span class="sub" style="display:block;margin-top:4px"><b>¿Cómo te sentiste?</b> ${esc(n2.sint.join(', '))}</span>` : ''}
      ${n2.texto ? `<span class="sub" style="display:block;margin-top:4px">${esc(n2.texto)}</span>` : ''}</button>`; };
  return `<h1 class="ttl" style="margin-bottom:12px">Historia</h1>
  ${stripDias(fs, HD, 'data-cd')}
  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin:12px 0 4px">
    <button class="icbtn" data-dd="-1" aria-label="Día anterior" ${HD <= mn ? 'disabled' : ''}>${ic('back', 20)}</button>
    <div style="text-align:center"><h2 style="font-size:18px">${flarga(HD)}</h2><p class="sub">${tt ? `${o} de ${tt} en meta` : 'Sin mediciones'}</p></div>
    <button class="icbtn" data-dd="1" aria-label="Día siguiente" ${HD >= hoy ? 'disabled' : ''}>${ic('right', 20)}</button></div>
  ${ayudaH ? '<p class="sub" style="text-align:center;margin-bottom:8px">Desliza para cambiar de día</p>' : ''}
  <div id="swipe" class="stack" aria-label="Mediciones del día">${K.map(m => d.r[m].length ? d.r[m].map(x => card(x, m)).join('')
      : `<button class="card pend" data-add="${m}" style="padding:14px"><span class="mh" style="margin-bottom:2px">${NC[m]}</span><span class="sub">Sin medir. Toca si quieres anotarla.</span></button>`).join('')}
    ${d.otros.map(x => card(x, 'otro')).join('')}</div>`;
}

// ---- Reporte ----
let DR = { k:'2s', from:sumar(hoyISO(), -13), to:hoyISO() }, DM = 'todas', DV = 'dia';
function diasD(){
  const hoy = hoyISO();
  if (DR.k === 'c') return DR.from <= DR.to ? dias(DR.from, DR.to) : [];
  if (DR.k === '2s') return lastN(14);
  if (DR.k === '1m') return lastN(30);
  return regs.length ? dias(primera(), hoy) : [];
}
const sg = (opts, cur, attr, lab, cls='') => `<div class="sg ${cls}" role="group" aria-label="${lab}">${opts.map(([v, t]) => `<button class="sgb ${cur === v ? 'on' : ''}" ${attr}="${v}" aria-pressed="${cur === v}"><span class="v">${t}</span></button>`).join('')}</div>`;
function grafica(ds, fl, H, modo){
  const W = 320, L = 36, R = 6, T = 12, Bt = 26, n = ds.length;
  const sel = flat(ds).filter(x => fl === 'todas' || x.m === fl), vs = sel.map(x => x.v);
  const lo = vs.length ? Math.min(60, Math.floor(Math.min(...vs) / 10) * 10) : 60, hi = vs.length ? Math.max(190, Math.ceil(Math.max(...vs) / 10) * 10) : 190;
  const y = v => T + (H - T - Bt) * (1 - (Math.min(Math.max(v, lo), hi) - lo) / (hi - lo));
  const metas = fl === 'todas' ? [+cfg.ayunas, +cfg.despues] : [metaDe(fl)], g = metas.length === 1 ? metas[0] : null;
  if (!vs.length) return `<p class="sub" style="padding:24px 0;text-align:center">No hay mediciones de este momento en el período.</p>`;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Gráfica de mediciones" style="display:block">`;
  if (g) s += `<rect x="${L}" y="${y(g)}" width="${W-L-R}" height="${y(lo)-y(g)}" style="fill:var(--ok-soft)"/>`;
  [lo, hi].forEach(v => { s += `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--line)"/><text x="${L-6}" y="${y(v)+5}" font-size="15" text-anchor="end">${v}</text>`; });
  metas.forEach(v => { s += `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" style="stroke:var(--muted)" stroke-dasharray="4 3"/><text x="${L-6}" y="${y(v)+5}" font-size="15" font-weight="700" text-anchor="end" style="fill:var(--ink)">${v}</text>`; });
  const r = modo === 'tipico' ? (n > 31 ? 3 : 4.2) : (n > 31 ? 3 : n > 7 ? 4.6 : 5.6);
  const pt = (cx, py, m, v) => { const c = `gp ${okV(m, v) ? '' : 'hi'}`;
    return m === 'ayunas' ? `<circle class="${c}" cx="${cx}" cy="${py}" r="${r}"/>` : `<rect class="${c}" x="${cx-r}" y="${py-r}" width="${2*r}" height="${2*r}"/>`; };
  if (modo === 'tipico'){
    const xh = h => L + 12 + (W - L - R - 24) * (h - 5) / 17;
    [[5,'5 a. m.'],[9,'9 a. m.'],[13,'1 p. m.'],[17,'5 p. m.'],[21,'9 p. m.']].forEach(([h, t]) => { s += `<line x1="${xh(h)}" x2="${xh(h)}" y1="${T}" y2="${H-Bt}" style="stroke:var(--line)"/><text x="${xh(h)}" y="${H-6}" font-size="15" text-anchor="middle">${t}</text>`; });
    sel.forEach(x => { const hh = Math.min(22, Math.max(5, +x.h.slice(0, 2) + +x.h.slice(3) / 60)); s += pt(xh(hh), y(x.v), x.m, x.v); });
    return s + '</svg>';
  }
  const step = (W - L - R) / n, k = Math.ceil(58 / step);
  ds.forEach((d, i) => { const cx = L + step * (i + .5), a = sel.filter(x => x.d === d.d);
    if (i % k === 0 && cx < W - 30) s += `<text x="${cx}" y="${H-6}" font-size="15" text-anchor="middle">${fcorta(d.d)}</text>`;
    if (a.length > 1){ const ys = a.map(x => y(x.v)); s += `<line x1="${cx}" x2="${cx}" y1="${Math.min(...ys)}" y2="${Math.max(...ys)}" style="stroke:var(--soft2)" stroke-width="1.2"/>`; } });
  ds.forEach((d, i) => { const cx = L + step * (i + .5); sel.filter(x => x.d === d.d).forEach(x => { s += pt(cx, y(x.v), x.m, x.v); }); });
  return s + '</svg>';
}
const LEG = `<div class="leg uno"><span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle class="gp" cx="7" cy="7" r="5"/></svg>Ayunas</span><span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect class="gp" x="2" y="2" width="10" height="10"/></svg>Comidas</span><span><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle class="gp hi" cx="7" cy="7" r="5"/></svg>Por encima</span></div>`;
function tablaHTML(ds, limit, sticky){
  const st = stats(ds), rows = ds.slice().reverse().slice(0, limit);
  const cel = (m, a) => { const x = mejor(a); return !x ? `<td class="nd">sin dato</td>` : okV(m, x.valor) ? `<td>${x.valor}</td>` : `<td class="hi" aria-label="${x.valor}, por encima de tu meta">${x.valor}<s aria-hidden="true">▲</s></td>`; };
  return `<table class="tb ${sticky ? 'sticky' : ''}"><thead><tr><th scope="col">Día</th><th scope="col">Ayunas</th><th scope="col">Desayuno</th><th scope="col">Almuerzo</th><th scope="col">Cena</th></tr></thead><tbody>
  ${rows.map(d => `<tr><td class="f1"><b>${fcorta(d.d)}</b><br>${DS[dow(d.d)]}</td>${K.map(m => cel(m, d.r[m])).join('')}</tr>`).join('')}</tbody><tfoot><tr><td>En meta</td>${K.map(m => `<td>${st.por[m].ok} de ${st.por[m].n}</td>`).join('')}</tr><tr><td>Promedio</td>${K.map(m => `<td>${st.por[m].n ? st.por[m].avg : '—'}</td>`).join('')}</tr></tfoot></table>`;
}
const LEGT = () => `<p class="sub" style="margin-top:8px"><b>Negrita con ▲</b>: por encima de la meta (ayunas ${+cfg.ayunas}, después de comer ${+cfg.despues}). <b>sin dato</b>: ese día no se midió.</p>`;
const nSin = ds => ds.reduce((t, d) => t + d.otros.length, 0);
const sinTxt = ds => { const n = nSin(ds); return n ? `${n} ${n === 1 ? 'medición sin momento no incluida' : 'mediciones sin momento no incluidas'}` : ''; };
const notaSin = ds => sinTxt(ds) ? `<p class="sub" style="margin-top:6px">${sinTxt(ds)}.</p>` : '';
const rangoTxt = ds => `Del ${fecha(ds[0].d)} al ${fecha(ds[ds.length-1].d)}`;
function hoja(ds, limit){
  const s = stats(ds);
  return `<div class="hoja"><h3>Mi glucosa, reporte para el médico</h3>
    <p class="sub">${cfg.nombre ? 'Paciente: ' + esc(cfg.nombre) + '. ' : ''}${rangoTxt(ds)}.</p>
    <p class="sub">Metas: ayunas menos de ${+cfg.ayunas}, después de comer menos de ${+cfg.despues} mg/dL.</p>
    <div class="grid2"><div class="mn"><span class="lbl">Ayunas en meta</span><b>${s.ayOk} de ${s.ayN} (${s.ayP} %)</b></div>
    <div class="mn"><span class="lbl">Después de comer en meta</span><b>${s.deOk} de ${s.deN} (${s.deP} %)</b></div></div>
    ${grafica(ds, 'todas', 190, 'dia')}${LEG}
    <div style="margin-top:8px">${tablaHTML(ds, limit, false)}</div>${LEGT()}${notaSin(ds)}
    ${limit < ds.length ? `<p class="sub" style="margin-top:6px">Vista previa: en el PDF van los ${ds.length} días.</p>` : ''}
    <p class="pie">Esto no reemplaza a tu médico. Generado por Mi glucosa el ${fecha(hoyISO())}.</p></div>`;
}
function reporte(){
  const ds = diasD(), st = stats(ds), vacio = !ds.length || !st.all.length;
  const fl = [['todas','Todos'],['ayunas','Ayunas'],['desayuno','Desayuno'],['almuerzo','Almuerzo'],['cena','Cena']];
  const tot = (t, a, n, p) => `<div class="card" style="padding:10px 14px"><span class="lbl">${t}</span><b style="font-size:22px">${a} de ${n}</b><span class="sub" style="display:block">${p} % en meta</span></div>`;
  return `<h1 class="ttl">Reporte</h1>
  <p class="sub" style="margin:2px 0 4px">Para llevar a tu cita.${ds.length ? ' ' + rangoTxt(ds) + '.' : ''}</p>
  ${sg([['2s','2 semanas'],['1m','1 mes'],['dx','Todo'],['c','Otro rango']], DR.k, 'data-per', 'Período', 'one')}
  ${DR.k === 'c' ? `<div class="two f" style="margin-bottom:8px"><div><label for="dfrom" style="margin-top:0">Desde</label><input type="date" id="dfrom" value="${esc(DR.from)}" max="${hoyISO()}"></div><div><label for="dto" style="margin-top:0">Hasta</label><input type="date" id="dto" value="${esc(DR.to)}" max="${hoyISO()}"></div></div>` : ''}
  ${vacio ? '<div class="card" style="margin-top:12px"><p class="sub">No hay mediciones en esas fechas.</p></div>' : `
  <div class="grid2" style="gap:8px;margin:4px 0 12px">${tot('Ayunas', st.ayOk, st.ayN, st.ayP)}${tot('Después de comer', st.deOk, st.deN, st.deP)}</div>
  <div class="card" style="padding:12px">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><span class="lbl">Vista</span>${sg([['dia','Por día'],['tipico','Día típico']], DV, 'data-vista', 'Vista de la gráfica', 'one')}</div>
    <span class="lbl">Mostrar en la gráfica</span>${sg(fl, DM, 'data-fl', 'Mostrar en la gráfica', 'scroll')}
    <p class="sub" style="margin:0 0 4px">${DV === 'tipico' ? 'Todas las mediciones del período, según la hora del día.' : 'Cada punto se compara con su meta.'}</p>
    ${grafica(ds, DM, 200, DV)}${LEG}</div>
  <h2 class="sec">Registro por día</h2>
  <div class="card" style="padding:8px 2px 12px">${tablaHTML(ds, ds.length, true)}<div style="padding:0 10px">${LEGT()}${notaSin(ds)}</div></div>
  <h2 class="sec">Para compartir con tu médico</h2>
  <div class="stack" style="gap:8px"><button class="btn p" data-act="pdf">Descargar PDF</button><button class="btn" data-act="wa">Enviar por WhatsApp</button><button class="btn" data-act="mail">Enviar por correo</button></div>
  <h2 class="sec">Así se vería impreso</h2>${hoja(ds, 6)}`}`;
}
function resumenTexto(){
  const ds = diasD(), s = stats(ds), L = [];
  L.push('Mi glucosa, reporte para el médico', ...(cfg.nombre ? ['Paciente: ' + cfg.nombre] : []), `${rangoTxt(ds)}`,
    `Metas: ayunas menos de ${+cfg.ayunas}, después de comer menos de ${+cfg.despues} mg/dL`, '',
    `Ayunas en meta: ${s.ayOk} de ${s.ayN} (${s.ayP} %)`, `Después de comer en meta: ${s.deOk} de ${s.deN} (${s.deP} %)`,
    'Promedios: ' + K.map(m => `${NC[m]} ${s.por[m].n ? s.por[m].avg : '-'}`).join(', '), '', 'Por día (* = por encima de la meta):');
  ds.filter(d => K.some(m => d.r[m].length)).slice(-14).forEach(d => L.push(`${fecha(d.d)}: ` + K.map(m => { const x = mejor(d.r[m]); return `${NC[m].toLowerCase()} ${x ? x.valor + (okV(m, x.valor) ? '' : '*') : '-'}`; }).join(', ')));
  if (sinTxt(ds)) L.push('', sinTxt(ds) + '.');
  L.push('', 'Esto no reemplaza a tu médico.');
  return L.join('\n');
}
function compartir(a){
  if (a === 'pdf'){ $('#hojaImp').innerHTML = hoja(diasD(), 9999); toast('Elige Guardar como PDF en la ventana de impresión'); setTimeout(() => window.print(), 250); return; }
  const txt = resumenTexto();
  if (a === 'mail') { location.href = 'mailto:?subject=' + encodeURIComponent('Mi glucosa: reporte para el médico') + '&body=' + encodeURIComponent(txt); return; }
  const wa = () => { window.open('https://wa.me/?text=' + encodeURIComponent(txt), '_blank'); };
  if (navigator.share) navigator.share({ text:txt }).catch(e => { if (!e || e.name !== 'AbortError') wa(); }); else wa();
}

// --- Render y navegación ---
function barra(){
  const it = [['inicio','Inicio','home'],['historia','Historia','hist'],['reporte','Reporte','chart']];
  return `<div class="nav"><div class="navin"><div class="navbar" role="navigation" aria-label="Secciones">${it.map(([g, t, i]) => `<button class="${V === g ? 'on' : ''}" data-go="${g}" ${V === g ? 'aria-current="page"' : ''}>${ic(i, 20)}<span>${t}</span></button>`).join('')}</div>
    <button class="fab" data-go="sync" aria-label="Agregar medición">${ic('plus', 28)}</button></div></div>`;
}
const VISTAS = { inicio, historia, reporte, manual };
function render(){
  regs.sort(orden);
  if (V === 'historia' && prevV !== 'historia'){ const n = LS.get('mg_ayuda', 0); ayudaH = n < 3; LS.set('mg_ayuda', n + 1); }
  prevV = V;
  const sb = $('.sheet-body'), st0 = sb ? sb.scrollTop : 0;
  $('#app').innerHTML = VISTAS[V]();
  $('#nav').innerHTML = TABS.includes(V) ? barra() : '';
  $('#sheetHost').innerHTML = SY.on ? sincro() : '';
  SY.anim = false;
  document.body.style.overflow = SY.on ? 'hidden' : '';
  if (SY.on && st0){ const nb = $('.sheet-body'); if (nb) nb.scrollTop = st0; }
}
const keepScroll = () => { const y = scrollY; render(); scrollTo(0, y); };
const refrescar = () => { if (TABS.includes(V)) keepScroll(); };
function ir(v){
  if (v === 'sync'){ SY = { on:true, anim:true, st:'lista', txt:'', items:[], open:{}, err:{}, tok:SY.tok }; if (!TABS.includes(V)) V = 'inicio'; render(); return; }
  SY.on = false; V = v; render(); scrollTo(0, 0);
}
function cerrarHoja(){ if (SY.st === 'buscando') SY.tok++; SY.on = false; render(); }
function toast(t){ const e = document.createElement('div'); e.className = 'toast'; e.setAttribute('role', 'status'); e.textContent = t; document.body.appendChild(e); setTimeout(() => e.remove(), 2600); }
function nube(txt){ nubeTxt = txt; const e = $('#spillw'); if (e) e.innerHTML = spillHTML(); }
function agregar(r){ borrados = borrados.filter(i => i !== r.id); regs = regs.filter(x => x.id !== r.id).concat(r); }

// --- Guardar medición (a mano / edición) ---
function guardarManual(otra){
  const valor = Math.round(+BS.v), notas = (BS.s.length ? `[${BS.s.join(', ')}] ` : '') + BS.n.trim(), ahora = new Date().toISOString();
  if (!BS.id || !BS.g){
    if (!(valor >= 20 && valor <= 600)){ BS.err = 'Parece que ese número no es posible, ¿lo revisamos?'; return keepScroll(); }
    if (!BS.f || !BS.h){ BS.err = 'Falta el día o la hora.'; return keepScroll(); }
  }
  const dup = id0 => regs.some(x => x.id === id0);
  if (!BS.id && dup(idDe(BS.f, BS.h, valor))){ BS.err = 'Ya tienes una medición con ese día, hora y valor.'; return keepScroll(); }
  if (BS.id && !BS.g){ const o = regs.find(x => x.id === BS.id), nid0 = idDe(BS.f, BS.h, valor); if (o && nid0 !== o.id && dup(nid0)){ BS.err = 'Ya tienes una medición con ese día, hora y valor.'; return keepScroll(); } }
  if (!BS.id){
    agregar({ id: idDe(BS.f, BS.h, valor), fecha:BS.f, hora:BS.h, valor, momento:BS.m || 'otro', auto:false, comida:BS.c.trim(), notas, origen:'manual', actualizado:ahora, pend:true });
  } else {
    const r = regs.find(x => x.id === BS.id); if (!r){ return ir('historia'); }
    if (BS.g) Object.assign(r, { momento:BS.m, auto:false, comida:BS.c.trim(), notas, actualizado:ahora, pend:true });   // del glucómetro: hora y valor no cambian
    else {
      const nid = idDe(BS.f, BS.h, valor);
      if (nid !== r.id){ borrados.push(r.id); regs = regs.filter(x => x !== r); agregar(Object.assign({}, r, { id:nid, fecha:BS.f, hora:BS.h, valor })); }
      Object.assign(regs.find(x => x.id === nid), { momento:BS.m, auto:false, comida:BS.c.trim(), notas, actualizado:ahora, pend:true });
    }
  }
  guardarLocal(); toast('Listo, quedó guardada'); subir();
  if (otra){ bsNuevo(BS.f); V = 'manual'; render(); scrollTo(0, 0); } else { HD = BS.f <= hoyISO() ? BS.f : hoyISO(); ir(BS.id ? 'historia' : 'inicio'); }
}

// --- Eventos ---
let SW = null, SUP = false;
function cambiarDia(delta, dx){
  const j = sumar(HD, delta); if (j < minF() || j > hoyISO()) return false;
  const el = $('#swipe');
  const entrar = () => { HD = j; keepScroll(); const n = $('#swipe'); if (dx === undefined) return;
    n.style.transition = 'none'; n.style.opacity = '0'; n.style.transform = `translateX(${dx < 0 ? 40 : -40}%)`; n.getBoundingClientRect();
    n.style.transition = 'transform .18s ease-out, opacity .18s'; n.style.transform = ''; n.style.opacity = ''; };
  if (dx === undefined){ entrar(); return true; }
  el.style.transition = 'transform .16s ease-in, opacity .16s'; el.style.transform = `translateX(${dx < 0 ? -110 : 110}%)`; el.style.opacity = '0';
  setTimeout(entrar, 160); return true;
}
document.addEventListener('pointerdown', e => { const c = e.target.closest('#swipe'); if (!c || (e.pointerType === 'mouse' && e.button !== 0)) return; SW = { x:e.clientX, dx:0, el:c, moved:false }; });
document.addEventListener('pointermove', e => { if (!SW) return; const dx = e.clientX - SW.x; if (Math.abs(dx) > 6) SW.moved = true; if (!SW.moved) return;
  SW.dx = dx; SW.el.style.transition = 'none'; SW.el.style.transform = `translateX(${dx}px) rotate(${dx/40}deg)`; });
const soltar = e => { if (!SW) return; const { dx, el, moved } = SW; SW = null; if (moved){ SUP = true; setTimeout(() => SUP = false, 60); }
  if (e.type === 'pointerup' && Math.abs(dx) > 70 && cambiarDia(dx < 0 ? 1 : -1, dx)) return;
  el.style.transition = 'transform .15s ease-out'; el.style.transform = ''; };
document.addEventListener('pointerup', soltar); document.addEventListener('pointercancel', soltar);
let SD = null;
document.addEventListener('pointerdown', e => { const g = e.target.closest('.grab,.sh-top'); if (!g || e.target.closest('button')) return; SD = { y:e.clientY, dy:0, el:g.closest('.sheet') }; });
document.addEventListener('pointermove', e => { if (!SD) return; SD.dy = Math.max(0, e.clientY - SD.y); SD.el.style.transition = 'none'; SD.el.style.transform = `translate(-50%,${SD.dy}px)`; });
const soltarH = () => { if (!SD) return; const { dy, el } = SD; SD = null; if (dy > 90){ cerrarHoja(); return; } el.style.transition = 'transform .15s ease-out'; el.style.transform = ''; };
document.addEventListener('pointerup', soltarH); document.addEventListener('pointercancel', soltarH);
document.addEventListener('click', e => { if (SUP){ e.stopPropagation(); e.preventDefault(); } }, true);

document.addEventListener('click', e => {
  const t = e.target.closest('[data-go],[data-add],[data-cday],[data-mom],[data-edit],[data-save],[data-step],[data-cd],[data-dd],[data-fl],[data-per],[data-sync],[data-sm],[data-ss],[data-bs],[data-savesync],[data-act],[data-vista],[data-sd],[data-ajustes],[data-manual],[data-cancelsync],[data-borrar],[data-closesheet]');
  if (!t || t.disabled) return;
  const ds = t.dataset;
  if (ds.closesheet) return cerrarHoja();
  if (ds.sync){ return sincronizar(); }
  if (ds.cancelsync){ SY.tok++; SY.st = 'lista'; return render(); }
  if (ds.manual){ bsNuevo(); SY.on = false; V = 'manual'; render(); return scrollTo(0, 0); }
  if (ds.go) return ir(ds.go);
  if (ds.ajustes) return abrirAjustes(false);
  if (ds.add !== undefined){ bsNuevo(HD, ds.add); V = 'manual'; render(); return scrollTo(0, 0); }
  if (ds.cday){ HD = ds.cday; V = 'historia'; render(); return scrollTo(0, 0); }
  if (ds.cd){ HD = ds.cd; return keepScroll(); }
  if (ds.dd) return cambiarDia(+ds.dd);
  if (ds.fl){ DM = ds.fl; return keepScroll(); }
  if (ds.vista){ DV = ds.vista; return keepScroll(); }
  if (ds.per){ DR.k = ds.per; if (ds.per === 'c'){ DR.to = hoyISO(); } return keepScroll(); }
  if (ds.act) return compartir(ds.act);
  if (ds.sd){ SY.open[+ds.sd] = !SY.open[+ds.sd]; return keepScroll(); }
  if (ds.sm){ const [i, m] = ds.sm.split('|'); SY.items[+i].m = m; return keepScroll(); }
  if (ds.ss){ const [i, j] = ds.ss.split('|'), it = SY.items[+i], k = listaSint(it.s)[+j], p = it.s.indexOf(k); p < 0 ? it.s.push(k) : it.s.splice(p, 1); return keepScroll(); }
  if (ds.savesync) return guardarSync();
  if (ds.bs){ const k = listaSint(BS.s)[+ds.bs], p = BS.s.indexOf(k); p < 0 ? BS.s.push(k) : BS.s.splice(p, 1); return keepScroll(); }
  if (ds.mom){ BS.m = ds.mom; BS.tocoM = true; return keepScroll(); }
  if (ds.step){ BS.v = Math.min(600, Math.max(20, (+BS.v || 100) + +ds.step)); BS.err = ''; return keepScroll(); }
  if (ds.save) return guardarManual(ds.save === 'otra');
  if (ds.borrar){
    const r = regs.find(x => x.id === BS.id); if (!r || !confirm('¿Borrar esta medición?')) return;
    borrados.push(r.id); regs = regs.filter(x => x !== r); guardarLocal(); ir('historia'); subir();
    return;
  }
  if (ds.edit){ const r = regs.find(x => x.id === ds.edit); if (!r) return; bsEditar(r); V = 'manual'; render(); return scrollTo(0, 0); }
});
document.addEventListener('input', e => { const id = e.target.id;
  if (BIDS[id] && BS) BS[BIDS[id]] = e.target.value;
  if (id === 'bv'){ const a = $('#auxV'); if (a) a.hidden = e.target.value !== ''; }
  if (/^sc\d+$/.test(id)) SY.items[+id.slice(2)].c = e.target.value;
  if (/^sn\d+$/.test(id)) SY.items[+id.slice(2)].n = e.target.value; });
document.addEventListener('change', e => {
  const id = e.target.id;
  if (id === 'bh' && BS && !BS.tocoM && !BS.id && e.target.value){ BS.m = momentoSugerido(e.target.value, 0, previoDe(BS.f, e.target.value)); keepScroll(); }
  if (id === 'dfrom' || id === 'dto'){
    let f = $('#dfrom').value, t = $('#dto').value; if (!f || !t) return;
    if (f > t){ if (id === 'dfrom') t = f; else f = t; }
    DR.from = f; DR.to = t; keepScroll();
  }
});

// --- Ajustes ---
function abrirAjustes(primera){
  $('#ajIntro').hidden = !primera;
  $('#aNombre').value = cfg.nombre || ''; $('#aUrl').value = cfg.url; $('#aClave').value = cfg.clave;
  $('#aAyunas').value = cfg.ayunas; $('#aDespues').value = cfg.despues;
  $('#ajEstado').textContent = '';
  $('#verApp').textContent = VERSION; pintarBitacora();
  $('#dlgAjustes').showModal();
}
$('#frmAjustes').addEventListener('submit', e => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  cfg = { nombre: $('#aNombre').value.trim(), url: $('#aUrl').value.trim(), clave: $('#aClave').value.trim(), ayunas: +$('#aAyunas').value || 90, despues: +$('#aDespues').value || 140 };
  LS.set('mg_cfg', cfg); refrescar(); bajar();
});

// --- Google Sheet ---
async function api(body){
  const r = await fetch(cfg.url, { method:'POST', headers:{ 'Content-Type':'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ clave: cfg.clave, metas: { ayunas: +cfg.ayunas, despues: +cfg.despues } }, body)) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'error');
  return j;
}
const limpio = r => { const { pend, ...x } = r; return x; };
let subiendo = false, otraVez = false, ultimaSubida = 0;
async function subir(){
  if (!cfg.url) return;
  if (subiendo){ otraVez = true; return; }
  const pend = regs.filter(r => r.pend);
  if (!pend.length && !borrados.length) return;
  subiendo = true; otraVez = false; nube('Guardando en tu hoja…');
  let ok = false;
  try {
    // Primero se guarda y después se borra: si se corta a mitad, nada queda solo en el celular
    // Si se editó una medición mientras subía (ej. momento y comida tras sincronizar), sigue pendiente
    if (pend.length){ const env = pend.map(r => JSON.stringify(limpio(r))); await api({ accion:'guardar', registros: pend.map(limpio) }); pend.forEach((r, i) => { if (JSON.stringify(limpio(r)) === env[i]) delete r.pend; }); }
    if (borrados.length){ const ids = [...borrados]; await api({ accion:'borrar', ids }); borrados = borrados.filter(i => !ids.includes(i)); }
    ultimaSubida = Date.now(); ok = true;
    guardarLocal(); nube('Todo guardado en tu hoja ✓');
  } catch(e){
    nube(e.message === 'clave' ? 'La clave no coincide con la de tu hoja (revisa Ajustes)' : 'Sin conexión: se guardará cuando vuelva el internet');
  } finally {
    subiendo = false;
    // Lo que llegó mientras se subía (por ejemplo una sincronización) se sube ahora
    if (ok && (otraVez || regs.some(r => r.pend) || borrados.length)) subir();
  }
}
async function bajar(reintento){
  if (!cfg.url){ nube('Sin conectar a tu hoja (Ajustes)'); return; }
  try {
    const t = Date.now();
    const r = await fetch(cfg.url + '?clave=' + encodeURIComponent(cfg.clave));
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    // Si se subió algo mientras se descargaba, esta copia ya está vieja: se pide de nuevo
    if (ultimaSubida >= t && !reintento) return bajar(true);
    hojaUrl = j.hoja || ''; LS.set('mg_hoja', hojaUrl);
    const locales = Object.fromEntries(regs.map(x => [x.id, x]));
    const remotos = j.registros.filter(x => !borrados.includes(x.id));
    const ids = new Set(remotos.map(x => x.id));
    regs = remotos.map(x => (locales[x.id] && locales[x.id].pend) ? locales[x.id] : x)
      .concat(regs.filter(x => x.pend && !ids.has(x.id)));
    guardarLocal(); regs.sort(orden); refrescar(); nube('Todo guardado en tu hoja ✓');
    subir();
  } catch(e){
    nube(e.message === 'clave' ? 'La clave no coincide con la de tu hoja (revisa Ajustes)' : 'Sin conexión: mostrando lo guardado en este celular');
  }
}

// --- Diagnóstico: cada intento de sincronizar queda registrado ---
const VERSION = 'v8';
let bitacora = LS.get('mg_log', []);
function registrar(ev){
  ev = Object.assign({ ts: new Date().toISOString(), version: VERSION, ua: navigator.userAgent.slice(0, 160) }, ev);
  bitacora = [ev].concat(bitacora).slice(0, 30);
  LS.set('mg_log', bitacora);
  if (cfg.url) api({ accion: 'log', evento: ev }).catch(() => {});
  pintarBitacora();
}
function pintarBitacora(){
  const el = $('#bitacora'); if (!el) return;
  el.innerHTML = bitacora.length ? bitacora.slice(0, 10).map(b => {
    const t = new Date(b.ts).toLocaleString('es-CO', { day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
    return `<li><b>${esc(t)}</b> · ${esc(b.resultado)}${b.detalle ? ' · ' + esc(b.detalle) : ''}</li>`;
  }).join('') : '<li>Sin intentos todavía.</li>';
}

// --- Bluetooth ---
// La pantalla de sincronización solo cambia si la persona sigue en ella (tok = intento vigente)
function syTxt(txt){ SY.txt = txt; const e = $('#syTxt'); if (e) e.textContent = txt; }
function syVer(tok, st, extra){ if (tok !== SY.tok) return; Object.assign(SY, { st }, extra || {}); SY.on = true; render(); }
let sincronizando = false;
async function sincronizar(){
  if (!navigator.bluetooth){
    SY.err = { titulo:'Este navegador no permite Bluetooth', sub:'Abre esta página en la app Bluefy para traer tus mediciones. Mientras tanto puedes anotar a mano.', sinBT:true };
    registrar({ resultado: 'sin-bluetooth', detalle: 'navegador sin Web Bluetooth' });
    SY.on = true; SY.st = 'error'; render(); return;
  }
  if (sincronizando){ toast('Un momento, ya casi…'); return; }
  sincronizando = true;
  const tok = ++SY.tok;
  SY.on = true; SY.st = 'buscando'; SY.txt = 'Si puedes, deja el glucómetro cerca del celular. Ya casi.'; render();
  let device, paso = 'buscar';
  const t0 = Date.now(), pasos = [];
  const marca = n => { paso = n; pasos.push(n + '@' + (Date.now() - t0)); };
  let meds = [], ctx = {};
  const U = n => `0000${n}-0000-1000-8000-00805f9b34fb`;
  const reintentar = async (fn, veces = 3) => {
    for (let i = 0; ; i++){
      try { return await fn(); }
      catch(e){ if (i >= veces - 1) throw e; await new Promise(r => setTimeout(r, 1200)); }
    }
  };
  try {
    syTxt('Buscando el glucómetro…');
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [U('1808')] }, { namePrefix: 'GlucoQuick' }],
      optionalServices: [U('1808'), U('180a')]
    });
    marca('conectar'); syTxt('Conectando…');
    const server = await reintentar(() => device.gatt.connected ? device.gatt : device.gatt.connect());
    marca('servicio');
    const svc = await reintentar(() => server.getPrimaryService(U('1808')));
    marca('caracteristicas');
    const cMed = await svc.getCharacteristic(U('2a18'));
    const cRacp = await svc.getCharacteristic(U('2a52'));
    let cCtx = null; try { cCtx = await svc.getCharacteristic(U('2a34')); } catch(e){}

    cMed.addEventListener('characteristicvaluechanged', ev => {
      try { meds.push(parseMedicion(ev.target.value)); syTxt(`Recibiendo mediciones… ${meds.length}`); } catch(e){}
    });
    if (cCtx) cCtx.addEventListener('characteristicvaluechanged', ev => {
      try { const c = parseContexto(ev.target.value); ctx[c.seq] = c.comida; } catch(e){}
    });
    let terminar, temporizador;
    const fin = new Promise((res, rej) => {
      terminar = rej;
      cRacp.addEventListener('characteristicvaluechanged', ev => {
        const v = ev.target.value;
        // 0x06 = respuesta del RACP; byte 3 = código (1 éxito, 6 sin registros, otro = error)
        if (v.getUint8(0) === 0x06){ clearTimeout(temporizador); res(v.byteLength >= 4 ? v.getUint8(3) : 0); }
      });
    });
    fin.catch(() => {});
    // La primera vez el iPhone pide "Enlazar" aquí: se reintenta mientras se acepta
    marca('enlazar'); syTxt('Si el iPhone pide "Enlazar", acepta…');
    await reintentar(() => cMed.startNotifications(), 6);
    if (cCtx) { try { await cCtx.startNotifications(); } catch(e){} }
    await reintentar(() => cRacp.startNotifications(), 6);
    marca('pedir'); syTxt('Leyendo mediciones…');
    const pedir = new Uint8Array([0x01, 0x01]); // reportar todos los registros
    await reintentar(() => cRacp.writeValueWithResponse ? cRacp.writeValueWithResponse(pedir) : cRacp.writeValue(pedir));
    marca('recibir');
    temporizador = setTimeout(() => terminar(new Error('tiempo')), 20000);
    const codigo = await fin;
    await new Promise(r => setTimeout(r, 300)); // últimos paquetes
    if (codigo !== 1 && codigo !== 6) throw new Error(`el glucómetro respondió código ${codigo}`);
    if (codigo === 1 && !meds.length) throw new Error('el glucómetro terminó sin enviar mediciones');

    const existentes = new Set(regs.map(r => r.id));
    let nuevas = 0, unidas = 0; const tocadas = [];
    // De la más vieja a la más nueva, para que cada una sepa qué se midió antes ese día
    meds.filter(m => m.valor && isFinite(m.valor)).sort((a, b) => (a.fecha + a.hora).localeCompare(b.fecha + b.hora)).forEach(m => {
      const id = idDe(m.fecha, m.hora, m.valor);
      if (existentes.has(id)) return;
      existentes.add(id); nuevas++;
      const r = { id, fecha: m.fecha, hora: m.hora, valor: m.valor, momento: momentoSugerido(m.hora, ctx[m.seq] || 0, previoDe(m.fecha, m.hora)), auto: true,
        comida: '', notas: '', origen: 'glucómetro', actualizado: new Date().toISOString(), pend: true };
      // Si ya la había anotado a mano (mismo día y valor, hasta 3 h de diferencia, la más cercana),
      // se reemplaza por la del glucómetro conservando momento, comida y notas
      const manual = regs.filter(x => x.origen === 'manual' && x.fecha === m.fecha && +x.valor === m.valor && Math.abs(minutos(x.hora) - minutos(m.hora)) <= 180)
        .sort((a, b) => Math.abs(minutos(a.hora) - minutos(m.hora)) - Math.abs(minutos(b.hora) - minutos(m.hora)))[0];
      if (manual){
        Object.assign(r, { momento: manual.momento, auto: false, comida: manual.comida, notas: manual.notas });
        borrados.push(manual.id);
        regs = regs.filter(x => x !== manual);
        nuevas--; unidas++;
      }
      regs.push(r); tocadas.push(r);
      borrados = borrados.filter(i => i !== id);   // si coincidía con la anotación a mano que se reemplazó, no se borra la nueva
    });
    guardarLocal();
    marca('fin');
    registrar({
      resultado: (nuevas || unidas) ? `ok: ${nuevas} nuevas, ${unidas} unidas` : (meds.length ? 'ok: sin nuevas' : 'ok: glucómetro vacío'),
      detalle: `recibidas ${meds.length} · codigo ${codigo}`,
      recibidas: meds.map(m => `${m.fecha} ${m.hora}=${m.valor} (seq ${m.seq})`).join('; '),
      pasos: pasos.join(' '), guardadas: regs.length
    });
    subir();
    regs.sort(orden);
    if (codigo === 6) syVer(tok, 'alDia', { err:{ titulo:'Tu glucómetro está vacío', sub:'El glucómetro no tiene mediciones guardadas.' } });
    else if (nuevas || unidas){
      // Todo ya quedó guardado; esta pantalla solo permite confirmar momento, comida y cómo se sintió (las más recientes primero)
      const ord = tocadas.slice().sort(orden), mostrar = ord.slice(0, 12);
      syVer(tok, 'nuevas', { open:{}, resto: ord.length - mostrar.length, unidas,
        items: mostrar.map(r => { const n = separarNota(r.notas); return { id:r.id, f:r.fecha, h:r.hora, v:r.valor, m:r.momento || 'otro', c:r.comida || '', s:n.sint, n:n.texto }; }) });
    } else syVer(tok, 'alDia', { err:{ titulo:'Todo al día', sub:'No hay mediciones nuevas en tu glucómetro.' } });
    if (tok !== SY.tok) refrescar();
  } catch(e){
    const n = (e && e.name) || '';
    registrar({
      resultado: n === 'NotFoundError' ? 'no-eligió-glucómetro' : 'error',
      detalle: `${paso} · ${n || 'error'} · ${(e && e.message) || ''}`,
      recibidas: meds.map(m => `${m.fecha} ${m.hora}=${m.valor} (seq ${m.seq})`).join('; '),
      pasos: pasos.join(' ')
    });
    const det = `${paso} · ${n || 'error'} · ${(e && e.message) || ''}`;
    if (n === 'NotFoundError') syVer(tok, 'error', { err:{ titulo:'No elegiste ningún glucómetro', sub:'Recuerda: mídete y toca Sincronizar cuando se apague; tienes unos 2 minutos.', det } });
    else if (e && e.message === 'tiempo') syVer(tok, 'error', { err:{ titulo:'El glucómetro no respondió a tiempo', sub:'No pasa nada. Vuelve a intentarlo: tienes unos 2 minutos después de medirte.', det } });
    else syVer(tok, 'error', { err:{ titulo:'No pudimos hablar con tu glucómetro', sub:'No pasa nada. Si quieres, apaga y prende el glucómetro y lo intentamos otra vez; tienes unos 2 minutos después de medirte.', det } });
  } finally {
    sincronizando = false;
    try { device && device.gatt.connected && device.gatt.disconnect(); } catch(e){}
  }
}
function guardarSync(){
  const ahora = new Date().toISOString();
  SY.items.forEach(x => { const r = regs.find(z => z.id === x.id); if (!r) return;
    Object.assign(r, { momento:x.m, auto:false, comida:x.c.trim(), notas:(x.s.length ? `[${x.s.join(', ')}] ` : '') + x.n.trim(), actualizado:ahora, pend:true }); });
  const n = SY.items.length; HD = hoyISO();
  guardarLocal(); subir(); ir('inicio'); toast(n === 1 ? 'Listo, guardamos tu medición' : `Listo, guardamos ${n} mediciones`);
}

// --- Inicio ---
render();
if (!cfg.url) abrirAjustes(true); else bajar();
document.addEventListener('visibilitychange', () => { if (!document.hidden) bajar(); });
