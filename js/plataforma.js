// Diferencias entre iPhone (Safari / WebKit) y Android (Chrome).
import { descargar } from './util.js';

/** iPhone, iPod o iPad (los iPad nuevos se presentan como "MacIntel" con pantalla táctil). */
export const esIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** La app se abrió desde el ícono de la pantalla de inicio (no desde una pestaña del navegador). */
export const enPantallaInicio = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

/**
 * Entrega un archivo al usuario: menú "Compartir" del sistema si se puede (en iPhone incluye WhatsApp y
 * "Guardar en Archivos"); si no, descarga. Devuelve 'compartido' | 'descargado' | 'cancelado'.
 * Sólo se pasan archivos (sin title/text): algunas apps, como WhatsApp en iPhone, toman el texto y dejan el archivo.
 * Debe llamarse directo desde el toque del usuario.
 */
export async function entregarArchivo(nombre, texto, tipo = 'text/plain', { soloDescargar = false } = {}) {
  const file = typeof File === 'function' ? new File([texto], nombre, { type: tipo }) : null;
  if (!soloDescargar && file && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'compartido';
    } catch (e) {
      if (e.name === 'AbortError') return 'cancelado';
      throw new Error('No se pudo abrir el menú de compartir. Use la opción de descargar.');
    }
  }
  descargar(nombre, texto, tipo);
  return 'descargado';
}
