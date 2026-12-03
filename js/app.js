// SIGEB APH - aplicación principal: rutas, APH, catálogos y configuración.
// Sin nube: los registros se envían al PC por WhatsApp (envio.js). Inventarios en inventario.js.
import { h, uuid, ahoraISO, ahoraHM, fechaCO, fechaHoraCO, debounce, descargar } from './util.js';
import * as db from './db.js';
import * as M from './modelo.js';
import * as C from './catalogos.js';
import { ajustes, leerAjustes, personaActual, pantalla, pintarIndicador, aphPorEnviar, sinAcuse } from './nucleo.js';
import { pintarSeccion, textoLegal } from './campos.js';
import { aviso, modal, confirmar, pedirTexto, pedirPin, capturarFirma } from './ui.js';
import { vistaImprimir } from './imprimir.js';
import { generarFrase, fraseValida } from './exportar.js';
import * as INV from './inventario.js';
import * as ENV from './envio.js';
import { entregarArchivo, esIOS, enPantallaInicio } from './plataforma.js';

const VERSION_APP = '0.2.3';
let actual = null;                 // APH abierto
let sucio = false;                 // hay cambios del APH abierto sin guardar
let repintarActual = () => {};
const cambiosEnCurso = new Map();  // ruta -> valor antes de empezar a escribir

// ---------------------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------------------
async function iniciar() {
  try {
    await M.cargarEsquema();
    await C.cargar();
    await leerAjustes();
    await migrarEstados();
    await INV.cargarPlantillas();
    window.addEventListener('hashchange', enrutar);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { guardarLuego.ahora(); INV.guardarYa(); } });
    // Pedir almacenamiento persistente; si el navegador no lo tiene o lo niega (iPhone), la app sigue igual.
    try {
      const persistente = navigator.storage?.persist ? (await navigator.storage.persisted() || await navigator.storage.persist()) : null;
      await db.guardarConfig('almacenamiento_persistente', persistente);
    } catch (e) { console.warn('storage.persist', e); }
    registrarServiceWorker();
    enrutar();
  } catch (e) {
    console.error(e);
    document.getElementById('app').replaceChildren(h('div', { class: 'error-fatal' }, h('h2', {}, 'No se pudo abrir la app'), h('p', {}, e.message)));
  }
}

/** APH creados con la versión con nube (LISTO/SUBIDO) pasan a FINALIZADO. */
async function migrarEstados() {
  for (const a of await db.todos('aph')) {
    if (!['LISTO', 'SUBIDO'].includes(a.estado) && a.envio && 'compartidoEn' in a.envio) continue;
    await db.actualizar('aph', a.id, x => {
      if (['LISTO', 'SUBIDO'].includes(x.estado)) x.estado = 'FINALIZADO';
      if (!x.envio || !('compartidoEn' in x.envio)) x.envio = { compartidoEn: null, importadoEn: null, lotes: [] };
      (x.aclaraciones || []).forEach(c => { if (!('compartidoEn' in c)) { c.compartidoEn = null; c.importadoEn = null; } });
      return x;
    });
  }
}

const ctxDefectos = () => ({ ambulancia: ajustes.ambulancia, persona: personaActual() });

function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then(reg => {
    const ofrecer = sw => {
      const barra = h('div', { class: 'barra-version' }, 'Hay una versión nueva de la app.',
        h('button', { class: 'boton chico primario', onclick: async () => {
          await guardarLuego.ahora();
          await INV.guardarYa();
          if (sucio) { aviso('No se pudo guardar el APH abierto; no se actualiza todavía.', 'error'); return; }
          pidioActualizar = true;
          sw.postMessage('actualizar');
        } }, 'Actualizar'));
      document.body.append(barra);
    };
    if (reg.waiting && navigator.serviceWorker.controller) ofrecer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nuevo = reg.installing;
      nuevo?.addEventListener('statechange', () => {
        if (nuevo.state === 'installed' && navigator.serviceWorker.controller) ofrecer(nuevo);
      });
    });
  }).catch(e => console.warn('Service worker:', e));
  // Sólo se recarga cuando el usuario tocó "Actualizar". En la primera instalación el service worker también toma
  // el control (clients.claim) y una recarga ahí borraría lo que se está escribiendo.
  let recargando = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (pidioActualizar && !recargando) { recargando = true; location.reload(); }
  });
}
let pidioActualizar = false;

// ---------------------------------------------------------------------------------------
// Rutas
// ---------------------------------------------------------------------------------------
async function enrutar() {
  await guardarLuego.ahora();
  await INV.guardarYa();
  const partes = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (!ajustes.dispositivo && partes[0] !== 'config') { location.hash = '#/config'; return; }
  window.scrollTo(0, 0);
  try {
    if (!partes.length) return vistaInicio();
    if (partes[0] === 'aph') {
      const aph = await cargarAPH(partes[1]);
      if (!aph) { aviso('No se encontró el APH', 'error'); location.hash = '#/'; return; }
      if (!partes[2]) return vistaAPH(aph);
      if (partes[2] === 'revisar') return vistaRevisar(aph);
      if (partes[2] === 'imprimir') return pantalla({ titulo: M.numeroAPH(aph), atras: `#/aph/${aph.id}`, cuerpo: vistaImprimir(aph), clase: 'modo-imprimir' });
      return vistaSeccion(aph, partes[2]);
    }
    actual = null;
    if (partes[0] === 'inventarios') return INV.enrutar(partes.slice(1));
    if (partes[0] === 'enviar') return ENV.vistaEnviar();
    if (partes[0] === 'catalogos') return partes[2] ? vistaItem(partes[1], partes[2]) : vistaCatalogos(partes[1] || 'personal');
    if (partes[0] === 'config') return vistaConfig();
    location.hash = '#/';
  } catch (e) {
    console.error(e);
    aviso(e.message, 'error');
  }
}

async function cargarAPH(id) {
  // Siempre se relee de la base, salvo que haya cambios sin guardar porque falló el guardado: ésos no se pierden.
  if (actual && actual.id === id && sucio) return actual;
  if (!actual || actual.id !== id) cambiosEnCurso.clear();
  actual = await db.obtener('aph', id);
  return actual;
}

// ---------------------------------------------------------------------------------------
// Inicio: lista de APH
// ---------------------------------------------------------------------------------------
async function vistaInicio() {
  actual = null;
  const todos = (await db.todos('aph')).sort((a, b) => (b.creadoEn || '').localeCompare(a.creadoEn || ''));
  const grupos = [
    ['En curso', todos.filter(a => a.estado === 'BORRADOR')],
    ['Finalizados · por enviar', todos.filter(aphPorEnviar)],
    ['Enviados · esperando acuse del PC', todos.filter(a => a.estado !== 'BORRADOR' && sinAcuse(a))],
    ['Recibidos en el PC', todos.filter(a => a.estado === 'FINALIZADO' && a.envio?.importadoEn).slice(0, 40)],
    ['Anulados', todos.filter(a => a.estado === 'ANULADO' && a.envio?.importadoEn).slice(0, 20)],
  ];
  const persona = personaActual();
  const cuerpo = h('div', {},
    h('div', { class: 'quien' }, 'Diligencia: ',
      h('a', { href: '#/config' }, persona ? persona.nombre : 'elegir quién diligencia')),
    h('button', { class: 'boton primario grande', type: 'button', onclick: crearAPH }, '+ Nuevo APH'),
    grupos.map(([titulo, lista]) => lista.length ? h('section', { class: 'grupo' },
      h('h2', {}, titulo, h('span', { class: 'contador' }, lista.length)),
      lista.map(tarjetaAPH)) : null),
    !todos.length && h('p', { class: 'vacio' }, 'Todavía no hay APH en este celular.'),
    h('nav', { class: 'menu-inferior' },
      h('a', { href: '#/catalogos/personal' }, 'Catálogos'),
      h('a', { href: '#/config' }, 'Configuración')));
  pantalla({ titulo: 'APH Bomberos Pitalito', subtitulo: ajustes.dispositivo?.nombre, cuerpo, pestana: 'aph' });
}

