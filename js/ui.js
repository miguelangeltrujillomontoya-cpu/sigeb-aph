// Ventanas (modales), avisos y el panel de firma.
import { h } from './util.js';

export function aviso(texto, tipo = '') {
  const t = h('div', { class: `aviso ${tipo}`, role: 'status' }, texto);
  document.body.append(t);
  setTimeout(() => t.classList.add('fuera'), 2600);
  setTimeout(() => t.remove(), 3200);
}

/** Modal genérico. botones: [{texto, valor, clase}] -> Promise(valor) */
export function modal({ titulo, cuerpo, botones = [{ texto: 'Aceptar', valor: true, clase: 'primario' }], alAbrir }) {
  return new Promise(resolver => {
    const cerrar = v => { fondo.remove(); document.removeEventListener('keydown', tecla); resolver(v); };
    const tecla = e => { if (e.key === 'Escape') cerrar(null); };
    const caja = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      titulo && h('h2', {}, titulo),
      h('div', { class: 'modal-cuerpo' }, cuerpo),
      h('div', { class: 'modal-botones' },
        botones.map(b => h('button', { class: `boton ${b.clase || ''}`, type: 'button', onclick: async () => {
          if (b.validar && !(await b.validar())) return;
          cerrar(typeof b.valor === 'function' ? b.valor() : b.valor);
        } }, b.texto))));
    const fondo = h('div', { class: 'modal-fondo' }, caja);
    document.body.append(fondo);
    document.addEventListener('keydown', tecla);
    if (alAbrir) alAbrir(caja);
    const primero = caja.querySelector('input, textarea, select');
    if (primero) setTimeout(() => primero.focus(), 50);
  });
}

export const confirmar = (titulo, texto, si = 'Sí', no = 'Cancelar', clase = 'primario') =>
  modal({ titulo, cuerpo: h('p', {}, texto), botones: [{ texto: no, valor: false }, { texto: si, valor: true, clase }] });

export function pedirTexto(titulo, etiqueta, { obligatorio = true, multilinea = false, valor = '' } = {}) {
  const campo = multilinea ? h('textarea', { rows: 4 }) : h('input', { type: 'text' });
  campo.value = valor;
  return modal({
    titulo,
    cuerpo: h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, etiqueta), campo),
    botones: [{ texto: 'Cancelar', valor: null },
      { texto: 'Aceptar', clase: 'primario', valor: () => campo.value.trim(),
        validar: () => { if (obligatorio && !campo.value.trim()) { aviso('Escriba el texto', 'error'); return false; } return true; } }],
  });
}

/** Pide un PIN (4 a 6 dígitos). Devuelve el PIN o null. */
export function pedirPin(titulo, explicacion, { confirmarDoble = false, textoBoton = 'Firmar' } = {}) {
  const a = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '6', class: 'pin', placeholder: '••••' });
  const b = h('input', { type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: '6', class: 'pin', placeholder: '••••' });
  const ok = () => {
    if (!/^\d{4,6}$/.test(a.value)) { aviso('El PIN debe tener de 4 a 6 números', 'error'); return false; }
    if (confirmarDoble && a.value !== b.value) { aviso('Los dos PIN no coinciden', 'error'); return false; }
    return true;
  };
  const cuerpo = h('div', {},
    explicacion && h('div', { class: 'explicacion' }, explicacion),
    h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'PIN'), a),
    confirmarDoble && h('label', { class: 'campo' }, h('span', { class: 'etiqueta' }, 'Repita el PIN'), b));
  [a, b].forEach(i => i.addEventListener('keydown', e => {
    if (e.key === 'Enter') i.closest('.modal').querySelector('.boton.primario').click();
  }));
  return modal({ titulo, cuerpo, botones: [{ texto: 'Cancelar', valor: null },
    { texto: textoBoton, clase: 'primario', valor: () => a.value, validar: ok }] });
}

/**
 * Panel de firma a pantalla completa. Devuelve un PNG (data URL, fondo transparente,
 * recortado al trazo) o null si se cancela.
 */
