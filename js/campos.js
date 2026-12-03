// Pinta los campos del formulario a partir del esquema.
// ctx: { aph, soloLectura, fijar(ruta, valor, {confirmado}), repintar(), firmarTripulante(p), firmarMedico(), config }
import { h, ahoraHM, fechaHoraCO, pesos } from './util.js';
import * as M from './modelo.js';
import * as C from './catalogos.js';
import { capturarFirma } from './ui.js';

let contadorListas = 0;

export function pintarSeccion(sec, ctx) {
  const cont = h('div', { class: 'campos' });
  let grupo = null;
  for (const def of sec.campos) {
    if (!M.visible(ctx.aph, def)) continue;
    if (def.grupo && def.grupo !== grupo) { cont.append(h('div', { class: 'subtitulo' }, def.grupo)); }
    grupo = def.grupo || (def.ancho === 'quinto' ? grupo : null);
    cont.append(pintarCampo(sec, def, ctx));
  }
  return cont;
}

function envoltura(def, ruta, ctx, control, extra) {
  const oblig = M.esObligatorio(ctx.aph, def);
  const faltante = oblig && M.vacio(ctx.aph, def, M.valor(ctx.aph, ruta));
  return h('div', { class: `campo ancho-${def.ancho || 'completo'} ${faltante && !ctx.soloLectura ? 'falta' : ''}`, 'data-ruta': ruta },
    h('label', { class: 'etiqueta', for: `c-${ruta}` }, def.etiqueta, oblig && h('span', { class: 'oblig', title: 'Obligatorio' }, ' *')),
    control,
    extra,
    def.ayuda && h('div', { class: 'ayuda' }, def.ayuda));
}

function pintarCampo(sec, def, ctx) {
  const ruta = `${sec.id}.${def.id}`;
  const v = M.valor(ctx.aph, ruta);
  const ro = ctx.soloLectura;
  const fijar = (val, confirmado = true) => ctx.fijar(ruta, val, { confirmado });

  switch (def.tipo) {
    case 'texto': case 'tel': case 'numero': case 'fecha': case 'hora':
      return envoltura(def, ruta, ctx, entrada(def, v, ro, fijar, `c-${ruta}`), botonesExtra(def, ruta, ctx));
    case 'lista':
      return envoltura(def, ruta, ctx, entradaLista(def, v, ro, fijar, `c-${ruta}`), botonesExtra(def, ruta, ctx));
    case 'textolargo': {
      const t = h('textarea', { id: `c-${ruta}`, rows: def.filas || 3, placeholder: def.placeholder || '', disabled: ro });
      t.value = v ?? '';
      t.addEventListener('input', () => fijar(t.value, false));
      t.addEventListener('change', () => fijar(t.value, true));
      return envoltura(def, ruta, ctx, t);
    }
    case 'opcion': case 'sino':
      return envoltura(def, ruta, ctx, chips(def.tipo === 'sino' ? ['SI', 'NO'] : def.opciones, v, ro, fijar, false));
    case 'multiopcion':
      return envoltura(def, ruta, ctx, chips(def.opciones, v || [], ro, fijar, true));
    case 'persona':
      return envoltura(def, ruta, ctx, selectorPersona(def, v, ro, fijar, ctx, `c-${ruta}`));
    case 'tabla':
      return envoltura(def, ruta, ctx, tabla(def, v || [], ro, fijar, ctx, ruta));
    case 'sistemas':
      return envoltura(def, ruta, ctx, sistemas(def, v || {}, ro, fijar));
    case 'escala':
      return envoltura(def, ruta, ctx, escala(def, v || {}, ro, fijar));
    case 'firma':
      return envoltura(def, ruta, ctx, firma(def, ruta, v, ro, ctx));
    case 'medico':
      return envoltura(def, ruta, ctx, medico(def, ruta, v, ro, ctx));
    case 'firmasTripulacion':
      return envoltura(def, ruta, ctx, firmasTripulacion(ctx));
    case 'info':
      return h('div', { class: 'campo ancho-completo' }, h('div', { class: 'etiqueta' }, def.etiqueta),
        h('div', { class: 'texto-legal', 'data-texto': def.texto }, textoLegal(def.texto, ctx.aph)));
    default:
      return h('div', {}, `Tipo desconocido: ${def.tipo}`);
  }
}

