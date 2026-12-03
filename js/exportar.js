// Arma y cifra el archivo SIGEB-EXPORT v1 (ver docs/FORMATO_EXPORTACION.md).
// Sin DOM: también corre en Node (pruebas/generar_lote_prueba.mjs) para comprobar que el PC lo lee.
import { jsonCanonico, sha256, uuid } from './util.js';

export const CABECERA = 'SIGEB-EXPORT v1';
export const ITERACIONES = 300000;
const enc = new TextEncoder();

function aBase64(bytes) {
  let s = '';
  const b = new Uint8Array(bytes);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function deBase64(texto) {
  const s = atob(texto);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}
function base32(bytes) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, valor = 0, out = '';
  for (const byte of new Uint8Array(bytes)) {
    valor = (valor << 8) | byte; bits += 8;
    while (bits >= 5) { out += A[(valor >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += A[(valor << (5 - bits)) & 31];
  return out;
}

async function derivarClave(frase, sal, iteraciones, usos) {
  const base = await crypto.subtle.importKey('raw', enc.encode(frase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: sal, iterations: iteraciones, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, usos);
}

/** Frase aleatoria XXXX-XXXX-XXXX-XXXX (80 bits). */
export function generarFrase() {
  return base32(crypto.getRandomValues(new Uint8Array(10))).match(/.{4}/g).join('-');
}

/** La frase se usa sin espacios a los lados y en MAYÚSCULAS (igual en el PC). */
const normalizar = f => String(f || '').trim().toUpperCase();
export const fraseValida = f => normalizar(f).length >= 12;

/** Código de acuse que muestra el PC al importar el lote (6 caracteres). */
export async function codigoAcuse(lote, frase) {
  const h = await crypto.subtle.digest('SHA-256', enc.encode(`${lote}:${normalizar(frase)}`));
  return base32(h).slice(0, 6);
}

export const huellaDe = obj => sha256(jsonCanonico(obj));

/** Huella de un registro que no es APH: todo el registro menos la propia huella. */
export async function conHuella(registro) {
  const { huella, ...resto } = registro;
  return { ...resto, huella: await huellaDe(resto) };
}

// ---- Registros ------------------------------------------------------------------------------

export function registroAPH(aph) {
  return {
    tipo: 'aph',
    id: aph.id,
    consecutivo: String(aph.datos?.servicio?.consecutivo ?? '').trim(),
    referencia: aph.referencia,
    estado: aph.estado === 'ANULADO' ? 'ANULADO' : 'FINALIZADO',
    esquema_version: aph.esquemaVersion,
    dispositivo: aph.dispositivo,
    creado_por: aph.creadoPor,
    creado_en: aph.creadoEn,
    finalizado_en: aph.finalizadoEn || null,
    anulado_en: aph.anuladoEn || null,
    motivo_anulacion: aph.motivoAnulacion || null,
    huella: aph.huella,                       // SHA-256 canónico de datos, congelado al finalizar/anular
    datos: aph.datos,
    secciones: aph.secciones || {},
    cambios: aph.cambios || [],
    eventos: aph.eventos || [],
  };
}

export function registroAclaracion(aph, a) {
  return conHuella({
    tipo: 'aclaracion', id: a.id, aph_id: aph.id,
    // El consecutivo se congela al crear la aclaración: la huella no cambia si el APH se corrige después.
    consecutivo: String(a.consecutivo ?? aph.datos?.servicio?.consecutivo ?? '').trim(),
    texto: a.texto, autor: a.autor || '', creado_en: a.creadoEn,
  });
}

// ---- Archivo ----------------------------------------------------------------------------------

/**
 * Arma el archivo cifrado. registros: lista ya en formato de exportación.
 * Devuelve { lote, nombre, texto }.
 */
export async function armarArchivo({ registros, dispositivo, exportadoPor, frase, iteraciones = ITERACIONES, ahora = new Date() }) {
  if (!fraseValida(frase)) throw new Error('Configure la clave de la estación (mínimo 12 caracteres).');
  if (!registros.length) throw new Error('No hay registros para enviar.');
  const lote = uuid();
  const generadoEn = ahora.toISOString();
  const contenido = JSON.stringify({ lote, generado_en: generadoEn, dispositivo, exportado_por: exportadoPor, registros });
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = `${CABECERA}|${lote}`;
  const clave = await derivarClave(normalizar(frase), sal, iteraciones, ['encrypt']);
  const cifrado = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, clave, enc.encode(contenido));
  const resumen = {};
  registros.forEach(r => { resumen[r.tipo] = (resumen[r.tipo] || 0) + 1; });
  const sobre = {
    formato: 'sigeb-export', version: 1, lote, generado_en: generadoEn,
    dispositivo: { id: dispositivo?.id, nombre: dispositivo?.nombre, codigo: dispositivo?.codigo },
    resumen,
    kdf: { alg: 'PBKDF2-SHA256', iteraciones, sal: aBase64(sal) },
    cifra: { alg: 'AES-256-GCM', iv: aBase64(iv), aad },
    datos: aBase64(cifrado),
  };
  const dos = n => String(n).padStart(2, '0');
  const sello = `${ahora.getFullYear()}${dos(ahora.getMonth() + 1)}${dos(ahora.getDate())}-${dos(ahora.getHours())}${dos(ahora.getMinutes())}`;
  return {
    lote,
    nombre: `SIGEB_${dispositivo?.codigo || 'CEL'}_${sello}_${registros.length}reg.txt`,
    texto: `${CABECERA}\n${JSON.stringify(sobre)}\n`,
  };
}

/** Lo contrario de armarArchivo (para pruebas y para revisar un archivo en el celular). */
export async function leerArchivo(texto, frase) {
  const [cabecera, json] = texto.split(/\r?\n/);
  if (cabecera.trim() !== CABECERA) throw new Error('No es un archivo SIGEB-EXPORT v1');
  const sobre = JSON.parse(json);
  const clave = await derivarClave(normalizar(frase), deBase64(sobre.kdf.sal), sobre.kdf.iteraciones, ['decrypt']);
  const plano = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: deBase64(sobre.cifra.iv), additionalData: enc.encode(sobre.cifra.aad) }, clave, deBase64(sobre.datos));
  return { sobre, contenido: JSON.parse(new TextDecoder().decode(plano)) };
}