export function capturarFirma({ titulo = 'Firma', nombre = '', texto = '' } = {}) {
  return new Promise(resolver => {
    const lienzo = h('canvas', { class: 'lienzo-firma', 'aria-label': 'Área para firmar' });
    const trazos = [];
    let actual = null;
    let ancho = 0;
    const ctx = lienzo.getContext('2d');

    const pintar = () => {
      const r = window.devicePixelRatio || 1;
      ctx.setTransform(r, 0, 0, r, 0, 0);
      ctx.clearRect(0, 0, lienzo.width, lienzo.height);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 2.6; ctx.strokeStyle = '#0b1f4d';
      for (const t of trazos) {
        ctx.beginPath();
        t.forEach((p, i) => {
          if (i === 0) { ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + 0.1, p[1] + 0.1); return; }
          const m = [(t[i - 1][0] + p[0]) / 2, (t[i - 1][1] + p[1]) / 2];
          ctx.quadraticCurveTo(t[i - 1][0], t[i - 1][1], m[0], m[1]);
        });
        ctx.stroke();
      }
    };
    const ajustar = () => {
      const caja = lienzo.getBoundingClientRect();
      if (!caja.width) return;
      const r = window.devicePixelRatio || 1;
      if (ancho && caja.width !== ancho) {
        const k = caja.width / ancho;
        trazos.forEach(t => t.forEach(p => { p[0] *= k; p[1] *= k; }));
      }
      ancho = caja.width;
      lienzo.width = Math.round(caja.width * r);
      lienzo.height = Math.round(caja.height * r);
      pintar();
    };
    const punto = e => { const c = lienzo.getBoundingClientRect(); return [e.clientX - c.left, e.clientY - c.top]; };
    // Un solo dedo a la vez: un segundo dedo o la palma no mezclan trazos.
    let dedo = null;
    lienzo.addEventListener('pointerdown', e => {
      if (dedo !== null) return;
      dedo = e.pointerId;
      try { lienzo.setPointerCapture(e.pointerId); } catch { /* algunos navegadores no lo permiten */ }
      actual = [punto(e)]; trazos.push(actual); pintar();
    });
    lienzo.addEventListener('pointermove', e => { if (!actual || e.pointerId !== dedo) return; actual.push(punto(e)); pintar(); });
    const soltar = e => { if (e.pointerId !== dedo) return; actual = null; dedo = null; };
    lienzo.addEventListener('pointerup', soltar);
    lienzo.addEventListener('pointercancel', soltar);
    lienzo.addEventListener('lostpointercapture', soltar);
    // iPhone: que el dedo no desplace la página, no haga zoom ni abra la lupa/menú mientras firma.
    ['touchstart', 'touchmove', 'touchend'].forEach(t => lienzo.addEventListener(t, e => e.preventDefault(), { passive: false }));
    lienzo.addEventListener('contextmenu', e => e.preventDefault());

    const exportar = () => {
      const r = window.devicePixelRatio || 1;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      trazos.flat().forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
      const m = 8;
      x0 = Math.max(0, (x0 - m) * r); y0 = Math.max(0, (y0 - m) * r);
      x1 = Math.min(lienzo.width, (x1 + m) * r); y1 = Math.min(lienzo.height, (y1 + m) * r);
      const w = x1 - x0, hgt = y1 - y0;
      const escala = Math.min(1, 600 / w, 240 / hgt);
      const out = document.createElement('canvas');
      out.width = Math.max(1, Math.round(w * escala)); out.height = Math.max(1, Math.round(hgt * escala));
      out.getContext('2d').drawImage(lienzo, x0, y0, w, hgt, 0, 0, out.width, out.height);
      return out.toDataURL('image/png');
    };

    // Mientras se firma, la página de atrás no se desplaza (en iPhone el gesto de arrastre la movía).
    const desbordeAntes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const cerrar = v => {
      window.removeEventListener('resize', ajustar);
      document.body.style.overflow = desbordeAntes;
      panel.remove();
      resolver(v);
    };
    const panel = h('div', { class: 'panel-firma' },
      h('div', { class: 'panel-firma-cabeza' }, h('strong', {}, titulo), texto && h('span', {}, texto)),
      h('div', { class: 'panel-firma-area' }, lienzo, h('div', { class: 'linea-firma' }), h('div', { class: 'nombre-firma' }, nombre)),
      h('div', { class: 'panel-firma-botones' },
        h('button', { class: 'boton', type: 'button', onclick: () => cerrar(null) }, 'Cancelar'),
        h('button', { class: 'boton', type: 'button', onclick: () => { trazos.length = 0; pintar(); } }, 'Borrar'),
        h('button', { class: 'boton primario', type: 'button', onclick: () => {
          if (!trazos.length || trazos.flat().length < 4) { aviso('Falta la firma', 'error'); return; }
          cerrar(exportar());
        } }, 'Aceptar firma')));
    document.body.append(panel);
    window.addEventListener('resize', ajustar);
    requestAnimationFrame(ajustar);
  });
}