function entrada(def, v, ro, fijar, id) {
  const tipo = { texto: 'text', tel: 'tel', numero: 'number', fecha: 'date', hora: 'time' }[def.tipo] || 'text';
  const i = h('input', {
    id, type: tipo, disabled: ro, placeholder: def.placeholder || '',
    inputmode: def.inputmode || (def.tipo === 'numero' ? 'decimal' : null),
    min: def.min, max: def.max, step: def.paso || (def.tipo === 'numero' ? 'any' : null),
    autocapitalize: def.mayusculas ? 'characters' : null,
  });
  i.value = v ?? '';
  const leer = () => {
    if (def.tipo === 'numero') return i.value === '' ? '' : Number(i.value);
    return def.mayusculas ? i.value.toUpperCase() : i.value;
  };
  i.addEventListener('input', () => { fijar(leer(), false); marcarRango(i, def); });
  i.addEventListener('change', () => { if (def.mayusculas) i.value = i.value.toUpperCase(); fijar(leer(), true); });
  marcarRango(i, def);
  if (def.tipo === 'hora' && !ro) {
    return h('div', { class: 'con-boton' }, i,
      h('button', { type: 'button', class: 'boton chico', onclick: () => { i.value = ahoraHM(); fijar(i.value, true); } }, 'Ahora'));
  }
  return i;
}

function marcarRango(i, def) {
  let mal = false;
  if (def.tipo === 'numero' && i.value !== '') {
    const n = Number(i.value);
    mal = (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max);
  }
  if (def.patron && i.value) mal = !new RegExp(def.patron).test(i.value);
  i.classList.toggle('fuera-rango', mal);
}

function entradaLista(def, v, ro, fijar, id) {
  const opciones = def.catalogo ? C.sugerencias(def.catalogo) : def.lista ? M.esquema().listas[def.lista] : def.opciones || [];
  const idLista = `dl-${++contadorListas}`;
  const i = h('input', { id, type: 'text', list: idLista, disabled: ro, placeholder: def.placeholder || 'Escriba o elija…', autocomplete: 'off' });
  i.value = v ?? '';
  i.addEventListener('input', () => fijar(i.value, false));
  i.addEventListener('change', () => fijar(i.value.trim(), true));
  return h('div', {}, i, h('datalist', { id: idLista }, opciones.map(o => h('option', { value: o }))));
}

function botonesExtra(def, ruta, ctx) {
  if (!def.copiar || ctx.soloLectura) return null;
  return h('button', { type: 'button', class: 'enlace', onclick: () => {
    const v = M.valor(ctx.aph, def.copiar.de);
    if (v === undefined || v === '') return;
    ctx.fijar(ruta, v, { confirmado: true });
    ctx.repintar();
  } }, `↳ ${def.copiar.texto}`);
}

function chips(opciones, v, ro, fijar, multiple) {
  const cont = h('div', { class: 'chips', role: multiple ? 'group' : 'radiogroup' });
  for (const o of opciones) {
    const activo = multiple ? v.includes(o) : v === o;
    cont.append(h('button', {
      type: 'button', class: `chip ${activo ? 'activo' : ''}`, disabled: ro,
      'aria-pressed': String(activo),
      onclick: () => {
        if (multiple) fijar(activo ? v.filter(x => x !== o) : [...v, o]);
        else fijar(activo ? '' : o);
      },
    }, o));
  }
  return cont;
}

function selectorPersona(def, v, ro, fijar, ctx, id) {
  let personas = def.deTripulacion ? M.tripulacion(ctx.aph).map(p => C.buscar(p.id) || p) : C.personasPara(def.rol);
  const s = h('select', { id, disabled: ro },
    h('option', { value: '' }, def.obligatorio ? '— Elija —' : '— Ninguno —'),
    personas.map(p => h('option', { value: p.id }, C.etiqueta(p) || p.nombre)));
  if (v && v.id && !personas.some(p => p.id === v.id)) s.append(h('option', { value: v.id }, v.nombre));
  s.value = v?.id || '';
  s.addEventListener('change', () => {
    const p = C.buscar(s.value) || personas.find(x => x.id === s.value);
    fijar(s.value ? C.instantanea(p) : null);
  });
  return s;
}

