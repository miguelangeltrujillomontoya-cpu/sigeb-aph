// Envío al PC por WhatsApp: junta lo pendiente en un archivo cifrado (exportar.js), lo comparte y lleva la cuenta
// de lotes y acuses. Estados por registro: por enviar -> compartido -> recibido en el PC (acuse).
//
// Reglas (revisadas con Codex):
// - El archivo preparado corresponde a una versión exacta de cada registro (id + huella + estado) y a la clave.
//   Al marcar "compartido" se comprueba que el registro siga siendo esa versión; si no, no se marca nada.
// - El lote y sus registros se actualizan en UNA transacción (todo o nada).
// - Un lote sigue confirmable mientras alguno de sus registros no tenga acuse.
// - El código de acuse esperado se guarda con el lote (no depende de que la clave cambie después).
import { h, ahoraISO, fechaHoraCO, fechaCO } from './util.js';
import { entregarArchivo, esIOS } from './plataforma.js';
import * as db from './db.js';
import * as M from './modelo.js';
import { ajustes, personaActual, dispositivoCorto, pantalla, pintarIndicador, aphPorEnviar, invPorEnviar } from './nucleo.js';
import { aviso } from './ui.js';
import { armarArchivo, codigoAcuse, registroAPH, registroAclaracion, fraseValida } from './exportar.js';
import { registroInventario } from './inventario.js';

const LIMITE_MB = 15;
let preparado = null;   // { clave, promesa, archivo? }

/** Lo pendiente, con la versión exacta de cada registro y la función que arma su registro de exportación. */
async function pendientes() {
  const aphs = await db.todos('aph');
  const invs = await db.todos('inventario');
  const lista = [];
  for (const a of aphs.filter(aphPorEnviar)) {
    lista.push({ tipo: 'aph', id: a.id, huella: a.huella, estado: a.estado,
      texto: `${M.numeroAPH(a)} · ${M.nombrePaciente(a) || 'sin nombre'}${a.estado === 'ANULADO' ? ' (anulado)' : ''}`, armar: () => registroAPH(a) });
  }
  for (const a of aphs.filter(x => x.estado !== 'BORRADOR')) {   // nunca aclaraciones de un APH reabierto
    for (const c of (a.aclaraciones || []).filter(x => !x.compartidoEn)) {
      lista.push({ tipo: 'aclaracion', id: c.id, aphId: a.id, huella: c.id, estado: 'FINALIZADO',
        texto: `Al APH ${M.numeroAPH(a)}: ${c.texto.slice(0, 40)}`, armar: () => registroAclaracion(a, c) });
    }
  }
  for (const i of invs.filter(invPorEnviar)) {
    lista.push({ tipo: 'inventario', id: i.id, huella: i.huella, estado: i.estado,
      texto: `${i.maquina.codigo} ${i.maquina.placa} · ${fechaCO(i.fecha)}`, armar: () => registroInventario(i) });
  }
  return lista;
}

/** Arma de nuevo los registros de un lote anterior (para reenviarlo). */
async function registrosDeLote(lote) {
  const lista = [];
  for (const r of lote.registros) {
    if (r.tipo === 'aph') {
      const a = await db.obtener('aph', r.id);
      if (a && a.estado !== 'BORRADOR') lista.push({ ...r, huella: a.huella, estado: a.estado, armar: () => registroAPH(a) });
    }
    if (r.tipo === 'aclaracion') {
      const a = await db.obtener('aph', r.aphId);
      const c = a?.aclaraciones?.find(x => x.id === r.id);
      if (c && a.estado !== 'BORRADOR') lista.push({ ...r, huella: c.id, estado: 'FINALIZADO', armar: () => registroAclaracion(a, c) });
    }
    if (r.tipo === 'inventario') {
      const i = await db.obtener('inventario', r.id);
      if (i && i.estado === 'FINALIZADO') lista.push({ ...r, huella: i.huella, estado: i.estado, armar: () => registroInventario(i) });
    }
  }
  return lista;
}

const claveDe = lista => `${ajustes.frase}|${lista.map(x => `${x.tipo}:${x.id}:${x.huella}:${x.estado}`).join(',')}`;