function tarjetaAPH(aph) {
  const p = M.porcentaje(aph);
  const s = aph.datos.servicio || {};
  return h('a', { class: `tarjeta-aph estado-${claseEstado(aph)}`, href: `#/aph/${aph.id}` },
    h('div', { class: 'tarjeta-fila' },
      h('strong', { class: 'numero' }, M.numeroAPH(aph)),
      chipEstado(aph)),
    h('div', { class: 'tarjeta-nombre' }, M.nombrePaciente(aph) || '(sin nombre)'),
    h('div', { class: 'tenue' }, [fechaCO(s.fecha), s.hora_despacho, s.destino].filter(Boolean).join(' · ')),
    aph.estado === 'BORRADOR' && h('div', { class: 'progreso' }, h('div', { style: `width:${p}%` })));
}

const claseEstado = aph => (aph.estado === 'BORRADOR' ? 'borrador' : aph.estado === 'ANULADO' ? 'anulado'
  : aph.envio?.importadoEn ? 'subido' : 'listo');

export function chipEstado(reg) {
  let t, c;
  if (reg.estado === 'BORRADOR') { t = 'Borrador'; c = 'borrador'; }
  else if (reg.estado === 'ANULADO' && !reg.envio?.compartidoEn) { t = 'Anulado · por enviar'; c = 'anulado'; }
  else if (reg.estado === 'ANULADO') { t = 'Anulado'; c = 'anulado'; }
  else if (reg.envio?.importadoEn) { t = 'En el PC'; c = 'subido'; }
  else if (reg.envio?.compartidoEn) { t = 'Enviado'; c = 'listo'; }
  else { t = 'Por enviar'; c = 'listo'; }
  return h('span', { class: `chip-estado ${c}` }, t);
}

async function siguienteReferencia() {
  const c = await db.actualizar('config', 'contador_referencia', o => ({ clave: 'contador_referencia', valor: (o?.valor || 0) + 1 }));
  return `${ajustes.dispositivo.codigo}-${String(c.valor).padStart(4, '0')}`;
}

let creando = false;
async function crearAPH() {
  if (creando) return;   // evita dos APH por un doble toque
  creando = true;
  try { await crearAPHAhora(); } finally { creando = false; }
}

async function crearAPHAhora() {
  if (!personaActual()) {
    aviso('Primero elija quién diligencia (Configuración)', 'error');
    location.hash = '#/config';
    return;
  }
  const aph = M.nuevoAPH({
    referencia: await siguienteReferencia(),
    dispositivo: { id: ajustes.dispositivo.id, nombre: ajustes.dispositivo.nombre, codigo: ajustes.dispositivo.codigo },
    persona: personaActual(), ambulancia: ajustes.ambulancia,
  });
  await db.guardar('aph', aph);
  actual = aph;
  location.hash = `#/aph/${aph.id}/servicio`;
}

// ---------------------------------------------------------------------------------------
// Resumen de un APH
// ---------------------------------------------------------------------------------------
function vistaAPH(aph) {
  const est = M.estadoSecciones(aph);
  const s = aph.datos.servicio || {};
  const filaSeccion = e => h('a', { class: `fila-seccion ${e.completa ? 'completa' : e.tocada ? 'incompleta' : ''}`, href: `#/aph/${aph.id}/${e.sec.id}` },
    h('span', { class: 'icono' }, e.completa ? '✓' : e.tocada ? '•' : '○'),
    h('span', { class: 'fila-titulo' }, e.sec.titulo),
    h('span', { class: 'tenue' }, e.completa ? (e.total ? 'completa' : '') : `faltan ${e.faltan.length}`));
  const cuerpo = h('div', {},
    h('div', { class: 'cabeza-aph' },
      h('div', { class: 'tarjeta-fila' }, h('strong', { class: 'numero grande' }, M.numeroAPH(aph)), chipEstado(aph)),
      h('div', { class: 'tarjeta-nombre' }, M.nombrePaciente(aph) || '(sin nombre)'),
      h('div', { class: 'tenue' }, [fechaCO(s.fecha), s.hora_despacho && `despacho ${s.hora_despacho}`, s.destino].filter(Boolean).join(' · ')),
      !M.consecutivoDe(aph) && aph.estado === 'BORRADOR' && h('div', { class: 'nota' }, 'Falta escribir el No. de APH de la libreta (sección Servicio).'),
      aph.estado === 'BORRADOR' && h('div', { class: 'progreso' }, h('div', { style: `width:${M.porcentaje(aph)}%` }))),
    M.esquema().fases.map(f => h('section', { class: 'grupo' },
      h('h2', {}, `Fase ${f.id}: ${f.titulo}`), h('p', { class: 'ayuda' }, f.ayuda),
      est.filter(e => e.sec.fase === f.id).map(filaSeccion))),
    h('div', { class: 'acciones' },
      aph.estado === 'BORRADOR' && h('a', { class: 'boton primario grande', href: `#/aph/${aph.id}/revisar` }, 'Revisar y finalizar'),
      aphPorEnviar(aph) && h('a', { class: 'boton primario grande', href: '#/enviar' }, 'Enviar por WhatsApp'),
      aph.estado !== 'BORRADOR' && h('a', { class: 'boton secundario', href: `#/aph/${aph.id}/revisar` }, 'Envío y aclaraciones'),
      h('a', { class: 'boton secundario', href: `#/aph/${aph.id}/imprimir` }, 'Ver formato / PDF'),
      puedeAnular(aph) && h('button', { class: 'boton peligro', type: 'button', onclick: () => anular(aph) }, 'Anular este APH')));
  pantalla({ titulo: M.numeroAPH(aph), subtitulo: M.nombrePaciente(aph), atras: '#/', cuerpo });
}

/** Se anula un borrador o un finalizado que todavía no se envió (después, sólo aclaraciones). */
const puedeAnular = aph => aph.estado === 'BORRADOR' || (aph.estado === 'FINALIZADO' && !aph.envio?.compartidoEn);

async function anular(aph) {
  const motivo = await pedirTexto('Anular APH', `¿Por qué se anula ${M.numeroAPH(aph)}? (queda registrado y se envía así al PC)`, { multilinea: true });
  if (!motivo) return;
  if (!(await confirmar('Anular APH', 'Un APH anulado no se puede volver a abrir. ¿Continuar?', 'Anular', 'Cancelar', 'peligro'))) return;
  await guardarLuego.ahora();
  if (sucio) return aviso('No se pudieron guardar los últimos cambios: no se anula. Intente de nuevo.', 'error');
  const copia = await db.obtener('aph', aph.id);
  const huella = await M.huellaTotal(copia);
  try {
    await db.actualizar('aph', aph.id, a => {
      if (!puedeAnular(a) || a.actualizadoEn !== copia.actualizadoEn) throw new Error('El APH cambió de estado (quizá ya se envió). Revise e intente de nuevo.');
      a.estado = 'ANULADO';
      a.anuladoEn = ahoraISO();
      a.motivoAnulacion = motivo;
      a.huella = huella;
      a.eventos.push({ en: a.anuladoEn, evento: 'anulado', por: personaActual()?.nombre, detalle: { motivo } });
      return a;
    });
  } catch (e) { aviso(e.message, 'error'); enrutar(); return; }
  aviso('APH anulado. Queda en "Enviar" para que el PC lo registre.');
  location.hash = '#/';
}