function tabla(def, filas, ro, fijar, ctx, ruta) {
  const cont = h('div', { class: 'tabla' });
  const totalEl = h('strong', {});
  const sumar = () => { totalEl.textContent = pesos(filas.reduce((a, f) => a + (Number(f[def.total]) || 0), 0)); };
  filas.forEach((fila, idx) => {
    const tarjeta = h('div', { class: 'fila-tabla' },
      h('div', { class: 'fila-cabeza' }, h('span', {}, `${idx + 1}.`),
        !ro && (filas.length > (def.filasMin || 0)) && h('button', { type: 'button', class: 'enlace peligro', onclick: () => {
          fijar(filas.filter((_, i) => i !== idx)); ctx.repintar();
        } }, 'Quitar')));
    const celdas = h('div', { class: 'fila-celdas' });
    for (const col of def.columnas) {
      const fijarCelda = (val, confirmado = true) => {
        const nuevas = filas.map((f, i) => (i === idx ? { ...f, [col.id]: val } : f));
        const antes = nuevas[idx].valor;
        if (def.id === 'items' && confirmado && (col.id === 'detalle' || col.id === 'cantidad')) precioAutomatico(nuevas[idx]);
        filas = nuevas;
        fijar(nuevas, confirmado);
        if (def.total) sumar();
        if (nuevas[idx].valor !== antes) ctx.repintar();
      };
      const idCelda = `c-${ruta}-${idx}-${col.id}`;
      const control = col.tipo === 'lista' ? entradaLista(col, fila[col.id], ro, fijarCelda, idCelda)
        : col.tipo === 'textolargo' ? (() => {
          const t = h('textarea', { id: idCelda, rows: 3, disabled: ro }); t.value = fila[col.id] ?? '';
          t.addEventListener('input', () => fijarCelda(t.value, false));
          t.addEventListener('change', () => fijarCelda(t.value, true));
          return t;
        })()
        : entrada(col, fila[col.id], ro, fijarCelda, idCelda);
      celdas.append(h('label', { class: `celda celda-${col.tipo}` }, h('span', { class: 'etiqueta-celda' }, col.etiqueta), control));
    }
    tarjeta.append(celdas);
    cont.append(tarjeta);
  });
  if (!filas.length) cont.append(h('div', { class: 'vacio' }, ro ? '—' : 'Sin registros.'));
  if (def.total) { sumar(); cont.append(h('div', { class: 'total' }, 'Total: ', totalEl)); }
  if (!ro) {
    cont.append(h('button', { type: 'button', class: 'boton secundario', onclick: () => {
      fijar([...filas, M.filaNueva(ctx.aph, def)]); ctx.repintar();
    } }, `+ ${def.textoAgregar || 'Agregar'}`));
  }
  return cont;
}

function precioAutomatico(fila) {
  const ins = C.lista('insumos').find(i => i.nombre === fila.detalle);
  if (ins && Number(ins.valor) > 0) fila.valor = (Number(fila.cantidad) || 1) * Number(ins.valor);
}

function sistemas(def, v, ro, fijar) {
  const cont = h('div', { class: 'sistemas' });
  if (!ro) {
    cont.append(h('button', { type: 'button', class: 'boton chico', onclick: () => {
      const n = { ...v };
      def.items.forEach(i => { if (!n[i.id]?.estado) n[i.id] = { estado: 'Normal' }; });
      fijar(n);
    } }, 'Marcar el resto como Normal'));
  }
  for (const it of def.items) {
    const e = v[it.id] || {};
    const fila = h('div', { class: 'sistema' },
      h('span', { class: 'sistema-nombre' }, it.etiqueta),
      h('div', { class: 'chips compacto' }, ['Normal', 'Anormal'].map(o => h('button', {
        type: 'button', class: `chip ${e.estado === o ? 'activo' : ''} ${o === 'Anormal' ? 'alerta' : ''}`, disabled: ro,
        onclick: () => fijar({ ...v, [it.id]: { ...e, estado: e.estado === o ? '' : o } }),
      }, o))));
    if (e.estado === 'Anormal') {
      const t = h('input', { type: 'text', placeholder: 'Hallazgo', disabled: ro });
      t.value = e.hallazgo || '';
      t.addEventListener('change', () => fijar({ ...v, [it.id]: { ...e, hallazgo: t.value } }));
      fila.append(t);
    }
    cont.append(fila);
  }
  return cont;
}

