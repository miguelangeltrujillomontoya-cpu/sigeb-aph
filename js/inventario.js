// Inventario diario de máquinas (lista de chequeo por compartimentos). Plantillas en app/inventarios/*.json.
// Flujo: datos del relevo -> revisión por compartimento -> resumen + firma -> FINALIZADO (bloqueado) -> Enviar.
import { h, uuid, ahoraISO, hoyISO, fechaCO, fechaHoraCO, debounce } from './util.js';
import * as db from './db.js';
import * as C from './catalogos.js';
import { ajustes, personaActual, dispositivoCorto, pantalla, invPorEnviar, sinAcuse } from './nucleo.js';
import { aviso, confirmar, pedirTexto } from './ui.js';
import { conHuella } from './exportar.js';
import { chipEstado, firmaDePersona } from './app.js';

const PLANTILLAS = new Map();
const ESTADOS = { B: 'Bueno', R: 'Regular', M: 'Malo', F: 'Falta' };
let actual = null;
let sucio = false;

export async function cargarPlantillas() {
  const indice = await (await fetch('inventarios/indice.json')).json();
  for (const p of indice) {
    const t = await (await fetch(p.archivo)).json();
    t.todos = t.secciones.flatMap(s => s.items.map(it => ({ ...it, seccion: s.nombre })));
    t.porId = Object.fromEntries(t.todos.map(it => [it.id, it]));
    PLANTILLAS.set(t.id, t);
  }
}

export const plantilla = id => PLANTILLAS.get(id);

/** Antes de las 07:00 el turno es el del día anterior (relevo de la mañana). */
export function fechaTurno(d = new Date()) {
  const x = new Date(d);
  if (x.getHours() < 7) x.setDate(x.getDate() - 1);
  return hoyISO(x);
}

/** Semáforo de vencimiento (como la hoja SEMAFORIZACIÓN): días desde la fecha del turno al día 1 del mes. */
export function semaforo(vence, fecha, p = { rojo_dias: 180, amarillo_dias: 330 }) {
  if (!/^\d{4}-\d{2}$/.test(vence || '')) return null;
  const [a, m] = vence.split('-').map(Number);
  const dias = Math.round((new Date(a, m - 1, 1) - new Date(`${fecha}T00:00:00`)) / 86400000);
  if (dias < 0) return 'vencido';
  if (dias < (p.rojo_dias ?? 180)) return 'rojo';
  if (dias < (p.amarillo_dias ?? 330)) return 'amarillo';
  return 'verde';
}

const esNovedad = (it, e) => !!e?.estado && (e.estado !== 'B' || Number(e.cantidad) !== Number(it.cantidad));
const coherente = e => (e.estado === 'F' ? Number(e.cantidad) === 0 : Number(e.cantidad) > 0);
const completo = (it, e) => !!e?.estado && coherente(e) && (!esNovedad(it, e) || (e.obs || '').trim().length >= 3);

/** Lo que falta en los datos del relevo (se valida al continuar y otra vez al finalizar). */
export function faltantesRelevo(inv) {
  const f = [];
  if (!inv.fecha) f.push('la fecha');
  if (!inv.recibe?.nombre) f.push('quién recibe');
  if (!inv.entrega?.nombre) f.push('quién entrega');
  if (inv.habilitada === null || inv.habilitada === undefined) f.push('si la máquina queda habilitada');
  if (inv.habilitada === false && (inv.motivoNoHabilitada || '').trim().length < 3) f.push('el motivo de no habilitada');
  return f;
}
const mesCO = v => (v ? `${v.slice(5, 7)}/${v.slice(0, 4)}` : '');

/** Vencimiento y lote vigentes de un elemento: lo anotado en este inventario, si no lo último conocido, si no la plantilla. */
function vencimientoDe(inv, it, conocidos) {
  const e = inv.items[it.id] || {};
  return { vence: e.vence !== undefined ? e.vence : (conocidos[it.id]?.vence !== undefined ? conocidos[it.id].vence : it.vence ?? null),
    lote: e.lote !== undefined ? e.lote : (conocidos[it.id]?.lote ?? it.lote ?? '') };
}
const leerConocidos = plantillaId => db.leerConfig(`vencimientos_${plantillaId}`, {});

function contar(inv, t) {
  const r = { total: t.todos.length, revisados: 0, completos: 0, novedades: 0, faltan: 0, malos: 0, regulares: 0 };
  for (const it of t.todos) {
    const e = inv.items[it.id];
    if (e?.estado) r.revisados++;
    if (completo(it, e)) r.completos++;
    if (esNovedad(it, e)) {
      r.novedades++;
      if (e.estado === 'F') r.faltan++;
      if (e.estado === 'M') r.malos++;
      if (e.estado === 'R') r.regulares++;
    }
  }
  return r;
}