// ---------------------------------------------------------------------------------------
// Edición de una sección
// ---------------------------------------------------------------------------------------
const guardarLuego = debounce(async () => {
  if (!actual || !sucio) return;   // sólo se escribe si hubo cambios: nunca se pisa una versión más nueva
  const aph = actual;
  sucio = false;
  aph.actualizadoEn = ahoraISO();
  marcarGuardado('Guardando…');
  try {
    await db.guardar('aph', aph);
    marcarGuardado(`Guardado ${fechaHoraCO(aph.actualizadoEn).slice(-5)}`);
  } catch (e) {
    sucio = true;
    marcarGuardado('¡No se pudo guardar!', true);
    aviso('No se pudo guardar: ' + e.message, 'error');
  }
}, 400);

function marcarGuardado(texto, error = false) {
  const el = document.getElementById('estado-guardado');
  if (el) { el.textContent = texto; el.classList.toggle('texto-error', error); }
}

const TIPOS_REPINTAR = new Set(['opcion', 'sino', 'multiopcion', 'persona', 'sistemas', 'escala']);

function registrarCambio(aph, ruta, antes, despues, confirmado) {
  if (!cambiosEnCurso.has(ruta)) cambiosEnCurso.set(ruta, antes === undefined ? null : JSON.parse(JSON.stringify(antes ?? null)));
  if (!confirmado) return;
  const inicial = cambiosEnCurso.get(ruta);
  cambiosEnCurso.delete(ruta);
  const def = M.campo(ruta);
  if (!def || ['firma', 'medico', 'firmasTripulacion'].includes(def.tipo)) return;
  if (JSON.stringify(inicial) === JSON.stringify(despues ?? null)) return;
  const seccionId = ruta.split('.')[0];
  const firmas = M.firmasVigentes(aph).filter(f => f.cubre.includes(seccionId));
  if (!firmas.length) return;
  aph.cambios.push({ en: ahoraISO(), por: personaActual()?.nombre || null, campo: ruta, antes: inicial, despues,
    firmas: firmas.map(f => f.ruta) });
}

function efectos(aph, ruta) {
  let repintar = false;
  if (ruta === 'paciente.fecha_nacimiento' || ruta === 'servicio.fecha') repintar = M.recalcular(aph) || repintar;
  if (ruta === 'autorizacion.firmante') {
    const a = aph.datos.autorizacion || {};
    const quien = a.firmante;
    if (quien === 'Paciente') {
      if (!a.nombre) M.fijar(aph, 'autorizacion.nombre', M.nombrePaciente(aph));
      if (!a.documento && aph.datos.paciente?.documento) M.fijar(aph, 'autorizacion.documento', aph.datos.paciente.documento);
    } else if (quien === 'Acompañante' && !a.nombre && aph.datos.paciente?.acompanante) {
      M.fijar(aph, 'autorizacion.nombre', aph.datos.paciente.acompanante);
    }
    repintar = true;
  }
  return repintar;
}

function marcarSeccion(aph, seccionId) {
  const ahora = ahoraISO();
  aph.secciones[seccionId] = aph.secciones[seccionId] || { primera: ahora };
  aph.secciones[seccionId].ultima = ahora;
}

function ctxEdicion(aph) {
  return {
    aph,
    soloLectura: !M.editable(aph),
    repintar: () => repintarActual(),
    fijar: (ruta, valor, { confirmado }) => {
      if (!M.editable(aph)) return;
      const antes = M.valor(aph, ruta);
      registrarCambio(aph, ruta, antes, valor, confirmado);
      M.fijar(aph, ruta, valor);
      const extra = efectos(aph, ruta);
      marcarSeccion(aph, ruta.split('.')[0]);
      sucio = true;
      guardarLuego();
      if (confirmado) guardarLuego.ahora();
      const def = M.campo(ruta);
      if (confirmado && (extra || TIPOS_REPINTAR.has(def?.tipo) || M.DEPENDENCIAS.has(ruta))) repintarActual();
      else actualizarFaltantes(aph);
    },
    firmar: (ruta, f) => aplicarFirma(aph, ruta, f),
    firmarMedico: modo => firmarMedico(aph, modo),
    firmarTripulante: p => firmarTripulante(aph, p),
  };
}

function actualizarFaltantes(aph) {
  const secId = location.hash.split('/')[3];
  const sec = secId && M.seccion(secId);
  if (!sec) return;
  const faltan = new Set(M.faltantesSeccion(aph, sec).map(c => `${sec.id}.${c.id}`));
  document.querySelectorAll('.campo[data-ruta]').forEach(el => el.classList.toggle('falta', faltan.has(el.dataset.ruta)));
  document.querySelectorAll('.texto-legal[data-texto]').forEach(el => { el.textContent = textoLegal(el.dataset.texto, aph); });
}

function vistaSeccion(aph, secId) {
  const sec = M.seccion(secId);
  if (!sec) { location.hash = `#/aph/${aph.id}`; return; }
  if (M.editable(aph) && M.aplicarDefectos(aph, sec, ctxDefectos())) {
    M.recalcular(aph);
    sucio = true;
    guardarLuego.ahora();
  }
  const lista = M.esquema().secciones;
  const i = lista.indexOf(sec);
  const anterior = lista[i - 1], siguiente = lista[i + 1];
  const contenedor = h('div', { class: 'seccion-campos' });
  const pintar = () => {
    const foco = document.activeElement?.id;
    contenedor.replaceChildren(pintarSeccion(sec, ctxEdicion(aph)));
    if (foco) document.getElementById(foco)?.focus({ preventScroll: true });
  };
  repintarActual = pintar;
  pintar();
  const cuerpo = h('div', {},
    h('div', { class: 'aph-activo' }, h('strong', {}, M.numeroAPH(aph)), ' · ', M.nombrePaciente(aph) || '(sin nombre)',
      !M.editable(aph) && h('span', { class: 'chip-estado' }, 'Sólo lectura')),
    h('div', { class: 'titulo-seccion' }, h('span', { class: 'fase' }, `Fase ${sec.fase} · Hoja ${sec.hoja}`), h('h1', {}, sec.titulo)),
    contenedor);
  const pie = h('div', { class: 'pie-navegacion' },
    anterior ? h('a', { class: 'boton secundario', href: `#/aph/${aph.id}/${anterior.id}` }, '‹ Anterior') : h('a', { class: 'boton secundario', href: `#/aph/${aph.id}` }, 'Resumen'),
    h('span', { id: 'estado-guardado', class: 'tenue' }, M.editable(aph) ? 'Se guarda solo' : ''),
    siguiente ? h('a', { class: 'boton primario', href: `#/aph/${aph.id}/${siguiente.id}` }, 'Siguiente ›')
      : h('a', { class: 'boton primario', href: `#/aph/${aph.id}/revisar` }, 'Revisar ›'));
  pantalla({ titulo: sec.titulo, subtitulo: M.numeroAPH(aph), atras: `#/aph/${aph.id}`, cuerpo, pie });
}

// ---------------------------------------------------------------------------------------
// Firmas
// ---------------------------------------------------------------------------------------
async function aplicarFirma(aph, ruta, { png, modo, nombre, extra = {} }) {
  const firma = { png, modo, en: ahoraISO(), huella: await M.huellaContenido(aph, ruta), dispositivo: ajustes.dispositivo.id, nombre: nombre || '', ...extra };
  M.fijar(aph, ruta, firma);
  aph.eventos.push({ en: firma.en, evento: 'firma', por: personaActual()?.nombre, detalle: { campo: ruta, modo } });
  marcarSeccion(aph, ruta.split('.')[0]);
  sucio = true;
  await guardarLuego.ahora();
  repintarActual();
  return firma;
}

