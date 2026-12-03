// Vista imprimible de las 4 hojas (Imprimir -> Guardar como PDF). Sigue el orden del formato en papel.
import { h, fechaCO, fechaHoraCO, pesos } from './util.js';
import * as M from './modelo.js';
import { textoLegal } from './campos.js';

const X = marcado => (marcado ? '☒' : '☐');
const vacio = '//';

function linea(etiqueta, valor, clase = '') {
  return h('div', { class: `ln ${clase}` }, h('span', { class: 'ln-et' }, etiqueta), h('span', { class: 'ln-va' }, valor === 0 ? '0' : (valor || '')));
}

function cabecera(aph, titulo, subtitulo) {
  const inst = M.esquema().institucion;
  return h('div', { class: 'hoja-cabeza' },
    h('div', { class: 'hoja-inst' },
      h('div', { class: 'inst-ley' }, inst.ley),
      h('div', { class: 'inst-nombre' }, inst.nombre),
      h('div', { class: 'inst-pj' }, inst.personeria)),
    h('div', { class: 'hoja-caja' },
      h('div', { class: 'caja-titulo' }, titulo),
      h('div', { class: 'caja-numero' }, numeroHoja(aph)),
      subtitulo && h('div', { class: 'caja-sub' }, subtitulo)));
}

function firmaImg(f) {
  return f?.png ? h('img', { class: 'firma-img', src: f.png, alt: 'Firma' }) : h('div', { class: 'firma-img' });
}

function bloqueFirma(f, etiqueta, nombre, extra) {
  return h('div', { class: 'bloque-firma' }, firmaImg(f), h('div', { class: 'firma-linea' }),
    h('div', { class: 'firma-et' }, etiqueta), nombre && h('div', { class: 'firma-nombre' }, nombre),
    extra && h('div', { class: 'firma-extra' }, extra));
}

const numeroHoja = aph => (M.consecutivoDe(aph) ? `No. ${M.consecutivoDe(aph)}` : `SIN NÚMERO (ref. ${aph.referencia})`);

function pie(aph) {
  return h('div', { class: 'hoja-pie' },
    `SIGEB APH · ${M.numeroAPH(aph)} · ref. ${aph.referencia}`,
    aph.finalizadoEn ? ` · finalizado ${fechaHoraCO(aph.finalizadoEn)}` : ' · SIN FINALIZAR',
    aph.huella ? ` · huella ${aph.huella.slice(0, 16)}…` : '');
}

function marcaAgua(aph) {
  if (aph.estado === 'FINALIZADO') return null;
  return h('div', { class: 'marca-agua' }, aph.estado === 'ANULADO' ? 'ANULADO' : 'BORRADOR');
}

const firmaDe = (aph, p) => (p ? (M.valor(aph, 'firmas.tripulacion') || {})[p.id] : null);

