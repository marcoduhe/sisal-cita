// Interfaz de terminal sin dependencias: banner, recuadro, listas con flechas, texto, sí/no y spinner.
// Solo se usa cuando la entrada y la salida son una terminal; si no (tuberías, pruebas), el menú
// sigue con preguntas numeradas de toda la vida. SISAL_SIMPLE=1 fuerza el modo simple.
import readline from 'node:readline';

const out = process.stdout;
const inp = process.stdin;

export const interactivo = () => !!(inp.isTTY && out.isTTY) && process.env.SISAL_SIMPLE !== '1';

const conColor = !!out.isTTY && !process.env.NO_COLOR;
const sgr = (a, b) => (s) => (conColor ? `\x1b[${a}m${s}\x1b[${b}m` : String(s));
export const c = {
  bold: sgr(1, 22), dim: sgr(2, 22), cyan: sgr(36, 39), green: sgr(32, 39), red: sgr(31, 39),
  yellow: sgr(33, 39), magenta: sgr(35, 39), gray: sgr(90, 39), inverse: sgr(7, 27),
};
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const ancho = (s) => [...String(s).replace(ANSI, '')].length;
const columnas = () => out.columns || 80;
const cortar = (s, n) => { const a = [...String(s)]; return a.length <= n ? String(s) : `${a.slice(0, Math.max(0, n - 1)).join('')}…`; };
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const S = { barra: '│', activo: '◆', hecho: '◇', cancel: '■', fin: '└', on: '●', off: '○', check: '◼', uncheck: '◻' };

// Si el programa termina con el cursor oculto (Ctrl+C durante un spinner), se vuelve a mostrar.
let cursorOculto = false;
function ocultarCursor() {
  if (!cursorOculto) { out.write('\x1b[?25l'); cursorOculto = true; }
}
function mostrarCursor() {
  if (cursorOculto) { out.write('\x1b[?25h'); cursorOculto = false; }
}
process.on('exit', mostrarCursor);

// ---------- banner y recuadro ----------
const LETRAS = {
  S: ['███████╗', '██╔════╝', '███████╗', '╚════██║', '███████║', '╚══════╝'],
  I: ['██╗', '██║', '██║', '██║', '██║', '╚═╝'],
  A: [' █████╗ ', '██╔══██╗', '███████║', '██╔══██║', '██║  ██║', '╚═╝  ╚═╝'],
  L: ['██╗     ', '██║     ', '██║     ', '██║     ', '███████╗', '╚══════╝'],
};
/** Letras grandes «SISAL»: bloques en cian y sombra más tenue. En terminales angostas, solo el nombre. */
export function banner() {
  const filas = LETRAS.S.map((_, i) => [...'SISAL'].map((l) => LETRAS[l][i]).join(''));
  if (columnas() < ancho(filas[0]) + 1) { console.log(c.bold(c.cyan('SISAL'))); return; }
  for (const f of filas) console.log(f.replace(/█+/g, (m) => c.cyan(m)).replace(/[╗╔╝╚═║]+/g, (m) => c.dim(c.cyan(m))));
}

/** Recuadro con líneas centradas. Cada línea: texto, o [texto, función de color]. */
export function caja(lineas) {
  const items = lineas.map((l) => (Array.isArray(l) ? { t: l[0], f: l[1] } : { t: l ?? '', f: (x) => x }));
  const w = Math.min(columnas() - 2, Math.max(40, ...items.map((i) => ancho(i.t) + 6)));
  const b = c.yellow;
  console.log(b(`╭${'─'.repeat(w)}╮`));
  for (const { t, f } of items) {
    const s = cortar(t, w - 2);
    const izq = Math.floor((w - ancho(s)) / 2);
    console.log(`${b('│')}${' '.repeat(izq)}${s ? f(s) : ''}${' '.repeat(w - izq - ancho(s))}${b('│')}`);
  }
  console.log(b(`╰${'─'.repeat(w)}╯`));
}

export function limpiarPantalla() { out.write('\x1b[H\x1b[2J'); }

