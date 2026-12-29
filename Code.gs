/**
 * Mi Glucosa (v5): base de datos en Google Sheets
 * Pega este código en: Hoja de cálculo > Extensiones > Apps Script
 * Luego: Implementar > Nueva implementación > Aplicación web
 *   Ejecutar como: Yo   ·   Quién tiene acceso: Cualquier usuario
 */

// Clave privada: debe ser igual a la que escribas en la app (Ajustes).
// La clave real vive solo en el Apps Script de la hoja (no en GitHub). Al pegar este archivo allá, conserva la de allá.
const CLAVE = 'PEGAR_AQUI_LA_CLAVE';

// Pega aquí entre las comillas el enlace completo de tu hoja de Google
// (cópialo de la barra de direcciones cuando tengas la hoja abierta).
const URL_HOJA = '';

function libro_() {
  const activo = SpreadsheetApp.getActive();
  if (activo) return activo;
  if (!URL_HOJA) throw new Error('Falta pegar URL_HOJA en el código');
  return SpreadsheetApp.openByUrl(URL_HOJA);
}

const HOJA = 'Mediciones';
const HOJA_REPORTE = 'Reporte';
const COLS = ['id', 'fecha', 'hora', 'valor', 'momento', 'auto', 'comida', 'notas', 'origen', 'actualizado'];

