// Esquema del formulario y reglas del APH: valores, visibilidad, obligatorios, valores por defecto, huellas.
import { hoyISO, ahoraHM, ahoraISO, calcularEdad, jsonCanonico, sha256, uuid } from './util.js';

let ESQ = null;
const CAMPOS = new Map();          // 'seccion.campo' -> definición
export const DEPENDENCIAS = new Set(); // rutas que, al cambiar, obligan a repintar la sección

export async function cargarEsquema() {
  const r = await fetch('esquema_aph.json', { cache: 'no-cache' }).catch(() => fetch('esquema_aph.json'));
  ESQ = await r.json();
  CAMPOS.clear();
  for (const s of ESQ.secciones) {
    for (const c of s.campos) {
      CAMPOS.set(`${s.id}.${c.id}`, { ...c, seccion: s.id });
      if (c.mostrarSi) DEPENDENCIAS.add(c.mostrarSi.campo);
      if (c.obligatorioSi) DEPENDENCIAS.add(c.obligatorioSi.campo);
    }
  }
  ['paciente.fecha_nacimiento', 'servicio.fecha', 'servicio.conductor', 'servicio.auxiliar', 'servicio.medico',
    'autorizacion.firmante'].forEach(d => DEPENDENCIAS.add(d));
  return ESQ;
}

export const esquema = () => ESQ;
export const seccion = id => ESQ.secciones.find(s => s.id === id);
export const campo = ruta => CAMPOS.get(ruta);

export function valor(aph, ruta) {
  const [s, c] = ruta.split('.');
  return aph.datos?.[s]?.[c];
}

export function fijar(aph, ruta, v) {
  const [s, c] = ruta.split('.');
  aph.datos[s] = aph.datos[s] || {};
  aph.datos[s][c] = v;
}

function cumple(aph, m) {
  const v = valor(aph, m.campo);
  if ('igual' in m) return v === m.igual;
  if ('distinto' in m) return v !== m.distinto;
  return true;
}

export const visible = (aph, def) => !def.mostrarSi || cumple(aph, def.mostrarSi);

/** Obligatorio, teniendo en cuenta "obligatorioSi" (p. ej. destino sólo si hubo traslado). */
export const esObligatorio = (aph, def) => !!def.obligatorio && (!def.obligatorioSi || cumple(aph, def.obligatorioSi));

export const nombrePaciente = aph => {
  const p = aph.datos.paciente || {};
  return [p.nombres, p.primer_apellido, p.segundo_apellido].filter(Boolean).join(' ').trim();
};

/** Número que se muestra: el consecutivo de la libreta (escrito a mano) o, si falta, la referencia del celular. */
export const consecutivoDe = aph => String(aph?.datos?.servicio?.consecutivo ?? '').trim();
export const numeroAPH = aph => consecutivoDe(aph) ? `No. ${consecutivoDe(aph)}` : `Ref. ${aph.referencia}`;

/** Tripulación del APH (conductor, auxiliar, médico) sin repetidos. */
export function tripulacion(aph) {
  const s = aph.datos.servicio || {};
  const vistos = new Set();
  return [['conductor', s.conductor], ['auxiliar', s.auxiliar], ['medico', s.medico]]
    .filter(([, p]) => p && p.id && !vistos.has(p.id) && vistos.add(p.id))
    .map(([rol, p]) => ({ rol, ...p }));
}

const filaLlena = (fila, columnas) =>
  columnas.some(col => !['hora', 'fecha'].includes(col.tipo) && fila[col.id] !== undefined && fila[col.id] !== '');