// ---------- teclado ----------
/**
 * Lee teclas en modo crudo hasta que el manejador llame a `fin(valor)`.
 * Ignora lo que llegue en los primeros milisegundos: un Enter tecleado mientras el servidor
 * respondía no debe elegir una opción que todavía no se veía.
 */
function teclas(manejador, { cursor = false } = {}) {
  return new Promise((resolve) => {
    readline.emitKeypressEvents(inp);
    const crudo = inp.isRaw;
    inp.setRawMode(true);
    inp.resume();
    if (!cursor) ocultarCursor();
    const t0 = Date.now();
    const fin = (v) => {
      inp.off('keypress', h);
      inp.setRawMode(crudo);
      inp.pause();
      mostrarCursor();
      resolve(v);
    };
    const h = (str, key = {}) => {
      if (key.ctrl && key.name === 'c') { fin(); out.write('\n'); process.exit(130); }
      if (Date.now() - t0 < 80) return;
      manejador(str, key, fin);
    };
    inp.on('keypress', h);
  });
}
const imprimible = (str, key) => !!str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str);

/** Dibuja un bloque de líneas y lo redibuja en el mismo lugar (cuenta las líneas que se parten). */
function pintor() {
  let filas = 0;
  const subir = () => { if (filas) out.write(`\x1b[${filas}A`); out.write('\r\x1b[J'); };
  return {
    pintar(lineas) {
      subir();
      const ls = lineas.flatMap((l) => String(l).split('\n'));
      out.write(`${ls.join('\n')}\n`);
      const cols = columnas();
      filas = ls.reduce((n, l) => n + Math.max(1, Math.ceil(ancho(l) / cols)), 0);
    },
    borrar() { subir(); filas = 0; },
  };
}

const titulo = (m) => String(m).replace(/^\n+/, '');
function resumen(mensaje, valor, cancelado = false) {
  console.log(`${cancelado ? c.gray(S.cancel) : c.green(S.hecho)}  ${titulo(mensaje)}`);
  console.log(`${c.gray(S.barra)}  ${c.dim(valor)}`);
}

// ---------- preguntas ----------
/**
 * Lista con flechas. `opciones`: [{ label, hint?, value }].
 * Devuelve el `value` elegido, o `undefined` si se pulsó Esc.
 * `filtrable`: escribir filtra la lista. `inicial`: índice donde empieza el cursor.
 */
