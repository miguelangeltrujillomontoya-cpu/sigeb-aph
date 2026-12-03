// Catálogos: personal (tripulación), médicos receptores, ambulancias, destinos, entidades, insumos.
import * as db from './db.js';
import { uuid, ahoraISO, hashPin, salAleatoria } from './util.js';

export const TIPOS = {
  personal: { titulo: 'Personal (tripulación)', singular: 'persona' },
  medicos: { titulo: 'Médicos que reciben', singular: 'médico' },
  ambulancias: { titulo: 'Ambulancias', singular: 'ambulancia' },
  destinos: { titulo: 'Destinos (hospitales)', singular: 'destino' },
  entidades: { titulo: 'Entidades (EPS / SOAT)', singular: 'entidad' },
  insumos: { titulo: 'Insumos', singular: 'insumo' },
};

export const ROLES = ['conductor', 'auxiliar', 'medico'];

let cache = null;

export async function cargar() {
  const items = await db.todos('catalogo');
  if (!items.length && !(await db.leerConfig('catalogo_sembrado'))) {
    await sembrar();
    return cargar();
  }
  cache = items;
  return cache;
}

async function sembrar() {
  const ini = await (await fetch('catalogo_inicial.json')).json();
  const items = [];
  for (const tipo of Object.keys(TIPOS)) {
    for (const d of ini[tipo] || []) {
      items.push({ id: uuid(), tipo, ...d, roles: tipo === 'personal' ? [] : undefined, activo: true,
        actualizadoEn: SELLO_SEMILLA, pendiente: false });
    }
  }
  await db.guardarVarios('catalogo', items);
  await db.guardarConfig('catalogo_sembrado', true);
}

export function lista(tipo, { inactivos = false } = {}) {
  return (cache || []).filter(i => i.tipo === tipo && (inactivos || i.activo !== false))
    .sort((a, b) => etiqueta(a).localeCompare(etiqueta(b), 'es'));
}

export const buscar = id => (cache || []).find(i => i.id === id);

export function etiqueta(i) {
  if (!i) return '';
  if (i.tipo === 'personal') return [i.rango, i.nombre].filter(Boolean).join(' ');
  if (i.tipo === 'ambulancias') return i.placa;
  return i.nombre || '';
}

/** Valores sugeridos para un campo tipo lista con catálogo. */
export function sugerencias(tipo) {
  return lista(tipo).map(i => (tipo === 'ambulancias' ? i.placa : i.nombre));
}

export function personasPara(rol) {
  return lista('personal').filter(p => !rol || !p.roles || p.roles.length === 0 || p.roles.includes(rol));
}

/** Copia congelada de una persona para guardarla dentro del APH. */
export const instantanea = p => p ? { id: p.id, nombre: p.nombre, rango: p.rango || '', documento: p.documento || '' } : null;

export async function guardarItem(item) {
  item.actualizadoEn = ahoraISO();
  item.pendiente = true;
  if (!item.id) item.id = uuid();
  await db.guardar('catalogo', item);
  await cargar();
  return item;
}

export async function reemplazarDesdeNube(remotos) {
  // Los cambios locales sin subir mandan; lo demás se toma de la nube.
  const locales = new Map((await db.todos('catalogo')).map(i => [i.id, i]));
  const aGuardar = [];
  for (const r of remotos) {
    const l = locales.get(r.id);
    if (l && l.pendiente) continue;   // el cambio local sin subir manda (se sube en la próxima vuelta)
    aGuardar.push({ ...r, pendiente: false });
  }
  if (aGuardar.length) await db.guardarVarios('catalogo', aGuardar);
  await cargar();
  return aGuardar.length;
}

export const pendientes = async () => (await db.todos('catalogo')).filter(i => i.pendiente);

const SELLO_SEMILLA = '2000-01-01T00:00:00.000Z';

/**
 * Primera conexión a la nube: si la nube no tiene catálogos, se suben los de este celular;
 * si ya tiene, se descartan las semillas locales sin modificar (vienen las de la nube).
 */
export async function conciliarSemillas(nubeVacia) {
  const todos = await db.todos('catalogo');
  if (nubeVacia) {
    await db.guardarVarios('catalogo', todos.map(i => ({ ...i, pendiente: true })));
  } else {
    for (const i of todos.filter(x => x.actualizadoEn === SELLO_SEMILLA && !x.pendiente)) await db.borrar('catalogo', i.id);
  }
  await cargar();
}

/** enviados: [{id, actualizadoEn}] — sólo se limpia "pendiente" si no se editó después de enviarlo. */
export async function marcarSubidos(enviados) {
  for (const e of enviados) {
    await db.actualizar('catalogo', e.id, i => (i && i.actualizadoEn === e.actualizadoEn ? { ...i, pendiente: false } : null));
  }
  await cargar();
}

// ---- PIN -------------------------------------------------------------------------------

const fallos = new Map();

export async function fijarPin(item, pin) {
  item.pinSal = salAleatoria();
  item.pinHash = await hashPin(pin, item.pinSal);
}

/** true si el PIN es correcto. Bloquea un minuto tras 5 intentos fallidos. */
export async function verificarPin(item, pin) {
  const f = fallos.get(item.id) || { n: 0, hasta: 0 };
  if (Date.now() < f.hasta) throw new Error('Demasiados intentos. Espere un minuto.');
  const ok = !!item.pinHash && (await hashPin(pin, item.pinSal)) === item.pinHash;
  if (ok) fallos.delete(item.id);
  else {
    f.n++;
    if (f.n >= 5) { f.n = 0; f.hasta = Date.now() + 60000; }
    fallos.set(item.id, f);
  }
  return ok;
}