function hoja1(aph) {
  const d = aph.datos;
  const s = d.servicio || {}, p = d.paciente || {}, at = d.atencion || {}, an = d.antecedentes || {};
  const sig = (d.signos?.tomas || [])[0] || {};
  const sis = d.examen?.sistemas || {};
  const meds = d.medicamentos?.lista || [];
  const mr = d.entrega?.medico_receptor || {};
  const entrega = d.firmas?.entrega_por;
  const itemsSis = M.campo('examen.sistemas').items;
  const procs = [...(d.procedimientos?.lista || []), d.procedimientos?.otros].filter(Boolean);
  const fem = p.sexo === 'Femenino';

  const izq = h('div', { class: 'col' },
    linea('FECHA', fechaCO(s.fecha)), linea('PLACA AMB.', s.placa),
    linea('CONDUCTOR', s.conductor?.nombre), linea('AUXILIAR', s.auxiliar?.nombre), linea('MÉDICO', s.medico?.nombre || 'NO'),
    linea('ORIGEN', s.origen), linea('DESTINO', s.destino),
    h('div', { class: 'dos' }, linea('HORA DE DESPACHO', s.hora_despacho), linea('HORA LLEGADA', s.hora_llegada)),
    linea('HORA DE ENTREGA', d.entrega?.hora_entrega), linea('TIPO DE TRASLADO', s.tipo_traslado),
    h('table', { class: 'tabla-f' },
      h('tr', {}, h('th', {}, 'DETALLE'), h('th', {}, 'SI'), h('th', {}, 'NO'), h('th', {}, 'CUAL')),
      h('tr', {}, h('td', {}, 'ANTECEDENTES CLÍNICOS'), h('td', { class: 'c' }, an.clinicos === 'SI' ? 'X' : ''), h('td', { class: 'c' }, an.clinicos === 'NO' ? 'X' : ''), h('td', {}, an.clinicos_cual || '')),
      h('tr', {}, h('td', {}, 'ALERGIAS A MEDICAMENTOS'), h('td', { class: 'c' }, an.alergias === 'SI' ? 'X' : ''), h('td', { class: 'c' }, an.alergias === 'NO' ? 'X' : ''), h('td', {}, an.alergias_cual || ''))),
    h('div', { class: 'subt' }, 'ANTECEDENTES CLÍNICOS GINECOLÓGICO'),
    h('div', { class: 'gpacv' }, ['g', 'p', 'a', 'c', 'v'].map(k => h('span', {}, `${k.toUpperCase()} `, h('u', {}, fem && an[k] !== undefined && an[k] !== '' ? an[k] : vacio)))),
    h('div', { class: 'subt' }, 'MEDICAMENTOS'),
    h('table', { class: 'tabla-f' }, h('tr', {}, h('th', {}, 'DESCRIPCIÓN'), h('th', {}, 'DOSIS'), h('th', {}, 'VÍA')),
      meds.length ? meds.map(m => h('tr', {}, h('td', {}, m.descripcion || ''), h('td', {}, m.dosis || ''), h('td', {}, m.via || '')))
        : h('tr', {}, h('td', { class: 'c' }, vacio), h('td', { class: 'c' }, vacio), h('td', { class: 'c' }, vacio))),
    h('div', { class: 'subt' }, 'EXAMEN FÍSICO PRETRASLADO'),
    h('div', { class: 'marcas' }, ['Consciente', 'Inconsciente', 'Somnoliento'].map(o => h('span', {}, `${o.toUpperCase()} ${X(d.signos?.conciencia === o)}`))),
    h('div', { class: 'subt' }, 'SIGNOS VITALES'),
    h('table', { class: 'tabla-f signos' },
      h('tr', {}, ['FC x min', 'FR x min', 'PA mmHg', 'SpO2 %', 'T° °C', 'Glasgow'].map(t => h('th', {}, t))),
      h('tr', {}, ['fc', 'fr', 'pa', 'spo2', 'temp', 'glasgow'].map(k => h('td', { class: 'c' }, sig[k] === undefined || sig[k] === '' ? '' : (k === 'glasgow' ? `${sig[k]}/15` : sig[k]))))),
    (d.signos?.tomas || []).length > 1 && h('div', { class: 'nota-imp' }, `+ ${(d.signos.tomas.length - 1)} toma(s) más en el registro digital.`),
    h('table', { class: 'tabla-f sistemas-imp' },
      h('tr', {}, h('th', {}, ''), h('th', {}, 'Normal'), h('th', {}, 'Anormal')),
      itemsSis.map((it, i) => h('tr', {}, h('td', {}, `${String.fromCharCode(97 + i)}) ${it.etiqueta}`),
        h('td', { class: 'c' }, X(sis[it.id]?.estado === 'Normal')), h('td', { class: 'c' }, X(sis[it.id]?.estado === 'Anormal'),
          sis[it.id]?.hallazgo ? ` ${sis[it.id].hallazgo}` : ''))),
      h('tr', {}, h('td', {}, 'j) Otros'), h('td', { colspan: 2 }, d.examen?.otros || ''))),
    bloqueFirma(firmaDe(aph, entrega), 'FIRMA MÉDICO O AUXILIAR QUE ENTREGA',
      entrega ? `${entrega.nombre}${entrega.documento ? ' · ' + entrega.documento : ''}` : ''));

  const der = h('div', { class: 'col' },
    linea('HISTORIA CLÍNICA No.', p.historia_clinica || p.documento),
    h('div', { class: 'subt' }, 'DATOS DEL PACIENTE'),
    linea('NOMBRE', M.nombrePaciente(aph)),
    linea('IDENTIFICACIÓN', [p.tipo_documento, p.documento].filter(Boolean).join(' ')),
    linea('FECHA DE NACIMIENTO', fechaCO(p.fecha_nacimiento)),
    h('div', { class: 'dos' }, linea('SEXO', p.sexo), linea('EDAD', p.edad !== undefined && p.edad !== '' ? `${p.edad} ${p.edad_unidad || 'años'}` : '')),
    linea('TELÉFONO', p.telefono), linea('ENTIDAD RESPONSABLE', p.entidad), linea('DIRECCIÓN', p.direccion),
    linea('MOTIVO DE ATENCIÓN', at.motivo), linea('DIAGNÓSTICO', at.diagnostico),
    linea('ACOMPAÑANTE', p.acompanante),
    h('div', { class: 'marcas' }, h('span', {}, `TRASLADADO SI ${X(at.trasladado === 'SI')}`), h('span', {}, `NO ${X(at.trasladado === 'NO')}`),
      at.motivo_no_traslado && h('span', {}, ` (${at.motivo_no_traslado})`)),
    h('div', { class: 'subt banda' }, 'DATOS DE LA ESCENA'),
    h('div', { class: 'texto-largo' }, d.escena?.relato || ''),
    h('div', { class: 'subt banda' }, 'PROCEDIMIENTOS DURANTE EL TRASLADO'),
    h('div', { class: 'texto-largo' }, procs.length ? procs.join('. ') + '.' : ''),
    h('div', { class: 'legal' }, M.esquema().textos.autorizacion_hoja1),
    d.autorizacion?.firmante === 'Nadie puede firmar'
      ? h('div', { class: 'bloque-firma' }, h('div', { class: 'firma-img sin' }, `No firma: ${d.autorizacion.motivo_sin_firma || ''}`), h('div', { class: 'firma-linea' }), h('div', { class: 'firma-et' }, 'FIRMA Y NOMBRE DEL PACIENTE O ACOMPAÑANTE'))
      : bloqueFirma(d.autorizacion?.firma, 'FIRMA Y NOMBRE DEL PACIENTE O ACOMPAÑANTE', d.autorizacion?.nombre),
    h('div', { class: 'recibe' },
      h('div', { class: 'subt banda' }, 'RECIBE MÉDICO DE INSTITUCIÓN RECEPTORA'),
      linea('NOMBRE', mr.nombre), linea('REGISTRO', mr.registro), linea('CARGO', mr.cargo),
      firmaImg(mr.firma),
      mr.firma && h('div', { class: 'firma-extra' }, `${mr.firma.modo === 'pin' ? 'Firma registrada + PIN' : 'Firmó en pantalla'} · ${fechaHoraCO(mr.firma.en)}`)));

  return h('div', { class: 'hoja' }, marcaAgua(aph),
    cabecera(aph, 'REGISTRO DE SERVICIO EN AMBULANCIA', 'ATENCIÓN PRE HOSPITALARIA'),
    h('div', { class: 'columnas' }, izq, der), pie(aph));
}