async function prepararArchivo(lista) {
  if (!personaActual()) throw new Error('Elija quién diligencia (Configuración) antes de enviar.');
  const registros = await Promise.all(lista.map(x => x.armar()));
  const archivo = await armarArchivo({ registros, dispositivo: dispositivoCorto(), exportadoPor: personaActual(), frase: ajustes.frase });
  return { ...archivo, lista, acuseEsperado: await codigoAcuse(archivo.lote, ajustes.frase) };
}

/** Marca el lote y sus registros como compartidos en UNA transacción, sólo si siguen siendo la versión enviada. */
async function marcarCompartido(archivo, medio) {
  const en = ahoraISO();
  const resumen = {};
  archivo.lista.forEach(x => { resumen[x.tipo] = (resumen[x.tipo] || 0) + 1; });
  const misma = (reg, x) => { if (!reg || reg.huella !== x.huella || reg.estado !== x.estado) throw new Error('Un registro cambió mientras se enviaba. Vuelva a enviar.'); };
  const cambios = [{ almacen: 'lotes', clave: archivo.lote, fn: () => ({
    lote: archivo.lote, creadoEn: en, nombre: archivo.nombre, medio, resumen, acuse: null, acuseEsperado: archivo.acuseEsperado,
    registros: archivo.lista.map(({ tipo, id, aphId, huella, estado, texto }) => ({ tipo, id, aphId, huella, estado, texto })),
  }) }];
  for (const x of archivo.lista) {
    if (x.tipo === 'aph') cambios.push({ almacen: 'aph', clave: x.id, fn: a => {
      misma(a, x);
      a.envio = { ...a.envio, compartidoEn: a.envio?.compartidoEn || en, lotes: [...(a.envio?.lotes || []), archivo.lote] };
      a.eventos.push({ en, evento: 'compartido', por: personaActual()?.nombre, detalle: { lote: archivo.lote, medio } });
      return a;
    } });
    if (x.tipo === 'aclaracion') cambios.push({ almacen: 'aph', clave: x.aphId, fn: a => {
      const c = a?.aclaraciones?.find(y => y.id === x.id);
      if (!c) throw new Error('Una aclaración ya no existe. Vuelva a enviar.');
      c.compartidoEn = c.compartidoEn || en;
      return a;
    } });
    if (x.tipo === 'inventario') cambios.push({ almacen: 'inventario', clave: x.id, fn: i => {
      misma(i, x);
      i.envio = { ...i.envio, compartidoEn: i.envio?.compartidoEn || en, lotes: [...(i.envio?.lotes || []), archivo.lote] };
      return i;
    } });
  }
  await db.actualizarVarios(cambios);
}

/** Comparte el archivo (o lo descarga si el celular no puede compartir archivos). Llamar directo desde el toque. */
async function compartir(archivo, { soloDescargar = false } = {}) {
  const tamMB = archivo.texto.length / 1048576;
  if (tamMB > LIMITE_MB) aviso(`El archivo pesa ${tamMB.toFixed(1)} MB. Si WhatsApp no lo acepta, envíe los registros en varias veces.`, 'error');
  let resultado;
  try {
    resultado = await entregarArchivo(archivo.nombre, archivo.texto, 'text/plain', { soloDescargar });
  } catch (e) {
    aviso(e.message, 'error');
    return false;
  }
  if (resultado === 'cancelado') { aviso('No se compartió. Sigue pendiente.'); return false; }
  await marcarCompartido(archivo, resultado === 'compartido' ? 'compartir' : 'descarga');
  if (resultado === 'compartido') aviso('Compartido. Verifique que se envió en WhatsApp; cuando el PC lo importe, pida el código de acuse.', 'ok');
  else aviso(esIOS()
    ? 'Archivo guardado. En WhatsApp: + → Documento → Explorar → Descargas, y elija este archivo.'
    : 'Archivo descargado: en WhatsApp, adjunte "Documento" y elija este archivo de Descargas.', 'ok');
  return true;
}