function constanciaRecepcion(aph, m) {
  const d = aph.datos;
  return `Yo, ${m.nombre}${m.cargo ? ', ' + m.cargo : ''}${m.registro ? ', registro ' + m.registro : ''}, recibo al paciente ` +
    `${M.nombrePaciente(aph) || '(sin nombre)'}${d.paciente?.documento ? ' (' + d.paciente.tipo_documento + ' ' + d.paciente.documento + ')' : ''}` +
    `, trasladado en la ambulancia ${d.servicio?.placa || ''}${d.entrega?.hora_entrega ? ' a las ' + d.entrega.hora_entrega : ''}` +
    `${d.atencion?.diagnostico ? ', con diagnóstico ' + d.atencion.diagnostico : ''}.`;
}

async function firmarMedico(aph, modo) {
  const destino = aph.datos.servicio?.destino || '';
  let medico = null;
  if (modo === 'registrado') {
    medico = await elegirDeLista('Médico que recibe', C.lista('medicos'),
      m => `${m.nombre}${m.registro ? ' · ' + m.registro : ''}`, m => [m.cargo, m.institucion].filter(Boolean).join(' · '),
      'No hay médicos registrados. Use "Otro médico" o regístrelos en Catálogos.');
    if (!medico) return;
  } else {
    const f = { nombre: h('input', { type: 'text' }), registro: h('input', { type: 'text' }), cargo: h('input', { type: 'text', value: 'Médico general' }), institucion: h('input', { type: 'text', value: destino }) };
    const ok = await modal({
      titulo: 'Médico que recibe',
      cuerpo: h('div', {}, Object.entries({ nombre: 'Nombre completo', registro: 'Registro', cargo: 'Cargo', institucion: 'Institución' })
        .map(([k, t]) => h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, t), f[k]))),
      botones: [{ texto: 'Cancelar', valor: false }, { texto: 'Continuar a la firma', clase: 'primario', valor: true,
        validar: () => { if (!f.nombre.value.trim()) { aviso('Escriba el nombre', 'error'); return false; } return true; } }],
    });
    if (!ok) return;
    medico = { id: null, nombre: f.nombre.value.trim(), registro: f.registro.value.trim(), cargo: f.cargo.value.trim(), institucion: f.institucion.value.trim() };
  }
  const datos = { id: medico.id || null, nombre: medico.nombre, registro: medico.registro || '', cargo: medico.cargo || '', institucion: medico.institucion || destino };
  // La hora de entrega se fija antes de mostrar la constancia, para que lo firmado sea exactamente lo guardado.
  const horaPuesta = !M.valor(aph, 'entrega.hora_entrega');
  if (horaPuesta) M.fijar(aph, 'entrega.hora_entrega', ahoraHM());
  const deshacerHora = () => { if (horaPuesta) delete aph.datos.entrega.hora_entrega; };
  const texto = constanciaRecepcion(aph, datos);
  let firma;
  const usarRegistrada = modo === 'registrado' && ajustes.firmaMedicoRegistrada && medico.firma && medico.pinHash;
  if (usarRegistrada) {
    const pin = await pedirPin('Firma del médico', h('div', {}, h('p', {}, texto), h('img', { class: 'firma-mini', src: medico.firma, alt: 'Firma registrada' }),
      h('p', { class: 'tenue' }, `Sólo ${medico.nombre} debe escribir su PIN. Al hacerlo acepta esta constancia.`)));
    if (!pin) return deshacerHora();
    try {
      if (!(await C.verificarPin(medico, pin))) { aviso('PIN incorrecto', 'error'); return deshacerHora(); }
    } catch (e) { aviso(e.message, 'error'); return deshacerHora(); }
    firma = { png: medico.firma, modo: 'pin' };
  } else {
    const png = await capturarFirma({ titulo: 'Firma del médico que recibe', nombre: datos.nombre, texto });
    if (!png) return deshacerHora();
    firma = { png, modo: 'pantalla' };
  }
  const f = { ...firma, en: ahoraISO(), huella: await M.huellaContenido(aph, 'entrega.medico_receptor'), dispositivo: ajustes.dispositivo.id, constancia: texto };
  const valor = { ...datos, firma: f };
  const antes = M.valor(aph, 'entrega.medico_receptor');
  registrarCambio(aph, 'entrega.medico_receptor', antes, valor, true);
  M.fijar(aph, 'entrega.medico_receptor', valor);
  aph.eventos.push({ en: f.en, evento: 'firma', por: personaActual()?.nombre, detalle: { campo: 'entrega.medico_receptor', modo: firma.modo, medico: datos.nombre } });
  marcarSeccion(aph, 'entrega');
  sucio = true;
  await guardarLuego.ahora();
  repintarActual();
  if (modo === 'nuevo' && firma.modo === 'pantalla') {
    const registrar = await confirmar('¿Registrar este médico?',
      `Para la próxima, ${datos.nombre} podría firmar con su PIN. Sólo esa persona debe escribir el PIN. ¿Registrar?`, 'Registrar', 'No');
    if (registrar) {
      const pin = await pedirPin(`PIN de ${datos.nombre}`, 'Quien firma elige un PIN de 4 a 6 números. No se guarda el PIN, sólo una huella.', { confirmarDoble: true, textoBoton: 'Guardar PIN' });
      if (pin) {
        const item = { tipo: 'medicos', ...datos, documento: '', firma: firma.png, activo: true };
        delete item.id;
        await C.fijarPin(item, pin);
        await C.guardarItem(item);
        aviso('Médico registrado', 'ok');
      }
    }
  }
}

/**
 * Firma de una persona del catálogo (PIN si tiene firma registrada; si no, en pantalla).
 * Devuelve { png, modo } o null. La usan el APH (tripulación) y el inventario (quien recibe).
 */
export async function firmaDePersona(p, explicacion) {
  const item = C.buscar(p.id);
  if (item?.firma && item?.pinHash) {
    const pin = await pedirPin(`Firma de ${p.nombre}`, h('div', {}, h('p', {}, explicacion),
      h('img', { class: 'firma-mini', src: item.firma, alt: 'Firma registrada' })));
    if (!pin) return null;
    try {
      if (!(await C.verificarPin(item, pin))) { aviso('PIN incorrecto', 'error'); return null; }
    } catch (e) { aviso(e.message, 'error'); return null; }
    return { png: item.firma, modo: 'pin' };
  }
  const png = await capturarFirma({ titulo: `Firma de ${p.nombre}`, nombre: p.nombre, texto: explicacion });
  if (!png) return null;
  if (item && !item.pinHash) {
    if (await confirmar('¿Guardar su firma?', `${p.nombre}: ¿quiere registrar esta firma con un PIN para firmar más rápido la próxima vez?`, 'Sí, registrar', 'No')) {
      const pin = await pedirPin(`PIN de ${p.nombre}`, 'Elija un PIN de 4 a 6 números. Sólo usted debe conocerlo.', { confirmarDoble: true, textoBoton: 'Guardar PIN' });
      if (pin) {
        item.firma = png;
        await C.fijarPin(item, pin);
        await C.guardarItem(item);
        aviso('Firma registrada', 'ok');
      }
    }
  }
  return { png, modo: 'pantalla' };
}