/** Indica si el valor de un campo está vacío según su tipo. */
export function vacio(aph, def, v) {
  switch (def.tipo) {
    case 'tabla': return !Array.isArray(v) || !v.some(f => filaLlena(f, def.columnas));
    case 'multiopcion': return !Array.isArray(v) || v.length === 0;
    case 'firma': return !v || !v.png;
    case 'persona': return !v || !v.nombre;
    case 'medico': return !v || !v.nombre || !v.firma || !v.firma.png;
    case 'sistemas': return !v || def.items.some(i => !v[i.id] || !v[i.id].estado);
    case 'escala': return !v || def.preguntas.some(p => !v[p.id]);
    case 'firmasTripulacion': return firmasPendientes(aph).length > 0 || tripulacion(aph).length === 0;
    case 'info': return false;
    default: return v === undefined || v === null || String(v).trim() === '';
  }
}

export function firmasPendientes(aph) {
  const f = valor(aph, 'firmas.tripulacion') || {};
  return tripulacion(aph).filter(p => !f[p.id] || !f[p.id].png);
}

/** Texto que no cumple el patrón del campo (p. ej. consecutivo con letras). */
function invalido(def, v) {
  return !!def.patron && v !== undefined && v !== null && String(v).trim() !== '' && !new RegExp(def.patron).test(String(v).trim());
}

export function faltantesSeccion(aph, sec) {
  return sec.campos.filter(c => visible(aph, c) && (
    (esObligatorio(aph, c) && vacio(aph, c, valor(aph, `${sec.id}.${c.id}`))) || invalido(c, valor(aph, `${sec.id}.${c.id}`))));
}

export function estadoSecciones(aph) {
  return ESQ.secciones.map(sec => {
    const oblig = sec.campos.filter(c => esObligatorio(aph, c) && visible(aph, c));
    const faltan = faltantesSeccion(aph, sec);
    const tocada = !!aph.secciones?.[sec.id];
    return { sec, total: oblig.length, faltan, tocada, completa: faltan.length === 0 };
  });
}

export function porcentaje(aph) {
  const est = estadoSecciones(aph);
  const total = est.reduce((a, e) => a + e.total, 0);
  const faltan = est.reduce((a, e) => a + e.faltan.length, 0);
  return total ? Math.round(100 * (total - faltan) / total) : 0;
}

/** Valor por defecto de un campo o columna. ctx: { ambulancia, persona } */
export function resolverDefecto(aph, def, ctx) {
  const d = def.defecto;
  if (d === undefined) return undefined;
  if (d === 'hoy') return hoyISO();
  if (d === 'ahora') return ahoraHM();
  if (d === '@ambulancia') return ctx.ambulancia || undefined;
  if (d === '@persona') return ctx.persona ? { ...ctx.persona } : undefined;
  if (typeof d === 'string' && d.startsWith('=')) {
    const v = valor(aph, d.slice(1));
    return v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
  }
  return d;
}

/**
 * Aplica los valores por defecto de una sección una sola vez (si se borran, no vuelven).
 * soloFijos: sólo los valores literales (p. ej. "Pendiente", "TAB"), sin copiar de otros campos y sin
 * marcar la sección; se usa al crear el APH para que no falten valores de secciones aún no abiertas.
 */
export function aplicarDefectos(aph, sec, ctx, { soloFijos = false } = {}) {
  aph.defectos = aph.defectos || {};
  if (aph.defectos[sec.id]) return false;
  let cambio = false;
  for (const c of sec.campos) {
    const ruta = `${sec.id}.${c.id}`;
    if (valor(aph, ruta) !== undefined) continue;
    if (soloFijos && (typeof c.defecto !== 'string' || /^[=@]/.test(c.defecto) || ['hoy', 'ahora'].includes(c.defecto))) continue;
    let v = resolverDefecto(aph, c, ctx);
    if (c.tipo === 'tabla' && v === undefined && c.filasMin > 0 && !soloFijos) v = [filaNueva(aph, c)];
    if (v !== undefined && v !== '') { fijar(aph, ruta, v); cambio = true; }
  }
  if (!soloFijos) aph.defectos[sec.id] = true;
  return cambio;
}