export async function seleccionar(mensaje, opciones, { inicial = 0, filtrable = false, visibles = 10, volver = true, alSalir = 'volver' } = {}) {
  let filtro = '';
  let lista = opciones;
  let i = Math.min(Math.max(0, inicial), Math.max(0, opciones.length - 1));
  const p = pintor();
  const aplicar = () => {
    const f = norm(filtro);
    lista = f ? opciones.filter((o) => f.split(/\s+/).every((x) => norm(`${o.label} ${o.hint ?? ''}`).includes(x))) : opciones;
    i = 0;
  };
  const render = () => {
    const W = columnas() - 1;
    const bar = c.cyan(S.barra);
    const ls = [`${c.cyan(S.activo)}  ${c.bold(titulo(mensaje))}${filtro ? c.yellow(`   filtro: ${filtro}`) : ''}`];
    const desde = Math.min(Math.max(0, i - Math.floor(visibles / 2)), Math.max(0, lista.length - visibles));
    const vista = lista.slice(desde, desde + visibles);
    if (desde > 0) ls.push(`${bar}  ${c.gray(`↑ ${desde} más`)}`);
    vista.forEach((o, k) => {
      const sel = desde + k === i;
      // Si no cabe todo, se recorta primero la pista y después el nombre de la opción.
      const libre = W - 6 - ancho(o.label);
      const hint = o.hint && libre >= 10 ? ` (${cortar(o.hint, Math.min(40, libre - 3))})` : '';
      const label = cortar(o.label, W - 6 - ancho(hint));
      ls.push(sel
        ? `${bar}  ${c.green(S.on)} ${label}${c.gray(hint)}`
        : `${bar}  ${c.gray(S.off)} ${c.gray(label)}${c.dim(c.gray(hint))}`);
    });
    if (!lista.length) ls.push(`${bar}  ${c.gray('(nada coincide; Esc o borrar para quitar el filtro)')}`);
    const resto = lista.length - desde - vista.length;
    if (resto > 0) ls.push(`${bar}  ${c.gray(`↓ ${resto} más`)}`);
    const ayuda = ['↑/↓ moverse', 'Enter elegir', filtrable ? 'escribe para filtrar' : null, volver ? `Esc ${alSalir}` : null].filter(Boolean).join(' · ');
    ls.push(`${c.cyan(S.fin)}  ${c.gray(ayuda)}`);
    p.pintar(ls);
  };
  render();
  const r = await teclas((str, key, fin) => {
    const n = lista.length;
    switch (key.name) {
      case 'up': if (n) i = (i - 1 + n) % n; break;
      case 'down': if (n) i = (i + 1) % n; break;
      case 'pageup': i = Math.max(0, i - visibles); break;
      case 'pagedown': i = Math.min(Math.max(0, n - 1), i + visibles); break;
      case 'home': i = 0; break;
      case 'end': i = Math.max(0, n - 1); break;
      case 'return': case 'enter': if (n) return fin({ o: lista[i] }); break;
      case 'escape':
        if (filtro) { filtro = ''; aplicar(); break; }
        if (volver) return fin(null);
        break;
      case 'backspace': if (filtro) { filtro = [...filtro].slice(0, -1).join(''); aplicar(); } break;
      default:
        if (filtrable && imprimible(str, key)) { filtro += str; aplicar(); }
    }
    render();
  });
  p.borrar();
  if (!r) { resumen(mensaje, alSalir, true); return undefined; }
  resumen(mensaje, r.o.label);
  return r.o.value;
}

/**
 * Varias opciones: Espacio marca/desmarca, Enter acepta. Escribir letras filtra.
 * Devuelve la lista de `value` marcados, o `undefined` si se pulsó Esc.
 */
export async function seleccionarVarios(mensaje, opciones, { visibles = 10, minimo = 1 } = {}) {
  let filtro = '';
  let lista = opciones;
  let i = 0;
  let aviso = '';
  const marcados = new Set();
  const p = pintor();
  const aplicar = () => {
    const f = norm(filtro);
    lista = f ? opciones.filter((o) => norm(o.label).includes(f)) : opciones;
    i = 0;
  };
  const render = () => {
    const W = columnas() - 1;
    const bar = c.cyan(S.barra);
    const ls = [`${c.cyan(S.activo)}  ${c.bold(titulo(mensaje))}${filtro ? c.yellow(`   filtro: ${filtro}`) : ''}`];
    const desde = Math.min(Math.max(0, i - Math.floor(visibles / 2)), Math.max(0, lista.length - visibles));
    const vista = lista.slice(desde, desde + visibles);
    if (desde > 0) ls.push(`${bar}  ${c.gray(`↑ ${desde} más`)}`);
    vista.forEach((o, k) => {
      const sel = desde + k === i;
      const m = marcados.has(o);
      const label = cortar(o.label, W - 6);
      ls.push(`${bar}  ${m ? c.green(S.check) : c.gray(S.uncheck)} ${sel ? label : c.gray(label)}`);
    });
    if (!lista.length) ls.push(`${bar}  ${c.gray('(nada coincide)')}`);
    const resto = lista.length - desde - vista.length;
    if (resto > 0) ls.push(`${bar}  ${c.gray(`↓ ${resto} más`)}`);
    if (marcados.size) ls.push(`${bar}  ${c.green(`Elegidas: ${[...marcados].map((o) => o.label).join(', ')}`)}`);
    ls.push(aviso
      ? `${c.yellow(S.fin)}  ${c.yellow(aviso)}`
      : `${c.cyan(S.fin)}  ${c.gray('↑/↓ moverse · Espacio marcar · Enter aceptar · escribe para filtrar · Esc volver')}`);
    p.pintar(ls);
  };
  render();
  const r = await teclas((str, key, fin) => {
    aviso = '';
    const n = lista.length;
    switch (key.name) {
      case 'up': if (n) i = (i - 1 + n) % n; break;
      case 'down': if (n) i = (i + 1) % n; break;
      case 'space': if (n) { const o = lista[i]; if (marcados.has(o)) marcados.delete(o); else marcados.add(o); } break;
      case 'return': case 'enter':
        if (marcados.size >= minimo) return fin([...marcados]);
        if (!marcados.size && n) { marcados.add(lista[i]); return fin([...marcados]); } // Enter sin marcar = la de la línea
        aviso = `Marca al menos ${minimo} con Espacio.`;
        break;
      case 'escape':
        if (filtro) { filtro = ''; aplicar(); break; }
        return fin(null);
      case 'backspace': if (filtro) { filtro = [...filtro].slice(0, -1).join(''); aplicar(); } break;
      default:
        if (imprimible(str, key)) { filtro += str; aplicar(); }
    }
    render();
  });
  p.borrar();
  if (!r) { resumen(mensaje, 'volver', true); return undefined; }
  resumen(mensaje, r.map((o) => o.label).join(', '));
  return r.map((o) => o.value);
}