function hoja2(aph) {
  const d = aph.datos;
  const s = d.servicio || {};
  const t = textoLegal('autorizacion_hoja2', aph);
  const nadie = d.autorizacion?.firmante === 'Nadie puede firmar';
  return h('div', { class: 'hoja' }, marcaAgua(aph),
    cabecera(aph, 'AUTORIZACIÓN PARA TRASLADO DE PACIENTES EN AMBULANCIA', `ATENCIÓN PRE HOSPITALARIO · FECHA: ${fechaCO(s.fecha)}`),
    nadie ? h('div', { class: 'texto-autorizacion' }, h('p', {}, `No se firmó la autorización: ${d.autorizacion.motivo_sin_firma || ''}`))
      : h('div', { class: 'texto-autorizacion' }, t.split('\n\n').map(par => h('p', {}, par))),
    h('div', { class: 'firmas-4' },
      nadie ? bloqueFirma(null, 'PACIENTE O FAMILIAR RESPONSABLE', 'No firma') : bloqueFirma(d.autorizacion?.firma, 'PACIENTE O FAMILIAR RESPONSABLE', d.autorizacion?.nombre),
      bloqueFirma(firmaDe(aph, s.conductor), 'CONDUCTOR DE LA AMBULANCIA', s.conductor?.nombre),
      s.medico ? bloqueFirma(firmaDe(aph, s.medico), 'MÉDICO DE LA AMBULANCIA', s.medico.nombre) : bloqueFirma(null, 'MÉDICO DE LA AMBULANCIA', vacio),
      bloqueFirma(firmaDe(aph, s.auxiliar), 'AUXILIAR DE LA AMBULANCIA', s.auxiliar ? `${s.auxiliar.nombre}${s.auxiliar.documento ? ' · ' + s.auxiliar.documento : ''}` : '')),
    pie(aph));
}

