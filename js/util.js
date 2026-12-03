// Utilidades: DOM, fechas, identificadores y criptografía (WebCrypto).

export function h(tag, attrs, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of hijos.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const x = [...b].map(n => n.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const dos = n => String(n).padStart(2, '0');

export function hoyISO(d = new Date()) {
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

export function ahoraHM(d = new Date()) {
  return `${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

export const ahoraISO = () => new Date().toISOString();

/** 2026-11-22 -> 22-11-2026 */
export function fechaCO(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso || '';
  const [a, m, d] = iso.slice(0, 10).split('-');
  return `${d}-${m}-${a}`;
}

/** Fecha y hora local legible de un ISO con zona. */
export function fechaHoraCO(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return `${fechaCO(hoyISO(d))} ${ahoraHM(d)}`;
}

/** Edad entre la fecha de nacimiento y la fecha de referencia (ISO). */
export function calcularEdad(nacimiento, referencia) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(nacimiento || '')) return null;
  const n = new Date(nacimiento + 'T00:00:00');
  const r = new Date((/^\d{4}-\d{2}-\d{2}$/.test(referencia || '') ? referencia : hoyISO()) + 'T00:00:00');
  if (isNaN(n) || isNaN(r) || n > r) return null;
  let anos = r.getFullYear() - n.getFullYear();
  let meses = r.getMonth() - n.getMonth();
  if (r.getDate() < n.getDate()) meses--;
  if (meses < 0) { anos--; meses += 12; }
  if (anos >= 1) return { valor: anos, unidad: 'años' };
  if (meses >= 1) return { valor: meses, unidad: 'meses' };
  return { valor: Math.round((r - n) / 86400000), unidad: 'días' };
}

/** JSON con las llaves ordenadas: el mismo contenido da siempre el mismo texto (para el hash). */
export function jsonCanonico(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(jsonCanonico).join(',') + ']';
  return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined)
    .map(k => JSON.stringify(k) + ':' + jsonCanonico(v[k])).join(',') + '}';
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function sha256(texto) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto)));
}

export function salAleatoria() {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

/** Hash del PIN con PBKDF2 (nunca se guarda el PIN). */
export async function hashPin(pin, sal) {
  const clave = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: new TextEncoder().encode(sal), iterations: 150000, hash: 'SHA-256' }, clave, 256);
  return hex(bits);
}

export function pesos(n) {
  const v = Number(n) || 0;
  return '$ ' + v.toLocaleString('es-CO', { maximumFractionDigits: 0 });
}

export function debounce(fn, ms) {
  let t;
  const f = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  f.ahora = (...a) => { clearTimeout(t); return fn(...a); };
  return f;
}

export function descargar(nombre, contenido, tipo = 'application/json') {
  const url = URL.createObjectURL(new Blob([contenido], { type: tipo }));
  const a = h('a', { href: url, download: nombre });
  document.body.append(a); a.click(); a.remove();
  // En iPhone el archivo se abre en una vista previa: se deja disponible un buen rato para que alcancen a guardarlo.
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}