/**
 * Texto con edición simple. Devuelve el texto (o `defecto` si se deja vacío), o `undefined` con Esc.
 * `validar(valor)` devuelve un mensaje de error o nada.
 */
export async function texto(mensaje, { defecto = '', ejemplo = '', oculto = false, validar, vacio = '(vacío)' } = {}) {
  let v = '';
  let error = '';
  const p = pintor();
  const render = () => {
    const W = columnas() - 6;
    let mostrado = oculto ? '•'.repeat(Math.min([...v].length, 60)) : v;
    if (ancho(mostrado) > W) mostrado = `…${[...mostrado].slice(-(W - 1)).join('')}`;
    const vacio = defecto ? `${defecto}  ${c.dim('(Enter = esto)')}` : ejemplo;
    const linea = v ? `${mostrado}${c.inverse(' ')}` : `${c.inverse(' ')}${c.gray(vacio)}`;
    p.pintar([
      `${c.cyan(S.activo)}  ${c.bold(titulo(mensaje))}`,
      `${c.cyan(S.barra)}  ${linea}`,
      error ? `${c.yellow(S.fin)}  ${c.yellow(error)}` : `${c.cyan(S.fin)}  ${c.gray('Enter aceptar · Esc volver')}`,
    ]);
  };
  render();
  const r = await teclas((str, key, fin) => {
    if (key.name === 'return' || key.name === 'enter') {
      const val = v.trim() || defecto;
      error = validar?.(val) || '';
      if (!error) return fin({ val });
    } else if (key.name === 'escape') return fin(null);
    else if (key.name === 'backspace') v = [...v].slice(0, -1).join('');
    else if (key.ctrl && key.name === 'u') v = '';
    else if (imprimible(str, key)) { v += str; error = ''; }
    render();
  });
  p.borrar();
  if (!r) { resumen(mensaje, 'volver', true); return undefined; }
  resumen(mensaje, oculto ? '•'.repeat(Math.min([...r.val].length, 12)) : (r.val || vacio));
  return r.val;
}