// ---- Guardado ----------------------------------------------------------------------------------

const guardarLuego = debounce(async () => {
  if (!actual || !sucio) return;
  sucio = false;
  actual.actualizadoEn = ahoraISO();
  try { await db.guardar('inventario', actual); }
  catch (e) { sucio = true; aviso('No se pudo guardar: ' + e.message, 'error'); }
}, 350);

export const guardarYa = () => guardarLuego.ahora();
function cambio() { sucio = true; guardarLuego(); }

async function cargar(id) {
  if (actual && actual.id === id && sucio) return actual;
  actual = await db.obtener('inventario', id);
  return actual;
}

// ---- Rutas -------------------------------------------------------------------------------------

export async function enrutar(partes) {
  if (!partes.length) return vistaInventarios();
  if (partes[0] === 'nuevo') return crear(partes[1]);
  if (partes[0] === 'vencimientos') return vistaVencimientos(partes[1]);
  const inv = await cargar(partes[0]);
  if (!inv) { aviso('No se encontró el inventario', 'error'); location.hash = '#/inventarios'; return; }
  const paso = partes[1] || (inv.estado !== 'BORRADOR' ? 'resumen' : inv.habilitada === null ? 'datos' : inv.habilitada ? 'chequeo' : 'resumen');
  if (paso === 'datos') return vistaDatos(inv);
  if (paso === 'chequeo') return vistaChequeo(inv);
  return vistaResumen(inv);
}

// ---- Lista -------------------------------------------------------------------------------------

async function vistaInventarios() {
  actual = null;
  const todos = (await db.todos('inventario')).sort((a, b) => (b.creadoEn || '').localeCompare(a.creadoEn || ''));
  const hoy = fechaTurno();
  const tarjeta = inv => {
    const t = plantilla(inv.plantilla);
    const r = t ? contar(inv, t) : null;
    return h('a', { class: 'tarjeta-aph', href: `#/inventarios/${inv.id}` },
      h('div', { class: 'tarjeta-fila' }, h('strong', { class: 'numero' }, `${inv.maquina.codigo} · ${inv.maquina.placa}`), chipEstado(inv)),
      h('div', { class: 'tarjeta-nombre' }, `${fechaCO(inv.fecha)}${inv.compania ? ' · Compañía ' + inv.compania : ''}`),
      h('div', { class: 'tenue' }, inv.habilitada === false ? `No habilitada: ${inv.motivoNoHabilitada || ''}`
        : r ? `${r.revisados}/${r.total} revisados · ${r.novedades} novedades` : ''),
      inv.estado === 'BORRADOR' && r && h('div', { class: 'progreso' }, h('div', { style: `width:${Math.round(100 * r.revisados / r.total)}%` })));
  };
  const grupos = [
    ['En curso', todos.filter(i => i.estado === 'BORRADOR')],
    ['Finalizados · por enviar', todos.filter(invPorEnviar)],
    ['Enviados · esperando acuse del PC', todos.filter(i => i.estado === 'FINALIZADO' && sinAcuse(i))],
    ['Recibidos en el PC', todos.filter(i => i.envio?.importadoEn).slice(0, 20)],
  ];
  const cuerpo = h('div', {},
    h('div', { class: 'eyebrow' }, `Turno del ${fechaCO(hoy)} · relevo 07:30`),
    h('div', { class: 'flota' }, [...PLANTILLAS.values()].map(t => {
      const deHoy = todos.find(i => i.plantilla === t.id && i.fecha === hoy);
      return h('button', { type: 'button', class: `maquina ${deHoy ? (deHoy.estado === 'BORRADOR' ? 'en-curso' : 'hecho') : ''}`,
        onclick: () => { location.hash = deHoy ? `#/inventarios/${deHoy.id}` : `#/inventarios/nuevo/${t.id}`; } },
        h('b', {}, t.maquina.codigo), h('span', {}, t.maquina.placa), h('small', {}, t.maquina.tipo),
        h('em', {}, deHoy ? (deHoy.estado === 'BORRADOR' ? 'En curso hoy' : '✓ Hecho hoy') : `${t.todos.length} elementos`));
    })),
    h('p', { class: 'ayuda' }, 'Toque la máquina que recibe. Las demás máquinas se agregan cuando estén sus planillas.'),
    [...PLANTILLAS.values()].filter(t => t.usa_vencimiento).map(t =>
      h('a', { class: 'boton secundario', href: `#/inventarios/vencimientos/${t.id}` }, `Vencimientos ${t.maquina.placa}`)),
    grupos.map(([titulo, lista]) => lista.length ? h('section', { class: 'grupo' },
      h('h2', {}, titulo, h('span', { class: 'contador' }, lista.length)), lista.map(tarjeta)) : null));
  pantalla({ titulo: 'Inventarios', subtitulo: ajustes.dispositivo?.nombre, cuerpo, pestana: 'inventarios' });
}