async function firmarTripulante(aph, p) {
  const rol = { conductor: 'conductor', auxiliar: 'auxiliar', medico: 'médico' }[p.rol];
  const firma = await firmaDePersona(p, `Firma el APH ${M.numeroAPH(aph)} de ${M.nombrePaciente(aph) || '(sin nombre)'} como ${rol}.`);
  if (!firma) return;
  const item = C.buscar(p.id);
  const todas = { ...(M.valor(aph, 'firmas.tripulacion') || {}) };
  todas[p.id] = { ...firma, en: ahoraISO(), huella: await M.huellaContenido(aph, 'firmas.tripulacion'), dispositivo: ajustes.dispositivo.id,
    nombre: p.nombre, documento: item?.documento || p.documento || '', rol: p.rol };
  M.fijar(aph, 'firmas.tripulacion', todas);
  aph.eventos.push({ en: ahoraISO(), evento: 'firma', por: p.nombre, detalle: { campo: 'firmas.tripulacion', modo: firma.modo, rol: p.rol } });
  marcarSeccion(aph, 'firmas');
  sucio = true;
  await guardarLuego.ahora();
  repintarActual();
}

function elegirDeLista(titulo, items, principal, secundario, vacio) {
  return new Promise(resolver => {
    const filtro = h('input', { type: 'search', placeholder: 'Buscar…' });
    const lista = h('div', { class: 'lista-eleccion' });
    let cerrarModal;
    const pintar = () => {
      const q = filtro.value.trim().toLowerCase();
      const vis = items.filter(i => (principal(i) + ' ' + secundario(i)).toLowerCase().includes(q));
      lista.replaceChildren(...(vis.length ? vis.map(i => h('button', { type: 'button', class: 'opcion-lista', onclick: () => { resolver(i); cerrarModal(); } },
        h('strong', {}, principal(i)), h('span', { class: 'tenue' }, secundario(i)))) : [h('p', { class: 'vacio' }, items.length ? 'Sin resultados' : vacio)]));
    };
    filtro.addEventListener('input', pintar);
    pintar();
    modal({ titulo, cuerpo: h('div', {}, filtro, lista), botones: [{ texto: 'Cancelar', valor: null }],
      alAbrir: caja => { cerrarModal = () => caja.closest('.modal-fondo').remove(); } })
      .then(() => resolver(null));
  });
}

// ---------------------------------------------------------------------------------------
// Revisión, cierre y envío
// ---------------------------------------------------------------------------------------
async function consecutivoRepetido(aph) {
  const n = M.consecutivoDe(aph);
  if (!n) return null;
  return (await db.todos('aph')).find(o => o.id !== aph.id && o.estado !== 'ANULADO' && M.consecutivoDe(o) === n) || null;
}

async function vistaRevisar(aph) {
  const est = M.estadoSecciones(aph);
  const faltan = est.filter(e => e.faltan.length);
  const repetido = aph.estado === 'BORRADOR' ? await consecutivoRepetido(aph) : null;
  const advertencias = [];
  const d = aph.datos;
  if (d.encuesta?.estado === 'Pendiente' || !d.encuesta?.estado) advertencias.push('La encuesta queda pendiente: después de finalizar ya no se puede llenar.');
  if (aph.cambios.length) advertencias.push(`Hay ${aph.cambios.length} cambio(s) hechos después de firmar. Quedan registrados con hora y autor.`);
  if (d.entrega?.medico_receptor?.firma?.modo === 'pin') advertencias.push('El médico receptor firmó con su firma registrada + PIN.');
  const cuerpo = h('div', {});
  cuerpo.append(h('div', { class: 'aph-activo' }, h('strong', {}, M.numeroAPH(aph)), ' · ', M.nombrePaciente(aph) || '(sin nombre)', ' ', chipEstado(aph)));

  if (aph.estado === 'BORRADOR') {
    cuerpo.append(faltan.length
      ? h('section', { class: 'grupo' }, h('h2', {}, 'Falta por llenar'),
        faltan.map(e => h('a', { class: 'fila-seccion incompleta', href: `#/aph/${aph.id}/${e.sec.id}` },
          h('span', { class: 'icono' }, '•'), h('span', { class: 'fila-titulo' }, e.sec.titulo),
          h('span', { class: 'tenue' }, e.faltan.map(c => c.etiqueta).join(', ')))))
      : h('div', { class: 'caja-ok' }, '✓ Todo lo obligatorio está lleno.'));
    if (repetido) cuerpo.append(h('p', { class: 'caja-error' },
      `El No. ${M.consecutivoDe(aph)} ya está en otro APH de este celular (${repetido.referencia}, ${M.nombrePaciente(repetido) || 'sin nombre'}). Corrija el número.`));
    if (advertencias.length) cuerpo.append(h('ul', { class: 'advertencias' }, advertencias.map(a => h('li', {}, a))));
    cuerpo.append(h('button', { class: 'boton primario grande', type: 'button', disabled: faltan.length > 0 || !!repetido, onclick: () => finalizar(aph) }, 'Finalizar'),
      h('p', { class: 'ayuda' }, 'Al finalizar, el APH queda cerrado (no se puede editar) y listo para enviarlo al PC por WhatsApp.'));
  } else {
    const e = aph.envio || {};
    cuerpo.append(h('section', { class: 'grupo recibo' }, h('h2', {}, 'Envío al PC'),
      h('dl', {},
        h('dt', {}, aph.estado === 'ANULADO' ? 'Anulado' : 'Finalizado'), h('dd', {}, fechaHoraCO(aph.finalizadoEn || aph.anuladoEn)),
        aph.motivoAnulacion && [h('dt', {}, 'Motivo'), h('dd', {}, aph.motivoAnulacion)],
        h('dt', {}, 'Enviado'), h('dd', {}, e.compartidoEn ? fechaHoraCO(e.compartidoEn) : 'Todavía no'),
        h('dt', {}, 'Recibido en el PC'), h('dd', {}, e.importadoEn ? fechaHoraCO(e.importadoEn) : 'Sin acuse'),
        h('dt', {}, 'Referencia'), h('dd', {}, aph.referencia),
        h('dt', {}, 'Huella'), h('dd', { class: 'huella' }, aph.huella || '')),
      h('div', { class: 'botones-fila' },
        h('a', { class: 'boton primario', href: '#/enviar' }, e.compartidoEn ? 'Ir a Enviar (reenviar o acuse)' : 'Enviar por WhatsApp'),
        aph.estado === 'FINALIZADO' && !e.compartidoEn && h('button', { class: 'boton secundario', type: 'button', onclick: () => reabrir(aph) }, 'Reabrir para editar'))));
    if (aph.estado === 'FINALIZADO') {
      cuerpo.append(h('section', { class: 'grupo' }, h('h2', {}, 'Aclaraciones'),
        aph.aclaraciones.length ? aph.aclaraciones.map(x => h('div', { class: 'aclaracion' },
          h('div', { class: 'tenue' }, `${fechaHoraCO(x.creadoEn)} · ${x.autor || ''} · ${x.importadoEn ? 'en el PC' : x.compartidoEn ? 'enviada' : 'por enviar'}`), h('div', {}, x.texto)))
          : h('p', { class: 'tenue' }, 'Sin aclaraciones.'),
        h('button', { class: 'boton secundario', type: 'button', onclick: () => agregarAclaracion(aph) }, '+ Agregar aclaración'),
        h('p', { class: 'ayuda' }, 'El APH finalizado no se modifica. Si hay un error, se agrega una aclaración con fecha y autor y se envía al PC.')));
    }
  }
  pantalla({ titulo: aph.estado === 'BORRADOR' ? 'Revisar y finalizar' : 'Envío y aclaraciones', subtitulo: M.numeroAPH(aph), atras: `#/aph/${aph.id}`, cuerpo });
}