/** Sí / No con flechas o s/n. Esc = No. */
export async function confirmar(mensaje, { inicial = false } = {}) {
  let v = inicial;
  const p = pintor();
  const op = (x, t) => (x ? `${c.green(S.on)} ${t}` : `${c.gray(S.off)} ${c.gray(t)}`);
  const render = () => p.pintar([
    `${c.cyan(S.activo)}  ${c.bold(titulo(mensaje))}`,
    `${c.cyan(S.barra)}  ${op(v, 'Sí')} ${c.gray('/')} ${op(!v, 'No')}`,
    `${c.cyan(S.fin)}  ${c.gray('←/→ cambiar · s/n · Enter aceptar')}`,
  ]);
  render();
  const r = await teclas((str, key, fin) => {
    const t = norm(str);
    if (['left', 'right', 'up', 'down', 'tab'].includes(key.name)) { v = !v; render(); } else if (t === 's' || t === 'y') fin(true);
    else if (t === 'n') fin(false);
    else if (key.name === 'return' || key.name === 'enter') fin(v);
    else if (key.name === 'escape') fin(false);
  });
  p.borrar();
  resumen(mensaje, r ? 'Sí' : 'No');
  return r;
}

/** Pregunta en una sola línea (para los comandos que piden un dato suelto, p. ej. pegar el token). */
export function linea(pregunta, { oculto = false } = {}) {
  out.write(pregunta);
  let v = '';
  return teclas((str, key, fin) => {
    if (key.name === 'return' || key.name === 'enter') { out.write('\n'); return fin(v.trim()); }
    if (key.ctrl && key.name === 'd' && !v) { out.write('\n'); return fin(null); }
    if (key.name === 'backspace') {
      if (v) { v = [...v].slice(0, -1).join(''); if (!oculto) out.write('\b \b'); }
      return;
    }
    if (imprimible(str, key)) { v += str; if (!oculto) out.write(str); }
  }, { cursor: true });
}

/** Espera Enter (o Esc) para seguir. */
export async function pausa(mensaje = 'Enter para volver al menú') {
  out.write(`\n${c.gray(S.fin)}  ${c.gray(mensaje)}`);
  await teclas((str, key, fin) => { if (['return', 'enter', 'escape', 'space'].includes(key.name)) fin(); });
  out.write('\n');
}

// ---------- espera ----------
/** Spinner mientras el servidor responde. `parar(texto, ok)` deja una línea de resumen. */
export function spinner(textoInicial) {
  let msg = textoInicial;
  if (!interactivo()) {
    console.log(`⏳ ${msg}… (el servidor de la FAP puede tardar)`);
    return { set(t) { msg = t; }, parar(final) { if (final && final !== textoInicial) console.log(final); } };
  }
  const cuadros = ['◒', '◐', '◓', '◑'];
  let k = 0;
  const t0 = Date.now();
  const pintar = () => {
    const s = Math.floor((Date.now() - t0) / 1000);
    const extra = s >= 5 ? c.gray(`  ${s} s · el servidor de la FAP es lento`) : '';
    out.write(`\r\x1b[K${c.magenta(cuadros[k++ % cuadros.length])}  ${cortar(msg, columnas() - 45)}${extra}`);
  };
  ocultarCursor();
  pintar();
  const id = setInterval(pintar, 130);
  return {
    set(t) { msg = t; },
    parar(final, ok = true) {
      clearInterval(id);
      out.write('\r\x1b[K');
      mostrarCursor();
      console.log(`${ok ? c.green(S.hecho) : c.red(S.cancel)}  ${final ?? msg}`);
    },
  };
}

/** Corre `trabajo` (función o promesa) con spinner. `hecho` = texto final o función del resultado. */
export async function cargando(textoEspera, trabajo, hecho) {
  const s = spinner(textoEspera);
  try {
    const r = await (typeof trabajo === 'function' ? trabajo() : trabajo);
    s.parar(typeof hecho === 'function' ? hecho(r) : (hecho ?? textoEspera));
    return r;
  } catch (e) {
    s.parar(textoEspera, false);
    throw e;
  }
}

/** Mensajes sueltos con el mismo estilo. */
export const nota = {
  ok: (t) => console.log(`${c.green(S.hecho)}  ${t}`),
  error: (t) => console.log(`${c.red(S.cancel)}  ${c.red(t)}`),
  aviso: (t) => console.log(`${c.yellow('▲')}  ${c.yellow(t)}`),
  info: (t) => console.log(`${c.gray(S.barra)}  ${t}`),
};
