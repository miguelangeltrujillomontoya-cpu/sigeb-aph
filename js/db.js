// Almacenamiento local en IndexedDB. Una escritura se da por guardada sólo cuando la transacción termina.

const NOMBRE = 'sigeb_aph';
const VERSION = 2;
let promesa;

/**
 * Safari (WebKit) a veces no responde la primera vez que se abre IndexedDB después de arrancar: consultar la lista de
 * bases hasta que conteste lo "despierta" (mismo arreglo que usa la librería idb-keyval). En Chrome no hace nada.
 */
function despertarIndexedDB() {
  const esSafari = /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Android|CriOS/.test(navigator.userAgent);
  if (!esSafari || !indexedDB.databases) return Promise.resolve();
  let reloj;
  return new Promise(listo => {
    const intentar = () => indexedDB.databases().finally(listo);
    reloj = setInterval(intentar, 100);
    intentar();
  }).finally(() => clearInterval(reloj));
}

function abrir() {
  if (!promesa) {
    promesa = despertarIndexedDB().then(() => abrirUnaVez()).catch(e => {
      // Un segundo intento cubre el "Connection to Indexed Database server lost" de algunas versiones de iOS.
      console.warn('IndexedDB, reintento:', e);
      return new Promise(r => setTimeout(r, 300)).then(abrirUnaVez);
    });
    promesa.catch(() => { promesa = null; });
  }
  return promesa;
}

function abrirUnaVez() {
  return new Promise((resolver, rechazar) => {
      const r = indexedDB.open(NOMBRE, VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('aph')) {
          db.createObjectStore('aph', { keyPath: 'id' }).createIndex('estado', 'estado');
        }
        if (!db.objectStoreNames.contains('catalogo')) {
          db.createObjectStore('catalogo', { keyPath: 'id' }).createIndex('tipo', 'tipo');
        }
        if (!db.objectStoreNames.contains('config')) {
          db.createObjectStore('config', { keyPath: 'clave' });
        }
        // v2: inventarios diarios y lotes enviados por WhatsApp
        if (!db.objectStoreNames.contains('inventario')) {
          db.createObjectStore('inventario', { keyPath: 'id' }).createIndex('estado', 'estado');
        }
        if (!db.objectStoreNames.contains('lotes')) {
          db.createObjectStore('lotes', { keyPath: 'lote' });
        }
      };
      r.onsuccess = () => {
        const db = r.result;
        // Si otra pestaña actualiza la base, ésta se cierra para no bloquearla (se recarga al volver).
        db.onversionchange = () => { db.close(); promesa = null; };
        // iPhone: Safari puede cerrar la conexión al volver del segundo plano; la próxima operación reconecta.
        db.onclose = () => { promesa = null; };
        resolver(db);
      };
      r.onerror = () => rechazar(r.error);
      r.onblocked = () => rechazar(new Error('Cierre las otras pestañas de la app y vuelva a abrirla.'));
    });
}

const conexionPerdida = e => !!e && (e.name === 'InvalidStateError' || e.name === 'UnknownError' || e.name === 'ConexionPerdida'
  || /connection|closing|closed/i.test(e.message || ''));

/** Ejecuta fn(db). Si la conexión se perdió (iPhone al volver del segundo plano), reconecta y reintenta una vez. */
async function usar(fn) {
  try {
    return await fn(await abrir());
  } catch (e) {
    if (!conexionPerdida(e)) throw e;
    console.warn('IndexedDB: se reconecta', e);
    promesa = null;
    return fn(await abrir());
  }
}

/** Error al abortar una transacción: el propio (validación), falta de espacio o conexión perdida. */
function errorDeTransaccion(t, propio) {
  if (propio) return propio;
  if (t.error?.name === 'QuotaExceededError') {
    return new Error('El celular no tiene espacio para guardar. Envíe los registros pendientes y libere espacio; lo escrito sigue en pantalla.');
  }
  if (t.error) return t.error;
  return Object.assign(new Error('Se perdió la conexión con la base del celular'), { name: 'ConexionPerdida' });
}

function pedir(r) {
  return new Promise((resolver, rechazar) => {
    r.onsuccess = () => resolver(r.result);
    r.onerror = () => rechazar(r.error);
  });
}