export function filaNueva(aph, defTabla) {
  const fila = {};
  for (const col of defTabla.columnas) {
    const v = resolverDefecto(aph, col, {});
    if (v !== undefined) fila[col.id] = v;
  }
  return fila;
}

/** Cálculos que dependen de otros campos. Devuelve true si cambió algo. */
export function recalcular(aph) {
  const e = calcularEdad(valor(aph, 'paciente.fecha_nacimiento'), valor(aph, 'servicio.fecha'));
  if (e && (valor(aph, 'paciente.edad') !== e.valor || valor(aph, 'paciente.edad_unidad') !== e.unidad)) {
    fijar(aph, 'paciente.edad', e.valor);
    fijar(aph, 'paciente.edad_unidad', e.unidad);
    return true;
  }
  return false;
}

export function nuevoAPH({ referencia, dispositivo, persona, ambulancia }) {
  const aph = {
    id: uuid(),
    referencia,
    estado: 'BORRADOR',             // BORRADOR -> FINALIZADO (bloqueado) | ANULADO
    esquemaVersion: ESQ.version,
    dispositivo,
    creadoPor: persona ? { id: persona.id, nombre: persona.nombre } : null,
    creadoEn: ahoraISO(),
    actualizadoEn: ahoraISO(),
    datos: {},
    secciones: {},     // primera y última edición de cada sección (hora del hecho vs. hora de digitación)
    cambios: [],       // cambios hechos después de una firma
    eventos: [{ en: ahoraISO(), evento: 'creado', por: persona?.nombre || null }],
    aclaraciones: [],
    envio: { compartidoEn: null, importadoEn: null, lotes: [] },
  };
  aplicarDefectos(aph, seccion('servicio'), { ambulancia, persona });
  for (const s of ESQ.secciones) aplicarDefectos(aph, s, {}, { soloFijos: true });
  return aph;
}

// ---- Huellas de contenido para las firmas -------------------------------------------------

const TIPOS_FIRMA = new Set(['firma', 'medico', 'firmasTripulacion']);

/** Datos sin las firmas (las firmas no se firman a sí mismas). */
function datosSinFirmas(aph, secciones) {
  const out = {};
  for (const s of ESQ.secciones) {
    if (secciones && !secciones.includes(s.id)) continue;
    const d = aph.datos[s.id];
    if (!d) continue;
    out[s.id] = {};
    for (const [k, v] of Object.entries(d)) {
      const def = campo(`${s.id}.${k}`);
      if (def && TIPOS_FIRMA.has(def.tipo)) continue;
      out[s.id][k] = v;
    }
  }
  return out;
}

/** Secciones que cubre una firma: las de fase 1 si la firma es de fase 1; todo si es de fase 2. */
export function seccionesCubiertas(rutaFirma) {
  const sec = seccion(rutaFirma.split('.')[0]);
  return sec.fase === 1 ? ESQ.secciones.filter(s => s.fase === 1).map(s => s.id) : ESQ.secciones.map(s => s.id);
}

export function huellaContenido(aph, rutaFirma) {
  return sha256(jsonCanonico(datosSinFirmas(aph, seccionesCubiertas(rutaFirma))));
}

/** Huella de todo el contenido (se congela al finalizar y viaja al servidor). */
export function huellaTotal(aph) {
  return sha256(jsonCanonico(aph.datos));
}

/** Firmas presentes y las secciones que cubren (para registrar cambios posteriores). */
export function firmasVigentes(aph) {
  const out = [];
  for (const [ruta, def] of CAMPOS) {
    if (!TIPOS_FIRMA.has(def.tipo)) continue;
    const v = valor(aph, ruta);
    if (!v) continue;
    const hay = def.tipo === 'firma' ? !!v.png : def.tipo === 'medico' ? !!v.firma?.png : Object.keys(v).length > 0;
    if (hay) out.push({ ruta, cubre: seccionesCubiertas(ruta) });
  }
  return out;
}

export const editable = aph => aph.estado === 'BORRADOR';