function hoja3(aph) {
  const d = aph.datos;
  const p = d.paciente || {}, s = d.servicio || {};
  const notas = d.evolucion?.notas || [];
  const items = d.consumo?.items || [];
  const total = items.reduce((a, f) => a + (Number(f.valor) || 0), 0);
  const resp = d.consumo?.responsable;
  return h('div', { class: 'hoja' }, marcaAgua(aph),
    cabecera(aph, 'NOTA DE ENFERMERÍA O EVOLUCIÓN MÉDICA', 'ATENCIÓN PRE HOSPITALARIA'),
    h('div', { class: 'tres' }, linea('1er APELLIDO', p.primer_apellido), linea('2do APELLIDO', p.segundo_apellido), linea('NOMBRES', p.nombres)),
    h('div', { class: 'dos' }, linea('C.C.', p.documento), linea('DIAGNÓSTICO', d.atencion?.diagnostico)),
    h('table', { class: 'tabla-f notas' },
      h('tr', {}, h('th', {}, 'DÍA'), h('th', {}, 'MES'), h('th', {}, 'AÑO'), h('th', {}, 'HORA'), h('th', {}, 'NOTA')),
      notas.length ? notas.map(n => {
        const [a, m, di] = (n.fecha || '').split('-');
        return h('tr', {}, h('td', { class: 'c' }, di || ''), h('td', { class: 'c' }, m || ''), h('td', { class: 'c' }, a || ''), h('td', { class: 'c' }, n.hora || ''), h('td', {}, n.nota || ''));
      }) : h('tr', {}, h('td', { colspan: 5, class: 'c' }, vacio))),
    h('div', { class: 'subt banda centrado' }, 'NOTA DE CONSUMO'),
    h('div', { class: 'tres' }, linea('FECHA', fechaCO(s.fecha)), linea('ENTIDAD', p.entidad), linea('CEL', p.telefono)),
    h('div', { class: 'dos' }, linea('PACIENTE', M.nombrePaciente(aph)), linea('C.C.', p.documento)),
    h('div', { class: 'dos' }, linea('ORIGEN', s.origen), linea('DESTINO', s.destino)),
    h('table', { class: 'tabla-f' },
      h('tr', {}, h('th', {}, 'CANT'), h('th', {}, 'DETALLE'), h('th', {}, 'VALOR TOTAL')),
      items.length ? items.map(f => h('tr', {}, h('td', { class: 'c' }, f.cantidad ?? ''), h('td', {}, f.detalle || ''), h('td', { class: 'd' }, f.valor !== undefined && f.valor !== '' ? pesos(f.valor) : '')))
        : h('tr', {}, h('td', { class: 'c' }, vacio), h('td', { class: 'c' }, vacio), h('td', { class: 'c' }, vacio)),
      items.length ? h('tr', {}, h('td', {}, ''), h('th', { class: 'd' }, 'TOTAL'), h('th', { class: 'd' }, pesos(total))) : null),
    bloqueFirma(firmaDe(aph, resp), 'FIRMA DEL RESPONSABLE', resp?.nombre),
    pie(aph));
}