async function finalizar(aph) {
  if (M.estadoSecciones(aph).some(e => e.faltan.length)) return;
  if (await consecutivoRepetido(aph)) return aviso('El No. de APH está repetido', 'error');
  if (!(await confirmar('Finalizar APH', 'Después de finalizar no se puede editar (sólo reabrir mientras no se haya enviado). ¿Finalizar?', 'Finalizar'))) return;
  await guardarLuego.ahora();
  if (sucio) return aviso('No se pudieron guardar los últimos cambios: no se finaliza. Intente de nuevo.', 'error');
  const copia = await db.obtener('aph', aph.id);
  const huella = await M.huellaTotal(copia);   // huella de lo que está guardado, no de la pantalla
  try {
    await db.actualizar('aph', aph.id, a => {
      if (a.estado !== 'BORRADOR' || a.actualizadoEn !== copia.actualizadoEn) throw new Error('El APH cambió mientras se finalizaba. Revise e intente de nuevo.');
      a.estado = 'FINALIZADO';
      a.finalizadoEn = ahoraISO();
      a.huella = huella;
      a.eventos.push({ en: a.finalizadoEn, evento: 'finalizado', por: personaActual()?.nombre, detalle: { huella } });
      return a;
    });
  } catch (e) { aviso(e.message, 'error'); enrutar(); return; }
  aviso('APH finalizado. Ya se puede enviar al PC.', 'ok');
  enrutar();
}

async function reabrir(aph) {
  if (aph.envio?.compartidoEn) return;
  if (!(await confirmar('Reabrir', 'El APH vuelve a borrador para corregirlo. ¿Reabrir?', 'Reabrir'))) return;
  try {
    // La comprobación va dentro de la transacción: si se envió mientras tanto, no se reabre.
    await db.actualizar('aph', aph.id, a => {
      if (a.estado !== 'FINALIZADO' || a.envio?.compartidoEn) throw new Error('No se puede reabrir: el APH ya se envió. Use una aclaración.');
      a.estado = 'BORRADOR';
      a.huella = null;
      a.finalizadoEn = null;
      a.eventos.push({ en: ahoraISO(), evento: 'reabierto', por: personaActual()?.nombre });
      return a;
    });
  } catch (e) { aviso(e.message, 'error'); enrutar(); return; }
  location.hash = `#/aph/${aph.id}`;
}

async function agregarAclaracion(aph) {
  const texto = await pedirTexto('Aclaración', `Qué se aclara del APH ${M.numeroAPH(aph)}`, { multilinea: true });
  if (!texto) return;
  const nueva = { id: uuid(), texto, autor: personaActual()?.nombre || '', creadoEn: ahoraISO(), consecutivo: M.consecutivoDe(aph),
    compartidoEn: null, importadoEn: null };
  await db.actualizar('aph', aph.id, a => { a.aclaraciones = [...(a.aclaraciones || []), nueva]; return a; });
  aviso('Aclaración guardada. Queda en "Enviar".', 'ok');
  enrutar();
}

// ---------------------------------------------------------------------------------------
// Catálogos
// ---------------------------------------------------------------------------------------
const CAMPOS_CATALOGO = {
  personal: [['rango', 'Rango'], ['nombre', 'Nombre completo'], ['documento', 'Cédula']],
  medicos: [['nombre', 'Nombre completo'], ['documento', 'Cédula'], ['registro', 'Registro médico'], ['cargo', 'Cargo'], ['institucion', 'Institución']],
  ambulancias: [['placa', 'Placa'], ['codigo', 'Código (ej. M-10)'], ['servicio', 'Servicio (TAB / TAM)']],
  destinos: [['nombre', 'Nombre']],
  entidades: [['nombre', 'Nombre']],
  insumos: [['nombre', 'Nombre'], ['valor', 'Valor unitario (pesos)']],
};

function vistaCatalogos(tipo) {
  const items = C.lista(tipo, { inactivos: true });
  const cuerpo = h('div', {},
    h('div', { class: 'pestanas' }, Object.entries(C.TIPOS).map(([t, d]) =>
      h('a', { class: t === tipo ? 'activa' : '', href: `#/catalogos/${t}` }, d.titulo))),
    h('a', { class: 'boton primario', href: `#/catalogos/${tipo}/nuevo` }, `+ Agregar ${C.TIPOS[tipo].singular}`),
    h('div', { class: 'lista-catalogo' }, items.map(i => h('a', { class: `item-catalogo ${i.activo === false ? 'inactivo' : ''}`, href: `#/catalogos/${tipo}/${i.id}` },
      h('strong', {}, C.etiqueta(i)),
      h('span', { class: 'tenue' }, [
        i.registro && `Reg. ${i.registro}`, i.documento && `CC ${i.documento}`, i.codigo,
        tipo === 'insumos' && Number(i.valor) ? `$ ${Number(i.valor).toLocaleString('es-CO')}` : null,
        (tipo === 'personal' || tipo === 'medicos') ? (i.firma && i.pinHash ? 'firma + PIN ✓' : 'sin firma registrada') : null,
        i.activo === false && 'inactivo'].filter(Boolean).join(' · ')))),
    !items.length && h('p', { class: 'vacio' }, 'Vacío.')),
    h('p', { class: 'ayuda' }, 'Los catálogos viven en cada celular. Si hay varios celulares, registre el personal y los médicos en cada uno.'));
  pantalla({ titulo: 'Catálogos', atras: '#/', cuerpo });
}