function escala(def, v, ro, fijar) {
  const opciones = M.esquema().listas[def.lista];
  return h('div', { class: 'escala' }, def.preguntas.map(p => h('div', { class: 'pregunta' },
    h('div', { class: 'pregunta-texto' }, p.etiqueta),
    h('div', { class: 'chips compacto' }, opciones.map(o => h('button', {
      type: 'button', class: `chip ${v[p.id] === o ? 'activo' : ''}`, disabled: ro,
      onclick: () => fijar({ ...v, [p.id]: v[p.id] === o ? '' : o }),
    }, o))))));
}

export function vistaFirma(f, pie) {
  if (!f || !f.png) return null;
  return h('div', { class: 'firma-vista' }, h('img', { src: f.png, alt: 'Firma' }),
    h('div', { class: 'firma-pie' }, pie || '', f.en && ` · ${fechaHoraCO(f.en)}`,
      f.modo && ` · ${f.modo === 'pin' ? 'firma registrada + PIN' : 'firmó en pantalla'}`));
}

function firma(def, ruta, v, ro, ctx) {
  const cont = h('div', { class: 'firma-campo' });
  if (v && v.png) cont.append(vistaFirma(v));
  if (!ro) {
    cont.append(h('button', { type: 'button', class: `boton ${v?.png ? 'secundario' : 'primario'}`, onclick: async () => {
      const nombre = ruta === 'autorizacion.firma' ? M.valor(ctx.aph, 'autorizacion.nombre') || '' : '';
      const png = await capturarFirma({ titulo: def.etiqueta, nombre });
      if (!png) return;
      await ctx.firmar(ruta, { png, modo: 'pantalla', nombre });
    } }, v?.png ? 'Volver a firmar' : 'Firmar en pantalla'));
  }
  return cont;
}

function medico(def, ruta, v, ro, ctx) {
  const cont = h('div', { class: 'medico-campo' });
  if (v && v.nombre) {
    cont.append(h('div', { class: 'tarjeta-medico' },
      h('div', {}, h('strong', {}, v.nombre)),
      h('div', { class: 'tenue' }, [v.cargo, v.registro && `Registro ${v.registro}`, v.institucion].filter(Boolean).join(' · ')),
      vistaFirma(v.firma)));
  }
  if (!ro) {
    cont.append(h('div', { class: 'botones-fila' },
      h('button', { type: 'button', class: 'boton primario', onclick: () => ctx.firmarMedico('registrado') }, v?.nombre ? 'Cambiar médico' : 'Elegir médico registrado'),
      h('button', { type: 'button', class: 'boton secundario', onclick: () => ctx.firmarMedico('nuevo') }, 'Otro médico (firma en pantalla)')));
  }
  return cont;
}

function firmasTripulacion(ctx) {
  const firmas = M.valor(ctx.aph, 'firmas.tripulacion') || {};
  const trip = M.tripulacion(ctx.aph);
  if (!trip.length) return h('div', { class: 'vacio' }, 'Primero elija conductor y auxiliar en la sección Servicio.');
  const rol = { conductor: 'Conductor', auxiliar: 'Auxiliar', medico: 'Médico' };
  return h('div', { class: 'firmas-trip' }, trip.map(p => {
    const f = firmas[p.id];
    return h('div', { class: 'firma-trip' },
      h('div', {}, h('strong', {}, p.nombre), h('span', { class: 'tenue' }, ` · ${rol[p.rol]}`)),
      f?.png ? vistaFirma(f) : h('div', { class: 'tenue' }, 'Sin firmar'),
      !ctx.soloLectura && h('button', { type: 'button', class: `boton ${f?.png ? 'secundario' : 'primario'} chico`, onclick: () => ctx.firmarTripulante(p) },
        f?.png ? 'Volver a firmar' : 'Firmar'));
  }));
}

export function textoLegal(clave, aph) {
  const t = M.esquema().textos[clave] || '';
  const d = aph.datos;
  const edad = d.paciente?.edad !== undefined && d.paciente?.edad !== '' ? `${d.paciente.edad}` : '____';
  const reemplazos = {
    nombre: d.autorizacion?.nombre, documento: d.autorizacion?.documento, expedida: d.autorizacion?.expedida_en,
    paciente: M.nombrePaciente(aph), documento_paciente: d.paciente?.documento, edad,
    fecha_nacimiento: d.paciente?.fecha_nacimiento ? d.paciente.fecha_nacimiento.split('-').reverse().join('-') : '',
    placa: d.servicio?.placa,
  };
  return t.replace(/\{(\w+)\}/g, (_, k) => (reemplazos[k] ? String(reemplazos[k]) : '________'));
}