let creando = false;
async function crear(plantillaId) {
  const t = plantilla(plantillaId);
  if (!t) { location.hash = '#/inventarios'; return; }
  if (creando) return;
  creando = true;
  try {
    const c = await db.actualizar('config', 'contador_inventario', o => ({ clave: 'contador_inventario', valor: (o?.valor || 0) + 1 }));
    const p = personaActual();
    const inv = {
      id: uuid(), referencia: `${ajustes.dispositivo.codigo}-I${String(c.valor).padStart(4, '0')}`,
      plantilla: t.id, plantillaVersion: t.version, maquina: { ...t.maquina },
      fecha: fechaTurno(), compania: '', recibe: p ? { ...p } : null, entrega: { nombre: '', rango: '' },
      habilitada: null, motivoNoHabilitada: '', observaciones: '', items: {}, abierta: 0,
      inicio: null, fin: null, estado: 'BORRADOR', firmaRecibe: null,
      creadoPor: p ? { id: p.id, nombre: p.nombre } : null, dispositivo: dispositivoCorto(),
      creadoEn: ahoraISO(), actualizadoEn: ahoraISO(), huella: null,
      envio: { compartidoEn: null, importadoEn: null, lotes: [] },
    };
    await db.guardar('inventario', inv);
    actual = inv;
    location.hash = `#/inventarios/${inv.id}/datos`;
  } finally { creando = false; }
}

// ---- Paso 1: datos del relevo ------------------------------------------------------------------

function vistaDatos(inv) {
  const ro = inv.estado !== 'BORRADOR';
  const personas = C.lista('personal');
  const chipsDe = (opciones, valor, alElegir) => h('div', { class: 'chips' }, opciones.map(([v, t]) =>
    h('button', { type: 'button', class: `chip ${valor === v ? 'activo' : ''}`, disabled: ro, 'aria-pressed': String(valor === v),
      onclick: () => { alElegir(v); cambio(); vistaDatos(inv); } }, t)));
  const fecha = h('input', { type: 'date', value: inv.fecha, disabled: ro, onchange: ev => { inv.fecha = ev.target.value; cambio(); } });
  const recibe = h('select', { disabled: ro, onchange: ev => { inv.recibe = C.instantanea(C.buscar(ev.target.value)); cambio(); } },
    h('option', { value: '' }, '— Elija —'), personas.map(p => h('option', { value: p.id }, C.etiqueta(p))));
  recibe.value = inv.recibe?.id || '';
  const nombres = h('datalist', { id: 'dl-personal' }, personas.map(p => h('option', { value: C.etiqueta(p) })));
  const entrega = h('input', { type: 'text', list: 'dl-personal', value: inv.entrega?.nombre ? [inv.entrega.rango, inv.entrega.nombre].filter(Boolean).join(' ') : '',
    disabled: ro, placeholder: 'Rango y nombre de quien entrega', onchange: ev => {
      const texto = ev.target.value.trim();
      const p = personas.find(x => C.etiqueta(x) === texto);
      inv.entrega = p ? { id: p.id, nombre: p.nombre, rango: p.rango || '' } : { nombre: texto, rango: '' };
      cambio();
    } });
  const motivo = h('textarea', { rows: 2, disabled: ro, placeholder: 'Ej.: en taller por falla de frenos', oninput: ev => { inv.motivoNoHabilitada = ev.target.value; cambio(); } });
  motivo.value = inv.motivoNoHabilitada || '';
  const continuar = () => {
    const errores = faltantesRelevo(inv);
    if (errores.length) { aviso(`Falta: ${errores.join(', ')}`, 'error'); return; }
    if (inv.habilitada && !inv.inicio) { inv.inicio = ahoraISO(); cambio(); }
    location.hash = `#/inventarios/${inv.id}/${inv.habilitada ? 'chequeo' : 'resumen'}`;
  };
  const cuerpo = h('div', {},
    unidad(inv),
    h('section', { class: 'grupo' }, h('h2', {}, 'Datos del relevo'),
      h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Fecha del turno *'), fecha),
      h('div', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Compañía'), chipsDe([['1', 'Compañía 1'], ['2', 'Compañía 2']], inv.compania, v => { inv.compania = inv.compania === v ? '' : v; })),
      h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Recibe (entra de turno) *'), recibe),
      h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Entrega (sale de turno) *'), entrega, nombres),
      h('div', { class: 'campo' }, h('span', { class: 'etiqueta' }, '¿La máquina queda habilitada? *'),
        chipsDe([[true, 'Sí, habilitada'], [false, 'No habilitada']], inv.habilitada, v => { inv.habilitada = v; })),
      inv.habilitada === false && h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Motivo *'), motivo,
        h('span', { class: 'ayuda' }, 'Si no está habilitada no hace falta revisar los elementos.'))),
    !ro && h('button', { class: 'boton primario grande', type: 'button', onclick: continuar }, inv.habilitada === false ? 'Continuar al resumen' : 'Empezar la revisión'),
    !ro && h('button', { class: 'boton peligro', type: 'button', onclick: () => descartar(inv) }, 'Descartar este inventario'));
  pantalla({ titulo: 'Recepción de máquina', subtitulo: `${inv.maquina.codigo} · ${inv.maquina.placa}`, atras: '#/inventarios', cuerpo });
}