async function vistaItem(tipo, id) {
  const existente = id === 'nuevo' ? null : C.buscar(id);
  const item = existente ? JSON.parse(JSON.stringify(existente)) : { tipo, activo: true, roles: tipo === 'personal' ? [] : undefined };
  const entradas = {};
  const conFirma = tipo === 'personal' || tipo === 'medicos';
  let firmaNueva = null, pinNuevo = null;
  const estadoFirma = h('div', {});
  const pintarFirma = () => estadoFirma.replaceChildren(
    (firmaNueva || item.firma) ? h('img', { class: 'firma-mini', src: firmaNueva || item.firma, alt: 'Firma' }) : h('p', { class: 'tenue' }, 'Sin firma registrada'),
    h('p', { class: 'tenue' }, pinNuevo ? 'PIN nuevo listo' : item.pinHash ? 'PIN registrado' : 'Sin PIN'));
  const roles = new Set(item.roles || []);
  const cuerpo = h('div', { class: 'form-catalogo' },
    CAMPOS_CATALOGO[tipo].map(([k, t]) => {
      entradas[k] = h('input', { type: k === 'valor' ? 'number' : 'text', inputmode: ['documento', 'valor'].includes(k) ? 'numeric' : null });
      entradas[k].value = item[k] ?? '';
      return h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, t), entradas[k]);
    }),
    tipo === 'personal' && h('div', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Puede ir como (vacío = cualquiera)'),
      h('div', { class: 'chips' }, C.ROLES.map(r => {
        const b = h('button', { type: 'button', class: `chip ${roles.has(r) ? 'activo' : ''}`, onclick: () => {
          roles.has(r) ? roles.delete(r) : roles.add(r); b.classList.toggle('activo');
        } }, { conductor: 'Conductor', auxiliar: 'Auxiliar', medico: 'Médico' }[r]);
        return b;
      }))),
    conFirma && h('section', { class: 'grupo' }, h('h2', {}, 'Firma registrada y PIN'),
      h('p', { class: 'ayuda' }, 'La persona dibuja su firma y elige su PIN. Al firmar, escribe el PIN para estampar la firma. El PIN no se guarda, sólo su huella.'),
      estadoFirma,
      h('button', { class: 'boton secundario', type: 'button', onclick: async () => {
        if (item.pinHash) {
          const actualPin = await pedirPin('Confirme con el PIN actual', 'Para cambiar la firma o el PIN se necesita el PIN actual.', { textoBoton: 'Continuar' });
          if (!actualPin) return;
          try { if (!(await C.verificarPin(item, actualPin))) return aviso('PIN incorrecto', 'error'); }
          catch (e) { return aviso(e.message, 'error'); }
        }
        const png = await capturarFirma({ titulo: 'Firma para registrar', nombre: entradas.nombre.value });
        if (!png) return;
        const pin = await pedirPin('Nuevo PIN', 'De 4 a 6 números. Sólo esta persona debe conocerlo.', { confirmarDoble: true, textoBoton: 'Guardar PIN' });
        if (!pin) return;
        firmaNueva = png; pinNuevo = pin; pintarFirma();
      } }, item.firma ? 'Cambiar firma y PIN' : 'Registrar firma y PIN')),
    h('label', { class: 'campo fila-check' }, (() => { entradas.activo = h('input', { type: 'checkbox' }); entradas.activo.checked = item.activo !== false; return entradas.activo; })(), ' Activo'),
    h('div', { class: 'botones-fila' },
      h('a', { class: 'boton secundario', href: `#/catalogos/${tipo}` }, 'Cancelar'),
      h('button', { class: 'boton primario', type: 'button', onclick: async () => {
        for (const [k] of CAMPOS_CATALOGO[tipo]) item[k] = k === 'valor' ? Number(entradas[k].value || 0) : entradas[k].value.trim();
        const principal = tipo === 'ambulancias' ? item.placa : item.nombre;
        if (!principal) return aviso('Falta el nombre', 'error');
        if (tipo === 'personal') item.roles = [...roles];
        item.activo = entradas.activo.checked;
        if (firmaNueva) { item.firma = firmaNueva; await C.fijarPin(item, pinNuevo); }
        await C.guardarItem(item);
        aviso('Guardado', 'ok');
        location.hash = `#/catalogos/${tipo}`;
      } }, 'Guardar')));
  if (conFirma) pintarFirma();
  pantalla({ titulo: existente ? C.etiqueta(existente) : `Nuevo: ${C.TIPOS[tipo].singular}`, atras: `#/catalogos/${tipo}`, cuerpo });
}

// ---------------------------------------------------------------------------------------
// Configuración
// ---------------------------------------------------------------------------------------
async function vistaConfig() {
  const disp = ajustes.dispositivo || { id: uuid(), nombre: '', codigo: '' };
  const persistente = await db.leerConfig('almacenamiento_persistente', false);
  const uso = navigator.storage?.estimate ? await navigator.storage.estimate() : null;

  const e = {
    nombre: h('input', { type: 'text', placeholder: esIOS() ? 'Ej.: iPhone ambulancia PTT-511' : 'Ej.: Celular ambulancia PTT-511' }),
    codigo: h('input', { type: 'text', maxlength: '4', placeholder: 'Ej.: C1', autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' }),
    ambulancia: h('select', {}, C.lista('ambulancias').map(a => h('option', { value: a.placa }, a.placa))),
    persona: h('select', {}, h('option', { value: '' }, '— Elija —'), C.lista('personal').map(p => h('option', { value: p.id }, C.etiqueta(p)))),
    medicoRegistrado: h('input', { type: 'checkbox' }),
    frase: h('input', { type: 'password', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' }),
  };
  e.nombre.value = disp.nombre; e.codigo.value = disp.codigo;
  e.ambulancia.value = ajustes.ambulancia; e.persona.value = ajustes.personaId || '';
  e.medicoRegistrado.checked = ajustes.firmaMedicoRegistrada !== false;
  e.frase.value = ajustes.frase || '';
  const campo = (t, el, ayuda) => h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, t), el, ayuda && h('span', { class: 'ayuda' }, ayuda));

  const guardar = async () => {
    const codigo = e.codigo.value.trim().toUpperCase();
    if (!e.nombre.value.trim()) { aviso('Escriba un nombre para este celular (ej.: iPhone ambulancia PTT-511)', 'error'); e.nombre.focus(); return false; }
    if (!/^[A-Z0-9]{1,4}$/.test(codigo)) { aviso('El código corto lleva de 1 a 4 letras o números, sin espacios (ej.: C1)', 'error'); e.codigo.focus(); return false; }
    const frase = e.frase.value.trim().toUpperCase();
    if (frase && !fraseValida(frase)) { aviso('La clave de la estación debe tener al menos 12 caracteres', 'error'); return false; }
    if (ajustes.frase && frase !== ajustes.frase && !(await confirmar('Cambiar clave',
      'Si cambia la clave, el PC debe tener la misma para abrir los próximos archivos. ¿Cambiarla?'))) return false;
    if (ajustes.dispositivo && ajustes.dispositivo.codigo !== codigo && (await db.todos('aph')).length) {
      if (!(await confirmar('Cambiar código', 'Los APH nuevos usarán el nuevo código en la referencia interna. ¿Continuar?'))) return false;
    }
    await db.guardarConfig('dispositivo', { ...disp, nombre: e.nombre.value.trim(), codigo });
    await db.guardarConfig('ambulancia', e.ambulancia.value);
    await db.guardarConfig('persona_actual', e.persona.value || null);
    await db.guardarConfig('firma_medico_registrada', e.medicoRegistrado.checked);
    await db.guardarConfig('frase_estacion', frase);
    await leerAjustes();
    return true;
  };

  e.persona.id = 'cfg-persona';
  const avisoSinPersonal = C.lista('personal').length ? null : h('div', { class: 'caja-error' },
    'Todavía no hay personal en este celular. Toque "+ Agregar persona" y regístrese (los demás se pueden agregar después en Catálogos), o use "Restaurar un respaldo" (más abajo) con el respaldo de un celular ya configurado.');
  const llenarPersonas = seleccion => {
    e.persona.replaceChildren(h('option', { value: '' }, '— Elija —'), ...C.lista('personal').map(p => h('option', { value: p.id }, C.etiqueta(p))));
    e.persona.value = seleccion || '';
  };
  async function agregarPersona() {
    const rango = h('select', {}, ['Bombero', 'Cabo', 'Sargento', 'Subteniente', 'Teniente', 'Capitán', 'Voluntario', 'Otro'].map(r => h('option', { value: r }, r)));
    const nombre = h('input', { type: 'text', autocapitalize: 'words', autocomplete: 'name', placeholder: 'Nombres y apellidos' });
    const documento = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: 'Opcional' });
    const ok = await modal({
      titulo: 'Agregar persona',
      cuerpo: h('div', {},
        h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Rango'), rango),
        h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Nombre completo'), nombre),
        h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Cédula'), documento),
        h('p', { class: 'ayuda' }, 'La firma y el PIN se registran después en Catálogos → Personal (o la primera vez que firme).')),
      botones: [{ texto: 'Cancelar', valor: false }, { texto: 'Agregar', clase: 'primario', valor: true,
        validar: () => { if (nombre.value.trim().split(/\s+/).length < 2) { aviso('Escriba nombre y apellido', 'error'); return false; } return true; } }],
    });
    if (!ok) return;
    const item = await C.guardarItem({ tipo: 'personal', rango: rango.value === 'Otro' ? '' : rango.value,
      nombre: nombre.value.trim().replace(/\s+/g, ' '), documento: documento.value.trim(), roles: [], activo: true });
    llenarPersonas(item.id);
    avisoSinPersonal?.remove();
    aviso(`Se agregó a ${item.nombre}. Recuerde tocar "Guardar configuración".`, 'ok');
  }

  const verFrase = h('button', { class: 'boton chico', type: 'button', onclick: () => {
    e.frase.type = e.frase.type === 'password' ? 'text' : 'password';
    verFrase.textContent = e.frase.type === 'password' ? 'Mostrar' : 'Ocultar';
  } }, 'Mostrar');

  const cuerpo = h('div', { class: 'form-config' },
    !ajustes.dispositivo && h('div', { class: 'caja-ok' }, 'Bienvenido. Primero identifique este celular.'),
    h('section', { class: 'grupo' }, h('h2', {}, 'Este celular'),
      campo('Nombre del celular', e.nombre, 'Cualquier nombre para reconocerlo: dónde se usa o de quién es.'),
      campo('Código corto', e.codigo, 'De 1 a 4 letras o números, distinto en cada celular: C1, C2, C3… Va en la referencia de cada registro (C1-0007) y en el nombre del archivo que llega al PC, para saber de qué celular vino.'),
      campo('Ambulancia por defecto', e.ambulancia),
      h('div', { class: 'campo' },
        h('label', { class: 'etiqueta', for: 'cfg-persona' }, 'Quién diligencia'),
        h('div', { class: 'con-boton' }, e.persona,
          h('button', { class: 'boton chico secundario', type: 'button', onclick: agregarPersona }, '+ Agregar persona')),
        h('span', { class: 'ayuda' }, 'La persona que usa este celular. Si no está en la lista, tóquela en "+ Agregar persona". Queda como creador de los registros y como auxiliar por defecto.')),
      avisoSinPersonal,
      h('label', { class: 'campo fila-check' }, e.medicoRegistrado, ' Permitir que el médico receptor firme con su firma registrada + PIN'),
      h('p', { class: 'ayuda' }, 'Si se desactiva, el médico siempre firma en la pantalla (más seguro jurídicamente).')),
    h('section', { class: 'grupo' }, h('h2', {}, 'Envío al PC por WhatsApp'),
      h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Clave de la estación'),
        h('div', { class: 'con-boton' }, e.frase, verFrase),
        h('span', { class: 'ayuda' }, 'Cifra los archivos que salen por WhatsApp (son datos de salud). Debe ser la MISMA en todos los celulares y en el programa del PC. En el primer celular toque «Generar una clave nueva» y anótela; en los demás escríbala igual. Nunca la mande por WhatsApp: dígala en persona.')),
      h('button', { class: 'boton secundario', type: 'button', onclick: async () => {
        if (e.frase.value && !(await confirmar('Generar clave', 'Ya hay una clave escrita. ¿Reemplazarla por una nueva?'))) return;
        e.frase.value = generarFrase(); e.frase.type = 'text'; verFrase.textContent = 'Ocultar';
        aviso('Clave generada: anótela y póngala igual en el PC y en los demás celulares');
      } }, 'Generar una clave nueva')),
    h('button', { class: 'boton primario grande', type: 'button', onclick: async () => { if (await guardar()) { aviso('Guardado', 'ok'); location.hash = '#/'; } } }, 'Guardar configuración'),
    h('section', { class: 'grupo' }, h('h2', {}, 'Almacenamiento y respaldo'),
      h('p', {}, persistente ? '✓ El navegador marcó los datos como persistentes.' : '⚠ El navegador no garantiza que guarde los datos: instale la app en la pantalla de inicio y envíe los registros a diario.'),
      esIOS() && h('p', { class: enPantallaInicio() ? 'tenue' : 'caja-error' }, enPantallaInicio()
        ? 'iPhone: abierta desde el ícono de la pantalla de inicio ✓. Si borra el ícono, se borran los datos de la app.'
        : 'iPhone: está en Safari. Instale la app (Compartir → Agregar a pantalla de inicio) y úsela siempre desde el ícono.'),
      uso && h('p', { class: 'tenue' }, `Espacio usado: ${(uso.usage / 1048576).toFixed(1)} MB de ${(uso.quota / 1048576).toFixed(0)} MB`),
      botonRespaldo(),
      h('label', { class: 'boton secundario', role: 'button' }, 'Restaurar un respaldo en este celular',
        h('input', { type: 'file', accept: '.json,application/json', class: 'oculto', onchange: ev => restaurarRespaldo(ev.target.files[0]) })),
      h('p', { class: 'ayuda' }, 'Sirve para pasar los datos a otro celular, o en iPhone de Safari al ícono de la pantalla de inicio. Sólo agrega lo que falta; no borra ni reemplaza nada.'),
      h('p', { class: 'ayuda' }, 'El respaldo completo tiene datos de pacientes y firmas: guárdelo en un lugar protegido. Para el PC use siempre "Enviar".')),
    h('p', { class: 'tenue centrado' }, `SIGEB APH v${VERSION_APP} · esquema v${M.esquema().version} · dispositivo ${disp.id.slice(0, 8)}`));
  pantalla({ titulo: 'Configuración', atras: ajustes.dispositivo ? '#/' : null, cuerpo });
}