function escribir(almacen, fn) {
  return usar(db => new Promise((resolver, rechazar) => {
    const t = db.transaction(almacen, 'readwrite');
    fn(t.objectStore(almacen));
    t.oncomplete = () => resolver();
    t.onabort = () => rechazar(errorDeTransaccion(t));
  }));
}

export function obtener(almacen, clave) {
  return usar(db => pedir(db.transaction(almacen).objectStore(almacen).get(clave)));
}

export function todos(almacen, indice, valor) {
  return usar(db => {
    const s = db.transaction(almacen).objectStore(almacen);
    return pedir(indice ? s.index(indice).getAll(valor) : s.getAll());
  });
}

export function guardar(almacen, obj) {
  return escribir(almacen, s => s.put(obj)).then(() => obj);
}

export function guardarVarios(almacen, objs) {
  return escribir(almacen, s => objs.forEach(o => s.put(o)));
}

/**
 * Lee, modifica y escribe un registro en UNA sola transacción (así dos procesos —p. ej. la subida en segundo
 * plano y la pantalla— no se pisan). fn recibe la copia actual (o undefined) y devuelve el registro nuevo;
 * si devuelve null/undefined no se escribe nada; si lanza un error, la transacción se cancela.
 * fn debe ser síncrona.
 */
export function actualizar(almacen, clave, fn) {
  return usar(db => new Promise((resolver, rechazar) => {
    const t = db.transaction(almacen, 'readwrite');
    const s = t.objectStore(almacen);
    let resultado, error;
    const r = s.get(clave);
    r.onsuccess = () => {
      try {
        const nuevo = fn(r.result);
        if (nuevo === undefined || nuevo === null) { resultado = r.result; return; }
        s.put(nuevo);
        resultado = nuevo;
      } catch (e) {
        error = e;
        t.abort();
      }
    };
    t.oncomplete = () => resolver(resultado);
    t.onabort = () => rechazar(errorDeTransaccion(t, error));
  }));
}

/**
 * Varias actualizaciones en UNA transacción (todo o nada). cambios: [{ almacen, clave, fn }], fn síncrona como en
 * actualizar(). Si varios cambios tocan el mismo registro se aplican en orden sobre la misma copia.
 */
export function actualizarVarios(cambios) {
  const grupos = new Map();
  for (const c of cambios) {
    const k = `${c.almacen}\u0000${c.clave}`;
    if (!grupos.has(k)) grupos.set(k, { almacen: c.almacen, clave: c.clave, fns: [] });
    grupos.get(k).fns.push(c.fn);
  }
  const almacenes = [...new Set(cambios.map(c => c.almacen))];
  return usar(db => new Promise((resolver, rechazar) => {
    const t = db.transaction(almacenes, 'readwrite');
    let error;
    for (const g of grupos.values()) {
      const s = t.objectStore(g.almacen);
      const r = s.get(g.clave);
      r.onsuccess = () => {
        if (error) return;
        try {
          let valor = r.result, cambio = false;
          for (const fn of g.fns) {
            const n = fn(valor);
            if (n !== undefined && n !== null) { valor = n; cambio = true; }
          }
          if (cambio) s.put(valor);
        } catch (e) {
          error = e;
          t.abort();
        }
      };
    }
    t.oncomplete = () => resolver();
    t.onabort = () => rechazar(errorDeTransaccion(t, error));
  }));
}

export function borrar(almacen, clave) {
  return escribir(almacen, s => s.delete(clave));
}

export async function leerConfig(clave, defecto = null) {
  const r = await obtener('config', clave);
  return r ? r.valor : defecto;
}

export function guardarConfig(clave, valor) {
  return guardar('config', { clave, valor });
}

/** Todo lo local, para el respaldo manual. */
export async function volcado() {
  return {
    exportado_en: new Date().toISOString(),
    aph: await todos('aph'),
    inventario: await todos('inventario'),
    lotes: await todos('lotes'),
    catalogo: await todos('catalogo'),
    config: (await todos('config')).filter(c => !['frase_estacion'].includes(c.clave)),
  };
}
