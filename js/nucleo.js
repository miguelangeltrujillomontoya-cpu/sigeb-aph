// Estado compartido entre pantallas: ajustes del celular, persona que diligencia y el marco de cada pantalla.
import { h } from './util.js';
import * as db from './db.js';
import * as C from './catalogos.js';
import { esIOS, enPantallaInicio } from './plataforma.js';

export const raiz = document.getElementById('app');
export const ajustes = {};

export async function leerAjustes() {
  Object.assign(ajustes, {
    dispositivo: await db.leerConfig('dispositivo', null),
    ambulancia: await db.leerConfig('ambulancia', 'PTT-511'),
    personaId: await db.leerConfig('persona_actual', null),
    firmaMedicoRegistrada: await db.leerConfig('firma_medico_registrada', true),
    frase: await db.leerConfig('frase_estacion', ''),
  });
  return ajustes;
}

export const personaActual = () => (ajustes.personaId ? C.instantanea(C.buscar(ajustes.personaId)) : null);
export const dispositivoCorto = () => ({ id: ajustes.dispositivo?.id, nombre: ajustes.dispositivo?.nombre, codigo: ajustes.dispositivo?.codigo });

// ---- Pendientes de envío --------------------------------------------------------------------

export const aphPorEnviar = a => ['FINALIZADO', 'ANULADO'].includes(a.estado) && !a.envio?.compartidoEn;
export const invPorEnviar = i => i.estado === 'FINALIZADO' && !i.envio?.compartidoEn;
export const sinAcuse = r => !!r.envio?.compartidoEn && !r.envio?.importadoEn;

export async function contarPendientes() {
  const aphs = await db.todos('aph');
  const invs = await db.todos('inventario');
  const n = {
    aph: aphs.filter(aphPorEnviar).length,
    aclaracion: aphs.reduce((t, a) => t + (a.aclaraciones || []).filter(x => !x.compartidoEn).length, 0),
    inventario: invs.filter(invPorEnviar).length,
    sinAcuse: aphs.filter(sinAcuse).length + invs.filter(sinAcuse).length,
  };
  n.total = n.aph + n.aclaracion + n.inventario;
  return n;
}

// ---- Marco de pantalla ------------------------------------------------------------------------

const PESTANAS = [['aph', 'APH', '#/'], ['inventarios', 'Inventarios', '#/inventarios'], ['enviar', 'Enviar', '#/enviar']];

/** pestana: 'aph' | 'inventarios' | 'enviar' muestra las pestañas principales. */
export function pantalla({ titulo, subtitulo, atras, cuerpo, pie, clase = '', pestana = null }) {
  raiz.className = clase;
  raiz.replaceChildren(
    h('header', { class: 'barra' },
      atras ? h('a', { class: 'barra-atras', href: atras, 'aria-label': 'Volver' }, '‹') : h('span', { class: 'barra-logo' }, 'APH'),
      h('div', { class: 'barra-titulo' }, h('div', {}, titulo), subtitulo && h('div', { class: 'barra-sub' }, subtitulo)),
      h('a', { class: 'indicador', id: 'indicador', href: '#/enviar', 'aria-label': 'Pendientes por enviar' })),
    ...(pestana ? [h('nav', { class: 'pestanas-principales' }, PESTANAS.map(([id, texto, href]) =>
      h('a', { href, class: id === pestana ? 'activa' : '', 'aria-current': id === pestana ? 'page' : null, id: `pestana-${id}` }, texto)))] : []),
    h('main', { class: 'contenido' }, avisoInstalar(pestana), cuerpo),
    ...(pie ? [h('footer', { class: 'pie' }, pie)] : []));
  medirBarra();
  pintarIndicador();
}

/** Alto real del encabezado (en iPhone crece con la barra de estado): las barras pegajosas van debajo. */
function medirBarra() {
  const barra = raiz.querySelector('.barra');
  if (barra) document.documentElement.style.setProperty('--alto-barra', `${barra.offsetHeight}px`);
}
window.addEventListener('resize', medirBarra);
window.addEventListener('orientationchange', () => setTimeout(medirBarra, 300));

/**
 * En iPhone, los datos de Safari y los del ícono de la pantalla de inicio son distintos, y Safari puede borrar los
 * de un sitio que no se usa en 7 días. Por eso, si la app está abierta en Safari, se pide instalarla.
 */
function avisoInstalar(pestana) {
  if (!pestana || !esIOS() || enPantallaInicio()) return null;
  return h('div', { class: 'aviso-instalar' },
    h('strong', {}, 'Instale la app en este iPhone antes de usarla'),
    h('ol', {},
      h('li', {}, 'Toque el botón Compartir de Safari (el cuadrado con la flecha hacia arriba).'),
      h('li', {}, 'Elija "Agregar a pantalla de inicio" y luego "Agregar".'),
      h('li', {}, 'Abra siempre la app desde el ícono APH, no desde Safari.')),
    h('p', {}, 'Lo que se guarde aquí en Safari no pasa al ícono, y Safari lo puede borrar si no se usa en 7 días.'));
}

export async function pintarIndicador() {
  const el = document.getElementById('indicador');
  if (!el) return;
  const n = await contarPendientes();
  let clase = 'ok', texto = 'Al día';
  if (n.total) { clase = 'pendiente'; texto = `${n.total} por enviar`; }
  else if (n.sinAcuse) { clase = 'trabajando'; texto = `${n.sinAcuse} sin acuse`; }
  el.className = `indicador ${clase}`;
  el.replaceChildren(h('span', { class: 'punto' }), h('span', { class: 'indicador-texto' }, texto));
  const p = document.getElementById('pestana-enviar');
  if (p) p.textContent = n.total ? `Enviar (${n.total})` : 'Enviar';
}