function hoja_() {
  const ss = libro_();
  let sh = ss.getSheetByName(HOJA);
  if (!sh) {
    sh = ss.insertSheet(HOJA, 0);
    sh.getRange('A:C').setNumberFormat('@');
    sh.getRange('E:J').setNumberFormat('@');
    sh.getRange(1, 1, 1, COLS.length).setValues([COLS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function leer_() {
  const sh = hoja_();
  const datos = sh.getDataRange().getValues();
  const filas = [];
  for (let i = 1; i < datos.length; i++) {
    const f = datos[i];
    if (!f[0]) continue;
    const r = {};
    COLS.forEach((c, j) => {
      const v = f[j];
      r[c] = v === '' ? '' : (v instanceof Date ? v.toISOString() : String(v));
    });
    // La fecha y la hora salen siempre del id (texto que Sheets no convierte)
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})\|/.exec(r.id);
    if (m) { r.fecha = m[1]; r.hora = m[2]; }
    r.valor = Number(r.valor);
    r.auto = r.auto === 'si';
    filas.push(r);
  }
  return filas;
}

// Sin una clave propia la hoja no responde: evita dejarla abierta con la clave de ejemplo
function claveLista_() {
  return !!CLAVE && CLAVE !== 'PEGAR_AQUI_LA_CLAVE';
}

// GET: devuelve todas las mediciones
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (!claveLista_() || p.clave !== CLAVE) return json_({ ok: false, error: 'clave' });
  try {
    return json_({ ok: true, registros: leer_(), hoja: libro_().getUrl() });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

// POST: guarda (crea o actualiza) o borra mediciones
function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'json' }); }
  if (!claveLista_() || body.clave !== CLAVE) return json_({ ok: false, error: 'clave' });

  // Diagnóstico: cada intento de sincronizar de la app queda en la pestaña "Registro"
  if (body.accion === 'log') {
    try {
      const ss = libro_();
      let reg = ss.getSheetByName('Registro');
      if (!reg) {
        reg = ss.insertSheet('Registro');
        reg.getRange('A:H').setNumberFormat('@');
        reg.appendRow(['cuando', 'resultado', 'detalle', 'recibidas del glucómetro', 'pasos (ms)', 'guardadas', 'versión', 'navegador']);
        reg.getRange(1, 1, 1, 8).setFontWeight('bold');
        reg.setFrozenRows(1);
      }
      const ev = body.evento || {};
      reg.insertRowAfter(1);
      reg.getRange(2, 1, 1, 8).setNumberFormat('@').setValues([[
        "'" + (ev.ts || ''), ev.resultado || '', ev.detalle || '', ev.recibidas || '',
        ev.pasos || '', String(ev.guardadas == null ? '' : ev.guardadas), ev.version || '', ev.ua || ''
      ]]);
      if (reg.getLastRow() > 300) reg.deleteRows(301, reg.getLastRow() - 300);
      return json_({ ok: true });
    } catch (err) {
      return json_({ ok: false, error: String(err.message || err) });
    }
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'hoja ocupada, reintenta' });
  try {
    const sh = hoja_();
    const ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues().map(r => String(r[0]));

    if (body.accion === 'borrar') {
      (body.ids || []).forEach(id => {
        const i = ids.lastIndexOf(String(id));
        if (i > 0) { sh.deleteRow(i + 1); ids.splice(i, 1); }
      });
    } else {
      (body.registros || []).forEach(r => {
        const fila = COLS.map(c => {
          if (c === 'auto') return r.auto ? 'si' : '';
          if (c === 'valor') return Number(r.valor) || '';
          // El apóstrofo evita que Sheets convierta fecha y hora a su propio formato
          if (c === 'fecha' || c === 'hora' || c === 'actualizado') return r[c] ? "'" + r[c] : '';
          return r[c] == null ? '' : String(r[c]);
        });
        const i = ids.indexOf(String(r.id));
        if (i > 0) sh.getRange(i + 1, 1, 1, COLS.length).setValues([fila]);
        else { sh.appendRow(fila); ids.push(String(r.id)); }
      });
    }

    ordenar_(sh);
    reporte_(body.metas || { ayunas: 90, despues: 140 });
    return json_({ ok: true });
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function ordenar_(sh) {
  const n = sh.getLastRow() - 1;
  if (n > 1) sh.getRange(2, 1, n, COLS.length).sort([{ column: 2, ascending: false }, { column: 3, ascending: false }]);
}

// Pestaña "Reporte": una fila por día, lista para compartir o descargar en PDF
function reporte_(metas) {
  const ss = libro_();
  let rep = ss.getSheetByName(HOJA_REPORTE);
  if (!rep) rep = ss.insertSheet(HOJA_REPORTE);
  rep.clear();

  const dias = {};
  leer_().forEach(r => {
    const d = dias[r.fecha] || (dias[r.fecha] = { ayunas: [], desayuno: [], almuerzo: [], cena: [], otro: [], notas: [] });
    (d[r.momento] || d.otro).push(r);
    const t = [r.comida && ('Comió: ' + r.comida), r.notas].filter(Boolean).join(' · ');
    if (t) d.notas.push(r.hora + ' ' + t);
  });

  const cab = ['Fecha', 'Ayunas (meta < ' + metas.ayunas + ')', '1 h desayuno (< ' + metas.despues + ')',
    '1 h almuerzo (< ' + metas.despues + ')', '1 h cena (< ' + metas.despues + ')', 'Otras', 'Notas'];
  const filas = [];
  const colores = [];
  Object.keys(dias).sort().reverse().forEach(f => {
    const d = dias[f];
    const celda = (lista, meta) => {
      const txt = lista.map(r => r.valor + ' (' + r.hora + ')').join('\n');
      const alto = lista.some(r => meta && r.valor >= meta);
      return [txt, alto ? '#C2412D' : '#1F2A2E'];
    };
    const c = [celda(d.ayunas, metas.ayunas), celda(d.desayuno, metas.despues), celda(d.almuerzo, metas.despues),
      celda(d.cena, metas.despues), celda(d.otro, 0)];
    filas.push([f].concat(c.map(x => x[0])).concat([d.notas.join('\n')]));
    colores.push(['#1F2A2E'].concat(c.map(x => x[1])).concat(['#1F2A2E']));
  });

  rep.getRange(1, 1, 1, cab.length).setValues([cab]).setFontWeight('bold').setBackground('#EEF4F3').setWrap(true);
  if (filas.length) {
    rep.getRange(2, 1, filas.length, cab.length).setNumberFormat('@').setValues(filas)
      .setFontColors(colores).setWrap(true).setVerticalAlignment('top');
  }
  rep.setFrozenRows(1);
  rep.setColumnWidth(1, 95);
  rep.setColumnWidths(2, 5, 120);
  rep.setColumnWidth(7, 320);
}