/** Botón que se habilita sólo cuando el archivo ya está cifrado (así share() corre en el mismo toque). */
function botonListo(texto, promesa, alTocar, clase = 'primario grande') {
  const b = h('button', { class: `boton ${clase}`, type: 'button', disabled: true }, 'Preparando archivo cifrado…');
  let archivo = null;
  promesa.then(a => { archivo = a; b.disabled = false; b.textContent = texto; })
    .catch(e => { b.textContent = 'No se pudo preparar'; aviso(e.message, 'error'); });
  b.addEventListener('click', async () => {
    if (!archivo) return;
    b.disabled = true;
    try { await alTocar(archivo); } catch (e) { aviso(e.message, 'error'); } finally { b.disabled = false; }
  });
  return b;
}

export async function vistaEnviar() {
  const lista = await pendientes();
  const lotes = (await db.todos('lotes')).sort((a, b) => b.creadoEn.localeCompare(a.creadoEn));
  const pendienteAcuse = new Set();
  for (const a of await db.todos('aph')) {
    if (a.envio?.compartidoEn && !a.envio?.importadoEn) pendienteAcuse.add(a.id);
    (a.aclaraciones || []).forEach(c => { if (c.compartidoEn && !c.importadoEn) pendienteAcuse.add(c.id); });
  }
  for (const i of await db.todos('inventario')) if (i.envio?.compartidoEn && !i.envio?.importadoEn) pendienteAcuse.add(i.id);
  const esperando = lotes.filter(l => !l.acuse && l.registros.some(r => pendienteAcuse.has(r.id)));
  const persona = personaActual();
  const listo = fraseValida(ajustes.frase) && !!persona;

  if (listo && lista.length && preparado?.clave !== claveDe(lista)) {
    // Se prepara (cifra) apenas se abre la pantalla para que el toque en "Compartir" llame share() de inmediato.
    preparado = { clave: claveDe(lista), promesa: prepararArchivo(lista) };
    preparado.promesa.catch(() => { preparado = null; });
  }

  const tarjetaLote = l => {
    const entrada = h('input', { type: 'text', maxlength: '6', autocapitalize: 'characters', placeholder: 'Código', class: 'acuse-entrada', spellcheck: 'false' });
    const zonaReenvio = h('div', { class: 'botones-fila' });
    zonaReenvio.append(h('button', { class: 'boton chico secundario', type: 'button', onclick: () => {
      const promesa = registrosDeLote(l).then(prepararArchivo);
      zonaReenvio.replaceChildren(
        botonListo('Compartir reenvío', promesa, async archivo => { if (await compartir(archivo)) vistaEnviar(); }, 'chico primario'),
        botonListo('Descargar reenvío', promesa, async archivo => { if (await compartir(archivo, { soloDescargar: true })) vistaEnviar(); }, 'chico secundario'));
    } }, 'Preparar reenvío'));
    return h('div', { class: 'tarjeta-aph' },
      h('div', { class: 'tarjeta-fila' }, h('strong', {}, fechaHoraCO(l.creadoEn)), h('span', { class: 'chip-estado listo' }, `${l.registros.length} registro(s)`)),
      h('div', { class: 'tenue' }, l.registros.map(r => r.texto).join(' · ')),
      h('div', { class: 'tenue' }, `${l.nombre} · ${l.medio === 'descarga' ? 'descargado' : 'compartido'}`),
      h('div', { class: 'acuse' },
        entrada,
        h('button', { class: 'boton chico primario', type: 'button', onclick: async () => {
          const codigo = entrada.value.trim().toUpperCase();
          const esperado = l.acuseEsperado || await codigoAcuse(l.lote, ajustes.frase);
          if (codigo !== esperado) { aviso('Ese código no corresponde a este envío. Revise con el encargado del PC.', 'error'); return; }
          try { await registrarAcuse(l, codigo); } catch (e) { aviso(e.message, 'error'); return; }
          aviso('Acuse confirmado: el PC ya tiene estos registros.', 'ok');
          vistaEnviar();
        } }, 'Confirmar acuse')),
      zonaReenvio);
  };

  const cuerpo = h('div', {},
    !fraseValida(ajustes.frase) && h('div', { class: 'caja-error' }, 'Falta la clave de la estación para cifrar los archivos. ', h('a', { href: '#/config' }, 'Configurarla')),
    !persona && h('div', { class: 'caja-error' }, 'Elija quién diligencia antes de enviar. ', h('a', { href: '#/config' }, 'Configuración')),
    h('section', { class: 'grupo' }, h('h2', {}, 'Por enviar', h('span', { class: 'contador' }, lista.length)),
      lista.length ? h('ul', { class: 'lista-envio' }, lista.map(x => h('li', {}, h('span', { class: `tipo t-${x.tipo}` }, { aph: 'APH', aclaracion: 'Aclaración', inventario: 'Inventario' }[x.tipo]), x.texto)))
        : h('p', { class: 'caja-ok' }, 'Nada pendiente por enviar.'),
      listo && lista.length > 0 && botonListo(`Compartir por WhatsApp (${lista.length})`, preparado.promesa, async archivo => {
        if (await compartir(archivo)) { preparado = null; vistaEnviar(); }
      }),
      // En iPhone el menú Compartir ya trae "Guardar en Archivos": no hace falta el botón de descargar.
      listo && lista.length > 0 && !esIOS() && botonListo('Descargar el archivo (para adjuntarlo a mano)', preparado.promesa, async archivo => {
        if (await compartir(archivo, { soloDescargar: true })) { preparado = null; vistaEnviar(); }
      }, 'secundario'),
      h('p', { class: 'ayuda' }, 'Se arma UN archivo cifrado con todo lo pendiente. Elija WhatsApp y el chat del encargado y confirme el envío en WhatsApp. El encargado lo guarda en el PC y lo importa en "SIGEB Registros".'),
      esIOS() && h('p', { class: 'ayuda' }, 'iPhone: si WhatsApp no aparece en el menú, toque "Más" (···) para activarlo, o elija "Guardar en Archivos" y adjúntelo en WhatsApp con + → Documento.')),
    h('section', { class: 'grupo' }, h('h2', {}, 'Esperando acuse del PC', h('span', { class: 'contador' }, esperando.length)),
      esperando.length ? esperando.map(tarjetaLote) : h('p', { class: 'tenue' }, 'Ningún envío pendiente de confirmar.'),
      h('p', { class: 'ayuda' }, 'Al importar, el PC muestra un código de 6 letras. Escríbalo en el envío correspondiente: así queda constancia de que el PC recibió todo. Si un envío se perdió, use "Preparar reenvío" (no se duplica en el PC).')),
    lotes.some(l => l.acuse) && h('section', { class: 'grupo' }, h('h2', {}, 'Envíos confirmados'),
      lotes.filter(l => l.acuse).slice(0, 10).map(l => h('div', { class: 'novedad-fila' },
        h('span', { class: 'chip-estado subido' }, l.acuse.codigo),
        h('div', {}, h('strong', {}, fechaHoraCO(l.creadoEn)), h('div', { class: 'tenue' }, `${l.registros.length} registro(s) · acuse ${fechaHoraCO(l.acuse.en)}`))))));
  pantalla({ titulo: 'Enviar al PC', subtitulo: ajustes.dispositivo?.nombre, cuerpo, pestana: 'enviar' });
}

/** Acuse del PC: lote y registros en UNA transacción. */
async function registrarAcuse(lote, codigo) {
  const en = ahoraISO();
  const cambios = [{ almacen: 'lotes', clave: lote.lote, fn: l => ({ ...l, acuse: { codigo, en } }) }];
  for (const r of lote.registros) {
    if (r.tipo === 'aph') cambios.push({ almacen: 'aph', clave: r.id, fn: a => (a ? (a.envio = { ...a.envio, importadoEn: a.envio?.importadoEn || en }, a) : null) });
    if (r.tipo === 'aclaracion') cambios.push({ almacen: 'aph', clave: r.aphId, fn: a => {
      const c = a?.aclaraciones?.find(y => y.id === r.id);
      if (!c) return null;
      c.importadoEn = c.importadoEn || en;
      return a;
    } });
    if (r.tipo === 'inventario') cambios.push({ almacen: 'inventario', clave: r.id, fn: i => (i ? (i.envio = { ...i.envio, importadoEn: i.envio?.importadoEn || en }, i) : null) });
  }
  await db.actualizarVarios(cambios);
  await pintarIndicador();
}