function unidad(inv) {
  const t = plantilla(inv.plantilla);
  return h('div', { class: 'unidad' },
    h('div', { class: 'unidad-num' }, inv.maquina.codigo),
    h('div', { class: 'unidad-meta' }, h('span', { class: 'placa' }, inv.maquina.placa),
      h('span', { class: 'tenue' }, `${inv.maquina.tipo} · ${t ? `${t.todos.length} elementos en ${t.secciones.length} compartimentos` : ''}`),
      h('span', { class: 'tenue' }, `${fechaCO(inv.fecha)} · ${inv.referencia}`)));
}

async function descartar(inv) {
  if (!(await confirmar('Descartar', 'Se borra este inventario sin enviar (todavía es borrador). ¿Descartar?', 'Descartar', 'Cancelar', 'peligro'))) return;
  sucio = false;
  await db.borrar('inventario', inv.id);
  actual = null;
  location.hash = '#/inventarios';
}

// ---- Paso 2: revisión por compartimento --------------------------------------------------------

async function vistaChequeo(inv) {
  const t = plantilla(inv.plantilla);
  const ro = inv.estado !== 'BORRADOR';
  const conocidos = t.usa_vencimiento ? await leerConocidos(t.id) : {};
  const progreso = h('div', { class: 'barra-progreso' });
  const lista = h('div', { class: 'compartimentos' });

  const pintarProgreso = () => {
    const r = contar(inv, t);
    progreso.replaceChildren(
      h('div', { class: 'progreso' }, h('div', { style: `width:${Math.round(100 * r.revisados / r.total)}%` })),
      h('span', {}, h('b', {}, `${r.revisados} / ${r.total}`), ' revisados'),
      h('span', { class: r.novedades ? 'texto-alerta' : 'tenue' }, `${r.novedades} novedades`));
  };

  const filaItem = it => {
    const e = inv.items[it.id] || {};
    const nov = esNovedad(it, e);
    const fila = h('div', { class: `item-inv ${e.estado ? 'marcado' : ''} ${nov ? 'novedad' : ''}`, 'data-id': it.id });
    const fijar = (cambios, repintar = true) => {
      inv.items[it.id] = { ...inv.items[it.id], ...cambios };
      cambio();
      if (repintar) { fila.replaceWith(filaItem(it)); pintarCabeceras(); pintarProgreso(); }
    };
    const estados = h('div', { class: 'estados' }, Object.entries(ESTADOS).map(([k, txt]) =>
      h('button', { type: 'button', class: `estado e-${k} ${e.estado === k ? 'activo' : ''}`, disabled: ro, title: txt, 'aria-pressed': String(e.estado === k),
        onclick: () => {
          if (e.estado === k) return fijar({ estado: '', cantidad: undefined });
          // F = no hay ninguna unidad. Al pasar de F (o de 0 unidades) a otro estado se vuelve a la cantidad esperada.
          if (k === 'F') return fijar({ estado: 'F', cantidad: 0 });
          fijar({ estado: k, cantidad: e.estado === 'F' || !Number(e.cantidad ?? it.cantidad) ? it.cantidad : (e.cantidad ?? it.cantidad) });
        } }, k)));
    const cant = e.cantidad ?? it.cantidad;
    const cantidad = h('div', { class: 'cantidad' },
      h('button', { type: 'button', class: 'paso', disabled: ro || cant <= 0, 'aria-label': 'Menos', onclick: () => {
        const n = Math.max(0, cant - 1);
        fijar({ cantidad: n, estado: n === 0 ? 'F' : (e.estado && e.estado !== 'F' ? e.estado : 'B') });
      } }, '−'),
      h('span', { class: `valor ${Number(cant) !== Number(it.cantidad) ? 'distinta' : ''}` }, `${cant}/${it.cantidad}`),
      h('button', { type: 'button', class: 'paso', disabled: ro, 'aria-label': 'Más', onclick: () => {
        fijar({ cantidad: cant + 1, estado: e.estado && e.estado !== 'F' ? e.estado : 'B' });
      } }, '+'));
    fila.append(h('div', { class: 'item-nombre' }, it.nombre), h('div', { class: 'item-controles' }, estados, cantidad));
    if (nov) {
      const obs = h('input', { type: 'text', disabled: ro, placeholder: 'Observación (obligatoria): qué pasó', class: (e.obs || '').trim().length >= 3 ? '' : 'fuera-rango' });
      obs.value = e.obs || '';
      obs.addEventListener('input', () => { inv.items[it.id] = { ...inv.items[it.id], obs: obs.value }; obs.classList.toggle('fuera-rango', obs.value.trim().length < 3); cambio(); });
      obs.addEventListener('change', () => { pintarCabeceras(); pintarProgreso(); });
      fila.append(obs);
    }
    if (t.usa_vencimiento) {
      const v = vencimientoDe(inv, it, conocidos);
      const sem = semaforo(v.vence, inv.fecha, t.semaforo);
      const editor = h('div', { class: 'editor-venc', hidden: true },
        h('label', {}, 'Vence ', h('input', { type: 'month', value: v.vence || '', disabled: ro, onchange: ev => fijar({ vence: ev.target.value || null }) })),
        h('label', {}, 'Lote ', h('input', { type: 'text', value: v.lote || '', disabled: ro, onchange: ev => fijar({ lote: ev.target.value.trim() }, false) })));
      fila.append(h('div', { class: 'venc' },
        sem ? h('span', { class: `semaforo s-${sem}` }, sem === 'vencido' ? 'VENCIDO' : sem.toUpperCase()) : h('span', { class: 'tenue' }, 'No vence'),
        v.vence && h('span', { class: 'tenue' }, ` ${mesCO(v.vence)}`), v.lote && h('span', { class: 'tenue' }, ` · lote ${v.lote}`),
        !ro && h('button', { type: 'button', class: 'enlace', onclick: () => { editor.hidden = !editor.hidden; } }, 'Cambiar vencimiento/lote')),
        editor);
    }
    return fila;
  };

  const cabeceras = [];
  const pintarCabeceras = () => cabeceras.forEach(f => f());

  t.secciones.forEach((s, si) => {
    const cab = h('button', { type: 'button', class: 'comp-cabeza', 'aria-expanded': String(inv.abierta === si) });
    const cuerpoSec = h('div', { class: 'comp-cuerpo', hidden: inv.abierta !== si });
    const pintarCab = () => {
      const hechos = s.items.filter(it => completo(it, inv.items[it.id])).length;
      const nov = s.items.filter(it => esNovedad(it, inv.items[it.id])).length;
      cab.className = `comp-cabeza ${hechos === s.items.length ? 'completo' : hechos ? 'parcial' : ''}`;
      cab.replaceChildren(...[h('span', { class: 'comp-nombre' }, s.nombre),
        nov ? h('span', { class: 'chip-estado anulado' }, `${nov} nov.`) : null,
        h('span', { class: 'comp-cuenta' }, `${hechos}/${s.items.length}`), h('span', { class: 'chevron' }, inv.abierta === si ? '▴' : '▾')].filter(Boolean));
    };
    cabeceras.push(pintarCab);
    const pintarCuerpo = () => {
      cuerpoSec.replaceChildren(...[
        !ro && h('button', { type: 'button', class: 'boton chico secundario todo-bien', onclick: () => {
          s.items.forEach(it => { if (!inv.items[it.id]?.estado) inv.items[it.id] = { ...inv.items[it.id], estado: 'B', cantidad: it.cantidad }; });
          cambio(); pintarCuerpo(); pintarCabeceras(); pintarProgreso();
        } }, '✓ Todo bien en este compartimento (lo no marcado)'),
        ...s.items.map(filaItem)].filter(Boolean));
    };
    cab.addEventListener('click', () => {
      inv.abierta = inv.abierta === si ? -1 : si;
      cambio();
      lista.querySelectorAll('.comp-cuerpo').forEach((c, i) => { c.hidden = i !== inv.abierta; });
      if (inv.abierta === si) { pintarCuerpo(); cab.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      pintarCabeceras();
    });
    if (inv.abierta === si) pintarCuerpo();
    pintarCab();
    lista.append(h('section', { class: 'compartimento', id: `comp-${si}` }, cab, cuerpoSec));
  });
  pintarProgreso();

  const cuerpo = h('div', {}, unidad(inv), progreso, lista);
  const pie = h('div', { class: 'pie-navegacion' },
    h('a', { class: 'boton secundario', href: `#/inventarios/${inv.id}/datos` }, '‹ Datos'),
    h('span', { class: 'tenue', id: 'estado-guardado' }, ro ? 'Sólo lectura' : 'Se guarda solo'),
    h('a', { class: 'boton primario', href: `#/inventarios/${inv.id}/resumen` }, 'Resumen ›'));
  pantalla({ titulo: 'Revisión', subtitulo: `${inv.maquina.codigo} · ${inv.maquina.placa}`, atras: '#/inventarios', cuerpo, pie });
}

// ---- Paso 3: resumen, firma y cierre ----------------------------------------------------------

async function vistaResumen(inv) {
  const t = plantilla(inv.plantilla);
  const ro = inv.estado !== 'BORRADOR';
  const conocidos = t.usa_vencimiento ? await leerConocidos(t.id) : {};
  const r = contar(inv, t);
  const sinRevisar = inv.habilitada ? t.todos.filter(it => !completo(it, inv.items[it.id])) : [];
  const novedades = t.todos.filter(it => esNovedad(it, inv.items[it.id]));
  // Un inventario finalizado muestra lo que quedó congelado al cerrarlo (no los vencimientos de hoy).
  const fuente = inv.registroCongelado
    ? inv.registroCongelado.items.map(x => ({ it: { nombre: x.nombre, seccion: x.seccion }, vence: x.vence, lote: x.lote, sem: x.semaforo }))
    : (t.usa_vencimiento ? t.todos.map(it => ({ it, ...vencimientoDe(inv, it, conocidos) })).map(x => ({ ...x, sem: semaforo(x.vence, inv.fecha, t.semaforo) })) : []);
  const vencs = fuente.filter(x => ['vencido', 'rojo', 'amarillo'].includes(x.sem)).sort((a, b) => (a.vence || '').localeCompare(b.vence || ''));
  const obs = h('textarea', { rows: 3, disabled: ro, placeholder: 'Observaciones generales del relevo (opcional)', oninput: ev => { inv.observaciones = ev.target.value; cambio(); } });
  obs.value = inv.observaciones || '';
  const faltan = [];
  const relevo = faltantesRelevo(inv);
  if (relevo.length) faltan.push(`Datos del relevo (${relevo.join(', ')})`);
  if (sinRevisar.length) faltan.push(`${sinRevisar.length} elementos sin revisar o sin observación`);
  if (!inv.firmaRecibe?.png) faltan.push('Firma de quien recibe');

  const cuerpo = h('div', {},
    unidad(inv),
    h('section', { class: 'grupo recibo' }, h('h2', {}, 'Relevo'),
      h('dl', {},
        h('dt', {}, 'Recibe'), h('dd', {}, [inv.recibe?.rango, inv.recibe?.nombre].filter(Boolean).join(' ') || '—'),
        h('dt', {}, 'Entrega'), h('dd', {}, [inv.entrega?.rango, inv.entrega?.nombre].filter(Boolean).join(' ') || '—'),
        h('dt', {}, 'Compañía'), h('dd', {}, inv.compania || '—'),
        h('dt', {}, 'Habilitada'), h('dd', {}, inv.habilitada === null ? '—' : inv.habilitada ? 'Sí' : `No: ${inv.motivoNoHabilitada}`),
        inv.habilitada && [h('dt', {}, 'Revisados'), h('dd', {}, `${r.revisados} de ${r.total}`)],
        inv.fin && [h('dt', {}, 'Duración'), h('dd', {}, `${duracion(inv)} min`)])),
    inv.habilitada && h('section', { class: 'grupo' }, h('h2', {}, `Novedades (${novedades.length})`),
      novedades.length ? novedades.map(it => {
        const e = inv.items[it.id];
        return h('div', { class: 'novedad-fila' },
          h('span', { class: `estado e-${e.estado} activo` }, e.estado),
          h('div', {}, h('strong', {}, it.nombre), h('div', { class: 'tenue' }, `${it.seccion} · ${e.cantidad}/${it.cantidad}${e.obs ? ' · ' + e.obs : ''}`)));
      }) : h('p', { class: 'caja-ok' }, 'Sin novedades.')),
    vencs.length > 0 && h('section', { class: 'grupo' }, h('h2', {}, `Vencimientos para atender (${vencs.length})`),
      vencs.map(x => h('div', { class: 'novedad-fila' }, h('span', { class: `semaforo s-${x.sem}` }, x.sem === 'vencido' ? 'VENCIDO' : x.sem.toUpperCase()),
        h('div', {}, h('strong', {}, x.it.nombre), h('div', { class: 'tenue' }, `${x.it.seccion} · vence ${mesCO(x.vence)}${x.lote ? ' · lote ' + x.lote : ''}`))))),
    h('section', { class: 'grupo' }, h('h2', {}, 'Observaciones'), obs),
    h('section', { class: 'grupo' }, h('h2', {}, 'Firma de quien recibe'),
      inv.firmaRecibe?.png ? h('div', { class: 'firma-vista' }, h('img', { src: inv.firmaRecibe.png, alt: 'Firma' }),
        h('div', { class: 'firma-pie' }, `${inv.firmaRecibe.nombre} · ${fechaHoraCO(inv.firmaRecibe.en)} · ${inv.firmaRecibe.modo === 'pin' ? 'firma registrada + PIN' : 'firmó en pantalla'}`))
        : h('p', { class: 'tenue' }, 'Sin firmar.'),
      !ro && inv.recibe && h('button', { class: `boton ${inv.firmaRecibe?.png ? 'secundario' : 'primario'}`, type: 'button', onclick: async () => {
        const f = await firmaDePersona(inv.recibe, `Recibe la ${inv.maquina.codigo} (${inv.maquina.placa}) el ${fechaCO(inv.fecha)} con ${r.novedades} novedades.`);
        if (!f) return;
        inv.firmaRecibe = { ...f, en: ahoraISO(), nombre: inv.recibe.nombre };
        cambio(); await guardarLuego.ahora(); vistaResumen(inv);
      } }, inv.firmaRecibe?.png ? 'Volver a firmar' : `Firmar como ${inv.recibe.nombre}`)),
    !ro && (faltan.length
      ? h('div', { class: 'caja-error' }, 'Falta: ', faltan.join(' · '),
        relevo.length > 0 && h('div', {}, h('a', { href: `#/inventarios/${inv.id}/datos` }, 'Ir a los datos del relevo')),
        sinRevisar.length > 0 && h('div', {}, h('a', { href: `#/inventarios/${inv.id}/chequeo` }, 'Ir a la revisión')))
      : h('div', { class: 'caja-ok' }, '✓ Listo para finalizar.')),
    !ro && h('button', { class: 'boton primario grande', type: 'button', disabled: faltan.length > 0, onclick: () => finalizar(inv) }, 'Finalizar inventario'),
    ro && h('div', { class: 'botones-fila' },
      invPorEnviar(inv) && h('a', { class: 'boton primario', href: '#/enviar' }, 'Enviar por WhatsApp'),
      inv.habilitada && h('a', { class: 'boton secundario', href: `#/inventarios/${inv.id}/chequeo` }, 'Ver todos los elementos')),
    ro && h('p', { class: 'tenue' }, `Finalizado ${fechaHoraCO(inv.fin)} · ${inv.envio?.importadoEn ? 'recibido en el PC ' + fechaHoraCO(inv.envio.importadoEn) : inv.envio?.compartidoEn ? 'enviado ' + fechaHoraCO(inv.envio.compartidoEn) : 'por enviar'}`));
  const pie = !ro && inv.habilitada ? h('div', { class: 'pie-navegacion' },
    h('a', { class: 'boton secundario', href: `#/inventarios/${inv.id}/chequeo` }, '‹ Revisión'), h('span', {}), h('span', {})) : null;
  pantalla({ titulo: ro ? 'Inventario' : 'Resumen', subtitulo: `${inv.maquina.codigo} · ${fechaCO(inv.fecha)}`, atras: '#/inventarios', cuerpo, pie });
}

const duracion = inv => (inv.inicio && inv.fin ? Math.max(0, Math.round((new Date(inv.fin) - new Date(inv.inicio)) / 60000)) : null);

async function finalizar(inv) {
  if (!(await confirmar('Finalizar inventario', 'Después de finalizar no se puede editar. ¿Finalizar?', 'Finalizar'))) return;
  const t = plantilla(inv.plantilla);
  await guardarLuego.ahora();
  if (sucio) return aviso('No se pudieron guardar los últimos cambios: no se finaliza. Intente de nuevo.', 'error');
  // Se arma el registro desde lo GUARDADO y se congela completo: los reenvíos llevan exactamente lo mismo.
  const copia = await db.obtener('inventario', inv.id);
  if (copia.estado !== 'BORRADOR') return aviso('Este inventario ya estaba finalizado.', 'error');
  const t0 = t;
  if (faltantesRelevo(copia).length || (copia.habilitada && t0.todos.some(it => !completo(it, copia.items[it.id]))) || !copia.firmaRecibe?.png) {
    return aviso('Hay datos sin completar: revise el resumen.', 'error');
  }
  copia.fin = ahoraISO();
  if (!copia.inicio) copia.inicio = copia.fin;
  copia.estado = 'FINALIZADO';
  const reg = await registroInventario(copia);
  try {
    actual = await db.actualizar('inventario', inv.id, x => {
      if (x.estado !== 'BORRADOR' || x.actualizadoEn !== copia.actualizadoEn) throw new Error('El inventario cambió mientras se finalizaba. Intente de nuevo.');
      return { ...x, estado: 'FINALIZADO', fin: copia.fin, inicio: copia.inicio, registroCongelado: reg, huella: reg.huella };
    });
  } catch (e) { aviso(e.message, 'error'); return; }
  inv = actual;
  // Recordar vencimientos y lotes anotados para los próximos inventarios de esta máquina.
  if (t.usa_vencimiento) {
    const conocidos = await leerConocidos(t.id);
    let hubo = false;
    for (const [id, e] of Object.entries(inv.items)) {
      if (e.vence !== undefined || e.lote !== undefined) {
        conocidos[id] = { vence: e.vence !== undefined ? e.vence : conocidos[id]?.vence, lote: e.lote !== undefined ? e.lote : conocidos[id]?.lote };
        hubo = true;
      }
    }
    if (hubo) await db.guardarConfig(`vencimientos_${t.id}`, conocidos);
  }
  aviso('Inventario finalizado. Ya se puede enviar al PC.', 'ok');
  vistaResumen(inv);
}

// ---- Vencimientos (vista rápida) ---------------------------------------------------------------

async function vistaVencimientos(plantillaId) {
  const t = plantilla(plantillaId);
  if (!t) { location.hash = '#/inventarios'; return; }
  const conocidos = await leerConocidos(t.id);
  const hoy = fechaTurno();
  const filas = t.todos.map(it => ({ it, vence: conocidos[it.id]?.vence !== undefined ? conocidos[it.id].vence : it.vence, lote: conocidos[it.id]?.lote ?? it.lote ?? '' }))
    .map(x => ({ ...x, sem: semaforo(x.vence, hoy, t.semaforo) })).filter(x => x.sem)
    .sort((a, b) => a.vence.localeCompare(b.vence));
  const cuenta = s => filas.filter(x => x.sem === s).length;
  const cuerpo = h('div', {},
    h('div', { class: 'resumen-semaforo' }, ['vencido', 'rojo', 'amarillo', 'verde'].map(s =>
      h('div', { class: `semaforo s-${s} grande` }, h('b', {}, cuenta(s)), h('span', {}, s === 'vencido' ? 'vencidos' : s)))),
    h('p', { class: 'ayuda' }, `Rojo: menos de ${t.semaforo.rojo_dias} días · Amarillo: menos de ${t.semaforo.amarillo_dias} días. Se actualiza con cada inventario finalizado en este celular.`),
    filas.filter(x => x.sem !== 'verde').map(x => h('div', { class: 'novedad-fila' },
      h('span', { class: `semaforo s-${x.sem}` }, x.sem === 'vencido' ? 'VENCIDO' : x.sem.toUpperCase()),
      h('div', {}, h('strong', {}, x.it.nombre), h('div', { class: 'tenue' }, `${x.it.seccion} · vence ${mesCO(x.vence)}${x.lote ? ' · lote ' + x.lote : ''}`)))));
  pantalla({ titulo: 'Vencimientos', subtitulo: `${t.maquina.codigo} · ${t.maquina.placa}`, atras: '#/inventarios', cuerpo });
}

// ---- Exportación -------------------------------------------------------------------------------

/** Registro de inventario en el formato del PC (docs/FORMATO_EXPORTACION.md §2.3). */
export async function registroInventario(inv) {
  if (inv.registroCongelado) return inv.registroCongelado;
  const t = plantilla(inv.plantilla);
  const conocidos = t.usa_vencimiento ? await leerConocidos(t.id) : {};
  const items = (inv.itemsExportados || (inv.habilitada ? t.todos.map(it => {
    const e = inv.items[it.id] || {};
    const v = t.usa_vencimiento ? vencimientoDe(inv, it, conocidos) : { vence: null, lote: '' };
    return {
      id: it.id, seccion: it.seccion, nombre: it.nombre, cantidad_esperada: it.cantidad,
      estado: e.estado || '', cantidad: e.cantidad ?? it.cantidad, obs: (e.obs || '').trim(),
      vence: v.vence ?? null, lote: v.lote || '', semaforo: t.usa_vencimiento ? semaforo(v.vence, inv.fecha, t.semaforo) : null,
    };
  }) : []));
  const r = contar(inv, t);
  const sem = s => items.filter(x => x.semaforo === s).length;
  return conHuella({
    tipo: 'inventario', id: inv.id, plantilla: inv.plantilla, plantilla_version: inv.plantillaVersion, maquina: inv.maquina,
    fecha: inv.fecha, compania: inv.compania || '', recibe: inv.recibe, entrega: inv.entrega,
    habilitada: !!inv.habilitada, motivo_no_habilitada: inv.motivoNoHabilitada || '', observaciones: (inv.observaciones || '').trim(),
    inicio: inv.inicio, fin: inv.fin, duracion_min: duracion(inv), creado_por: inv.creadoPor, dispositivo: inv.dispositivo,
    referencia: inv.referencia,
    items,
    resumen: { total: inv.habilitada ? r.total : 0, revisados: inv.habilitada ? r.revisados : 0, novedades: r.novedades, faltan: r.faltan,
      malos: r.malos, regulares: r.regulares, vencidos: sem('vencido'), rojos: sem('rojo'), amarillos: sem('amarillo') },
    firma_recibe: inv.firmaRecibe,
  });
}