function hoja4(aph) {
  const d = aph.datos;
  const e = d.encuesta || {};
  const p = d.paciente || {};
  const lista = M.esquema().listas.calificacion;
  const def = M.campo('encuesta.calificaciones');
  const op = (opciones, valor) => h('table', { class: 'tabla-f' }, h('tr', {}, opciones.map(o => h('th', {}, o))),
    h('tr', {}, opciones.map(o => h('td', { class: 'c' }, valor === o ? 'X' : ''))));
  const respondida = e.estado === 'Respondida';
  return h('div', { class: 'hoja' }, marcaAgua(aph),
    h('div', { class: 'encuesta-cabeza' },
      h('div', {}, M.esquema().institucion.nombre), h('div', {}, 'DEPARTAMENTO OPERATIVO · SERVICIOS DE SALUD'),
      h('div', {}, 'ENCUESTA DE SATISFACCIÓN'),
      h('div', { class: 'codigos' }, 'CÓDIGO FO-DO-SAS · VERSIÓN 1 · VIGENCIA 2022 · PÁGINA 1 DE 1'),
      h('div', { class: 'caja-numero' }, numeroHoja(aph))),
    h('div', { class: 'subt centrado' }, 'ENCUESTA DE SATISFACCIÓN DEL USUARIO'),
    !respondida && h('div', { class: 'nota-imp' }, `Estado de la encuesta: ${e.estado || 'Pendiente'}`),
    h('div', { class: 'dos' }, linea('NOMBRE COMPLETO DEL PACIENTE', M.nombrePaciente(aph)), linea('FECHA', fechaCO(d.servicio?.fecha))),
    h('div', { class: 'dos' }, linea('NÚMERO DE DOCUMENTO', p.documento), linea('EDAD', p.edad !== undefined ? `${p.edad} ${p.edad_unidad || ''}` : '')),
    h('div', { class: 'subt' }, 'SEGURIDAD SOCIAL'), op(['Subsidiado', 'Contributivo', 'Particular', 'Pobre no asegurada', 'Especial'], e.seguridad_social),
    linea('NÚMERO DE CELULAR', e.celular),
    h('div', { class: 'subt' }, 'SERVICIO QUE CONSULTA'),
    h('table', { class: 'tabla-f' }, h('tr', {}, ['TAB', 'TAM', 'APH', 'QUIÉN CONTESTA', 'TELÉFONO'].map(t => h('th', {}, t))),
      h('tr', {}, ['TAB', 'TAM', 'APH'].map(o => h('td', { class: 'c' }, e.servicio === o ? 'X' : '')), h('td', {}, e.quien_contesta || ''), h('td', {}, e.telefono || ''))),
    h('div', { class: 'subt' }, 'AL SOLICITAR EL SERVICIO ¿CUÁL FUE EL TIEMPO APROXIMADO DE ATENCIÓN?'),
    op(M.campo('encuesta.tiempo_atencion').opciones, e.tiempo_atencion),
    h('table', { class: 'tabla-f' },
      h('tr', {}, h('th', {}, 'HUMANIZACIÓN DEL PERSONAL'), lista.map(o => h('th', {}, o.toUpperCase()))),
      def.preguntas.map(q => h('tr', {}, h('td', {}, q.etiqueta), lista.map(o => h('td', { class: 'c' }, e.calificaciones?.[q.id] === o ? 'X' : ''))))),
    h('div', { class: 'subt' }, '¿RECOMENDARÍA A SUS FAMILIARES Y AMIGOS ESTA IPS?'),
    op(M.campo('encuesta.recomendaria').opciones, e.recomendaria),
    h('div', { class: 'firmas-2' },
      bloqueFirma(respondida ? e.firma : null, 'FIRMA DEL PACIENTE O ACOMPAÑANTE'),
      bloqueFirma(firmaDe(aph, d.servicio?.auxiliar), 'FIRMA DE AUXILIAR DEL TRASLADO', d.servicio?.auxiliar?.nombre)),
    pie(aph));
}

export function vistaImprimir(aph) {
  return h('div', { class: 'imprimir' },
    h('div', { class: 'barra-imprimir no-imprimir' },
      h('button', { class: 'boton primario', type: 'button', onclick: () => window.print() }, 'Imprimir / Guardar PDF'),
      aph.estado === 'BORRADOR' && h('span', { class: 'tenue' }, 'Este APH no está finalizado: sale con marca de BORRADOR.')),
    hoja1(aph), hoja2(aph), hoja3(aph), hoja4(aph));
}