/** Agrega los registros de un respaldo que no estén en este celular (no reemplaza ni borra). */
async function restaurarRespaldo(archivo) {
  if (!archivo) return;
  let datos;
  try { datos = JSON.parse(await archivo.text()); } catch { return aviso('Ese archivo no es un respaldo de la app.', 'error'); }
  if (!Array.isArray(datos?.aph) || !Array.isArray(datos?.catalogo)) return aviso('Ese archivo no es un respaldo de la app.', 'error');
  const almacenes = { aph: 'id', inventario: 'id', lotes: 'lote', catalogo: 'id' };
  const nuevos = {};
  for (const [almacen, clave] of Object.entries(almacenes)) {
    const existentes = new Set((await db.todos(almacen)).map(x => x[clave]));
    nuevos[almacen] = (datos[almacen] || []).filter(x => x && x[clave] && !existentes.has(x[clave]));
  }
  const total = Object.values(nuevos).reduce((a, l) => a + l.length, 0);
  if (!total) return aviso('Todo lo del respaldo ya estaba en este celular.');
  const detalle = `${nuevos.aph.length} APH, ${nuevos.inventario.length} inventarios, ${nuevos.catalogo.length} elementos de catálogos`;
  if (!(await confirmar('Restaurar respaldo', `Se agregarán ${detalle}. ¿Continuar?`, 'Agregar'))) return;
  for (const [almacen, lista] of Object.entries(nuevos)) if (lista.length) await db.guardarVarios(almacen, lista);
  await C.cargar();
  aviso(`Agregado: ${detalle}.`, 'ok');
  location.hash = '#/';
}

/** El respaldo se prepara antes del toque: así el menú Compartir (y "Guardar en Archivos" en iPhone) abre de una vez. */
function botonRespaldo() {
  const b = h('button', { class: 'boton secundario', type: 'button', disabled: true }, 'Preparando respaldo…');
  let listo = null;
  db.volcado().then(datos => {
    listo = { nombre: `respaldo_sigeb_${ajustes.dispositivo?.codigo || 'cel'}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`, texto: JSON.stringify(datos) };
    b.disabled = false;
    b.textContent = 'Guardar respaldo completo de este celular (sin cifrar)';
  });
  b.addEventListener('click', async () => {
    if (!listo) return;
    try {
      const r = await entregarArchivo(listo.nombre, listo.texto, 'application/json');
      if (r !== 'cancelado') aviso('Respaldo listo. Guárdelo en un lugar protegido (tiene datos de pacientes).', 'ok');
    } catch (e) {
      descargar(listo.nombre, listo.texto, 'application/json');
    }
  });
  return b;
}

export { enrutar, pintarIndicador };
iniciar();
