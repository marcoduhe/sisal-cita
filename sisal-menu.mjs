// Menú interactivo de `sisal`: guía paso a paso sin tener que saber códigos ni comandos.
// En una terminal se maneja con flechas (sisal-ui.mjs); si la entrada no es una terminal
// (tuberías, pruebas, SISAL_SIMPLE=1), usa preguntas numeradas.
import {
  SesionExpirada, ep, contexto, buscarCupos, loadCfg, saveCfg, norm,
  misCitas, guardarPdfCita, archivoToken, estadoSesion,
  CUENTA_PRINCIPAL, cuentaActual, listarCuentas, fijarCuentaActiva, validarCuenta, existeCuenta, conCuenta, parsearRango,
} from './sisal-core.mjs';
import { repoNube, listarProgramadas } from './sisal-nube.mjs';
import * as ui from './sisal-ui.mjs';
import { existsSync } from 'node:fs';
import { VERSION } from './sisal-update.mjs';

const SALIR = Symbol('salir');
const VOLVER = Symbol('volver'); // Esc en el modo con flechas: abandona la acción y vuelve al menú

// El backend envía el parentesco como una letra:
// A titular, B padre, C madre, D cónyuge; de la E en adelante, los hijos/as por orden
// (E = el/la mayor, F = el/la siguiente, …).
const PARENTESCOS = { A: 'titular', B: 'padre', C: 'madre', D: 'cónyuge' };
function parentesco(cod) {
  const c = String(cod ?? '').trim().toUpperCase();
  if (PARENTESCOS[c]) return PARENTESCOS[c];
  if (/^[E-Z]$/.test(c)) {
    const n = c.charCodeAt(0) - 'E'.charCodeAt(0) + 1;
    return n === 1 ? 'hijo/a mayor' : `hijo/a ${n}.º`;
  }
  return `parentesco ${c || '?'}`;
}
const linea = () => console.log('─'.repeat(60));
const DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
/** "2026-12-01…" → "mar 01/12/2026" */
function fechaLarga(f) {
  const d = new Date(`${String(f).slice(0, 10)}T12:00:00`);
  return Number.isNaN(d.getTime()) ? String(f).slice(0, 10) : `${DIAS[d.getDay()]} ${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
}

export async function menu({ ask, confirmar, tabla, comandos, hacerReserva, aviso = null }) {
  const tui = ui.interactivo();
  const msg = tui ? ui.nota : {
    ok: (t) => console.log(`✅ ${t}`), error: (t) => console.log(`\n❌ ${t}`),
    aviso: (t) => console.log(`⚠️  ${t}`), info: (t) => console.log(t),
  };
  const cargar = (que, trabajo, hecho) => ui.cargando(que, trabajo, hecho);

  /**
   * Pide un texto. Con flechas, Esc vuelve al menú. `validar(v)` devuelve un error o nada.
   * Sin terminal, corta todo el menú si se cierra la entrada (Ctrl+D / fin de archivo).
   */
  async function preguntar(q, { defecto = '', ejemplo = '', validar, vacio } = {}) {
    if (tui) {
      const r = await ui.texto(q, { defecto, ejemplo, validar, vacio });
      if (r === undefined) throw VOLVER;
      return r;
    }
    for (;;) {
      const extra = defecto ? ` (Enter = ${defecto})` : ejemplo ? ` (${ejemplo})` : '';
      let r = await ask(`${q}${extra}: `);
      if (r === null) throw SALIR;
      r = r || defecto;
      const err = validar?.(r);
      if (!err) return r;
      console.log(err);
    }
  }
  async function pausa() {
    if (tui) return ui.pausa();
    if ((await ask('\nEnter para volver al menú… ')) === null) throw SALIR;
  }

  /**
   * Elegir de una lista. `cero` es una opción extra al principio (p. ej. "Cualquiera") que devuelve null.
   * Con flechas: Esc o «Volver» regresan al menú. Sin terminal: lista numerada; 0 = volver (devuelve undefined)
   * y, si `filtrable`, escribir texto filtra.
   */
  async function elegir(titulo, items, etiqueta, { cero = null, filtrable = false, porDefecto = null, max = Infinity, pista = null } = {}) {
    if (tui) {
      const NADA = {};
      const opciones = [
        ...(cero ? [{ label: cero, value: NADA }] : []),
        ...items.map((it) => ({ label: etiqueta(it), hint: pista?.(it), value: it })),
        { label: '← Volver al menú', value: VOLVER },
      ];
      const inicial = porDefecto ? opciones.findIndex((o) => o.value === porDefecto) : 0;
      const r = await ui.seleccionar(titulo, opciones, { inicial: Math.max(0, inicial), filtrable: filtrable || items.length > 12 });
      if (r === undefined || r === VOLVER) throw VOLVER;
      return r === NADA ? null : r;
    }
    let todos = items;
    for (;;) {
      const vista = todos.slice(0, max);
      console.log(`\n${titulo}`);
      if (cero) console.log(`   0) ${cero}`);
      vista.forEach((it, i) => console.log(`  ${String(i + 1).padStart(2)}) ${etiqueta(it)}${it === porDefecto ? '  ★' : ''}`));
      if (!vista.length) console.log('   (nada coincide)');
      const pistas = [
        'número',
        filtrable ? 'texto para filtrar' : null,
        porDefecto ? 'Enter = ★' : null,
        cero ? null : '0 = volver',
      ].filter(Boolean).join(' · ');
      const r = await ask(`Elige (${pistas}): `);
      if (r === null) throw SALIR;
      if (r === '' && porDefecto) return porDefecto;
      if (r === '0') return cero ? null : undefined;
      if (r === '') continue;
      const n = Number(r);
      if (Number.isInteger(n) && n >= 1 && n <= vista.length) return vista[n - 1];
      if (filtrable && Number.isNaN(n)) {
        const f = norm(r);
        todos = items.filter((it) => norm(etiqueta(it)).includes(f));
        if (todos.length === 1) return todos[0];
        if (todos.length > max) console.log(`(${todos.length} coinciden; se muestran ${max}.)`);
        continue;
      }
      console.log('Opción no válida.');
    }
  }

  let afiliadosCache = null;
  const pacienteDef = () => afiliadosCache?.find((a) => a.cod_afiliado === loadCfg().afiliado) ?? null;
  async function elegirPaciente() {
    if (!afiliadosCache) afiliadosCache = await cargar('Cargando pacientes', () => ep.afiliados(), (l) => `${l.length} paciente(s) en la cuenta`);
    const def = pacienteDef();
    if (afiliadosCache.length === 1) return afiliadosCache[0];
    return elegir(tui ? '¿Para qué paciente?' : '¿Para qué paciente?', afiliadosCache,
      (a) => (tui ? a.nombres : `${a.nombres} · ${parentesco(a.cod_paren)} · ${a.cod_afiliado}`),
      { porDefecto: def, pista: (a) => `${parentesco(a.cod_paren)} · ${a.cod_afiliado}${a === def ? ' · por defecto' : ''}` });
  }

  async function elegirEspecialidad(c) {
    const esps = await cargar('Cargando especialidades', () => ep.especialidades(c), (l) => `${l.length} especialidad(es) disponible(s)`);
    return elegir(tui ? 'Elige la especialidad' : 'Especialidad:', esps, (e) => e.consultorio, { filtrable: true });
  }

  async function elegirFiltros(c, esp) {
    const meds = await cargar('Cargando médicos', () => ep.medicos(c, esp.codigo), (l) => `${l.length} médico(s) en ${esp.consultorio}`);
    const med = await elegir(tui ? 'Médico' : 'Médico:', meds, (m) => m.medico, { cero: 'Cualquiera', filtrable: true });
    if (med === undefined) return undefined;
    const turnos = [{ t: 'mañana', n: 'Mañana' }, { t: 'tarde', n: 'Tarde' }];
    const tur = await elegir(tui ? 'Turno' : 'Turno:', turnos, (x) => x.n, { cero: 'Cualquiera' });
    if (tur === undefined) return undefined;
    const desde = await preguntar('Desde qué fecha', {
      ejemplo: 'AAAA-MM-DD · Enter = cualquiera', vacio: 'cualquiera',
      validar: (v) => (v && !/^\d{4}-\d{2}-\d{2}$/.test(v) ? 'Escríbela así: 2026-12-21 (o déjala vacía)' : ''),
    });
    return {
      esp: esp.codigo,
      ...(med ? { medico: med.cod_psaco } : {}),
      ...(tur ? { turno: tur.t } : {}),
      ...(desde ? { desde } : {}),
    };
  }

  /** Contexto para un paciente elegido (sin cambiar el paciente por defecto). */
  const ctx = (pac) => ({ ...contexto(), afiliado: pac.cod_afiliado });

  // ---------- acciones ----------
  async function buscarYReservar() {
    const pac = await elegirPaciente(); if (!pac) return;
    const c = ctx(pac);
    const esp = await elegirEspecialidad(c); if (!esp) return;
    const filtros = await elegirFiltros(c, esp); if (!filtros) return;
    for (;;) {
      const { totalProgramaciones, cupos } = await cargar(`Buscando cupos de ${esp.consultorio}`, () => buscarCupos(c, filtros),
        (r) => `${r.cupos.reduce((n, p) => n + p.libres.length, 0)} hora(s) libre(s) en ${r.totalProgramaciones} turno(s)`);
      if (!cupos.length) {
        msg.aviso(`No hay horas libres (${totalProgramaciones} turnos revisados).`);
        if (await confirmar('¿Quieres vigilar esta búsqueda hasta que se libere un cupo?')) {
          return vigilar({ pac, filtros, esp });
        }
        return;
      }
      // Una opción por cada hora libre, en orden de fecha y hora.
      const opciones = cupos.flatMap((p) => p.libres.map((h) => ({ p, h })));
      const MAX = 40;
      if (!tui && opciones.length > MAX) console.log(`\n(${opciones.length} horas libres; se muestran las ${MAX} más próximas. Escribe una fecha como 2026-12-21 o un apellido para filtrar.)`);
      const op = await elegir(`Horas libres de ${esp.consultorio} para ${pac.nombres}${tui ? '' : ':'}`, opciones,
        ({ p, h }) => `${fechaLarga(p.fecha)}  ${h}  ${p.turno.padEnd(6)}  ${p.medico}`, { filtrable: true, max: MAX });
      if (!op) return;
      const detalle = `${op.p.fecha.slice(0, 10)} ${op.p.turno} con ${op.p.medico}`;
      try {
        await hacerReserva(c, op.p.numprogramacion, op.h, { detalle });
        return;
      } catch (e) {
        if (e instanceof SesionExpirada) throw e;
        msg.error(e.message);
        if (!(await confirmar('¿Buscar de nuevo y elegir otra hora?'))) return;
      }
    }
  }

  async function vigilar(prev) {
    let pac, filtros;
    if (prev) ({ pac, filtros } = prev);
    else {
      pac = await elegirPaciente(); if (!pac) return;
      const esp = await elegirEspecialidad(ctx(pac)); if (!esp) return;
      filtros = await elegirFiltros(ctx(pac), esp); if (!filtros) return;
    }
    const cada = Number(await preguntar('¿Cada cuántos segundos revisar? (mínimo 30)', {
      defecto: '60', validar: (v) => (Number.isFinite(Number(v)) && Number(v) >= 30 ? '' : 'Un número de 30 o más.'),
    }));
    const auto = await confirmar('¿Reservar automáticamente sin preguntarte cuando aparezca un cupo?');
    const partes = Object.entries({ ...filtros, afiliado: pac.cod_afiliado, cada }).map(([k, v]) => `--${k} ${v}`);
    msg.info(`Equivale a:  sisal cazar ${partes.join(' ')}${auto ? ' --auto' : ''}`);
    msg.info('Ctrl+C para detener.\n');
    await comandos.cazar({ ...filtros, afiliado: pac.cod_afiliado, cada: String(cada), ...(auto ? { auto: true } : {}) });
  }

  async function elegirCita(titulo) {
    const cs = await cargar('Cargando tus citas', () => misCitas(), (l) => `${l.length} cita(s) reservada(s)`);
    if (!cs.length) { msg.info('No tienes citas reservadas.'); return undefined; }
    return elegir(titulo, cs, (x) => `${x.fecha}  ${x.especialidad.padEnd(16)} ${x.medico}${tui ? '' : ` · ${x.paciente}`}`, { pista: (x) => x.paciente });
  }

  async function anular() {
    const cita = await elegirCita('¿Qué cita quieres anular?'); if (!cita) return;
    msg.info(`Cita ${cita.cita}: ${cita.fecha} · ${cita.especialidad} · ${cita.medico} · ${cita.paciente}`);
    if (!(await confirmar('¿ANULAR esta cita? No se puede deshacer; tendrías que volver a reservar'))) {
      msg.info('No se anuló nada.');
      return;
    }
    await cargar('Anulando', () => ep.anular(cita.cita, cita.afiliado), `Cita ${cita.cita} anulada.`);
  }

  async function pdf() {
    const cita = await elegirCita('¿De qué cita quieres el comprobante?'); if (!cita) return;
    const ruta = await cargar('Descargando PDF', () => guardarPdfCita({ ...contexto(), afiliado: cita.afiliado }, cita.cita, process.cwd()),
      (r) => (r ? `PDF guardado: ${r}` : 'No se pudo descargar el PDF.'));
    if (!ruta && !tui) console.log('❌ No se pudo descargar el PDF.');
  }

  /** Corre un comando que imprime una tabla: primero el spinner, después la tabla completa. */
  async function listado(que, f) {
    const lineas = [];
    const original = console.log;
    await cargar(que, async () => {
      if (tui) console.log = (...a) => lineas.push(a.join(' '));
      try { await f(); } finally { console.log = original; }
    });
    if (lineas.length) console.log(`\n${lineas.join('\n')}`);
  }

  async function cambiarPaciente() {
    afiliadosCache = null;
    const pac = await elegirPaciente(); if (!pac) return;
    saveCfg({ ...loadCfg(), afiliado: pac.cod_afiliado });
    msg.ok(`Paciente por defecto: ${pac.nombres} (${parentesco(pac.cod_paren)}) · Afiliado: ${pac.cod_afiliado}`);
  }

  // ---------- cuentas (cada cuenta = un usuario de SISAL = un token, con sus propios pacientes) ----------
  async function cambiarCuenta() {
    const activa = cuentaActual();
    const cuentas = listarCuentas();
    const NUEVA = { nombre: null };
    const lista = [...cuentas, NUEVA];
    const etiqueta = (x) => x === NUEVA
      ? 'Agregar otra cuenta (otro usuario de SISAL)'
      : `${x.nombre}${x.titular ? ` · titular: ${x.titular}` : ''}${x.tieneToken ? '' : ' · sin token'}`;
    const elegida = await elegir('¿Con qué cuenta quieres trabajar?', lista, etiqueta, { porDefecto: cuentas.find((x) => x.nombre === activa) });
    if (!elegida) return;
    let nombre = elegida.nombre;
    if (elegida === NUEVA) {
      msg.info('Una cuenta es otro usuario de SISAL (otra persona con su propio inicio de sesión).');
      msg.info('Los familiares de TU cuenta no necesitan cuenta aparte: elígelos en «Cambiar paciente».');
      const r = await preguntar('Nombre corto para la cuenta', {
        ejemplo: 'p. ej. esposa, papa · Enter = cancelar',
        validar: (v) => {
          if (!v) return '';
          try {
            const n = validarCuenta(v);
            return existeCuenta(n) ? `Ya existe la cuenta «${n}»; elígela de la lista.` : '';
          } catch (e) { return e.message; }
        },
      });
      if (!r) return;
      nombre = validarCuenta(r);
      try {
        await conCuenta(nombre, () => comandos.login());
      } catch (e) {
        if (e === SALIR || e === VOLVER) throw e;
        msg.error(e instanceof SesionExpirada ? 'El servidor rechazó ese token.' : e.message);
        return;
      }
    }
    if (nombre === activa) return;
    fijarCuentaActiva(nombre);
    afiliadosCache = null;
    msg.ok(`Ahora usas la cuenta «${nombre}».`);
    await verificarSesion();
    if (['vencida', 'sin-token'].includes(sesion.estado)) {
      msg.aviso(sesion.estado === 'vencida' ? 'Su sesión de SISAL venció.' : 'Esta cuenta todavía no tiene sesión guardada.');
      if (await confirmar('¿Iniciar sesión ahora con esta cuenta?')) await renovarToken();
    }
  }

  // ---------- estado de la sesión ----------
  let sesion = null; // resultado de estadoSesion()
  async function verificarSesion() {
    const textos = { vigente: 'Sesión de SISAL vigente', vencida: 'La sesión de SISAL venció', 'sin-token': 'No hay sesión guardada', desconocido: 'No pude verificar la sesión' };
    sesion = await cargar('Verificando tu sesión de SISAL', () => estadoSesion(), (r) => textos[r.estado] ?? r.estado);
    if (sesion.afiliados) afiliadosCache = sesion.afiliados;
  }
  const num = (f) => opciones.findIndex((o) => o.f === f) + 1;
  function lineaCuenta() {
    const cuentas = listarCuentas();
    if (cuentas.length < 2) return null; // con una sola cuenta no hace falta mostrarla
    const c = cuentaActual();
    const t = cuentas.find((x) => x.nombre === c)?.titular;
    return ` Cuenta: ${c}${t ? ` (${t})` : ''}   ·   ${cuentas.length} cuentas guardadas (elige ${num(cambiarCuenta)} para cambiar)`;
  }
  function lineaSesion() {
    switch (sesion?.estado) {
      case 'vigente': {
        const cod = loadCfg().afiliado;
        const def = pacienteDef();
        if (def) return ` Sesión: vigente ✓   ·   Paciente: ${def.nombres} (${parentesco(def.cod_paren)}) · Afiliado: ${def.cod_afiliado}`;
        if (cod) return ` Sesión: vigente ✓   ·   Afiliado: ${cod}`;
        return ` Sesión: vigente ✓   ·   Sin paciente por defecto (elige ${num(cambiarPaciente)})`;
      }
      case 'vencida': return ` Sesión: VENCIDA ✗  → elige ${num(renovarToken)} para renovarla`;
      case 'sin-token': return ` Sesión: no hay ninguna guardada  → elige ${num(renovarToken)} para agregarla`;
      default: return ` Sesión: sin verificar (${sesion?.motivo ?? 'sin datos'}); se comprobará al usarla`;
    }
  }
  const metodos = [
    { n: 'Abrir el navegador e iniciar sesión (guarda el token solo)', f: () => comandos.login() },
    { n: 'Ya copié el token con el marcador (o lo pego a mano)', f: () => comandos.token() },
  ];
  async function renovarToken() {
    try {
      const m = await elegir('¿Cómo quieres iniciar sesión?', metodos, (x) => x.n, { porDefecto: metodos[0] });
      if (!m) return;
      await m.f();
    } catch (e) {
      if (e === SALIR || e === VOLVER) throw e;
      msg.error(e instanceof SesionExpirada ? 'El servidor rechazó ese token.' : e.message);
    }
    afiliadosCache = null;
    await verificarSesion();
  }

  // ---------- reservas programadas en la nube ----------
  function sinNube() {
    if (repoNube()) return false;
    msg.aviso('Las reservas programadas corren en GitHub (con la PC apagada) y hay que prepararlas una sola vez.');
    msg.info('En una terminal corre:  sisal nube preparar   (necesita GitHub CLI con sesión: gh auth login)');
    return true;
  }
  const esFechaHora = (v) => /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$/.test(v);
  const instante = (v) => { const [f, h] = v.split(' '); return Date.parse(`${f}T${h.padStart(5, '0')}:00-05:00`); };

  async function programarNube() {
    if (sinNube()) return;
    msg.info('Para cuando SISAL anuncia a qué hora libera cupos: a esa hora, GitHub busca y reserva por ti.');
    const pac = await elegirPaciente(); if (!pac) return;
    const c = ctx(pac);
    const esps = await cargar('Cargando especialidades', () => ep.especialidades(c), (l) => `${l.length} especialidad(es) disponible(s)`);
    let elegidas;
    if (tui) {
      elegidas = await ui.seleccionarVarios('Especialidades (una o varias del mismo anuncio)', esps.map((e) => ({ label: e.consultorio, value: e })));
      if (!elegidas) throw VOLVER;
    } else {
      const e = await elegir('Especialidad:', esps, (x) => x.consultorio, { filtrable: true });
      if (!e) return;
      elegidas = [e];
    }
    let medico = null;
    if (elegidas.length === 1) {
      const meds = await cargar('Cargando médicos', () => ep.medicos(c, elegidas[0].codigo), (l) => `${l.length} médico(s) hoy en ${elegidas[0].consultorio}`);
      const m = await elegir(tui ? 'Médico' : 'Médico:', meds, (x) => x.medico, { cero: 'Cualquiera (los del mes nuevo quizá aún no aparecen)', filtrable: true });
      if (m === undefined) return;
      medico = m?.cod_psaco ?? null;
    }
    const cuando = await preguntar('¿Cuándo libera SISAL los cupos? (fecha y hora de Perú)', {
      ejemplo: 'AAAA-MM-DD HH:mm, p. ej. 2026-12-19 15:00',
      validar: (v) => (!esFechaHora(v) ? 'Escríbelo así: 2026-12-19 15:00' : instante(v) <= Date.now() ? 'Esa hora ya pasó.' : ''),
    });
    const modos = [
      { n: 'Cualquier día y hora: la primera que salga', v: 'todo' },
      { n: 'Solo un rango (turno, días u horas)', v: 'uno' },
      { n: 'Varios rangos en orden de preferencia', v: 'varios' },
    ];
    const modo = await elegir(tui ? '¿Qué citas te sirven?' : '¿Qué citas te sirven?', modos, (x) => x.n, { porDefecto: modos[0] });
    if (!modo) return;
    const rangos = [];
    let esperar = null;
    if (modo.v !== 'todo') {
      msg.info('Un rango junta turno, días y horas. Ejemplos:  mañana 2027-01-01..2027-01-10  ·  tarde  ·  08:00-11:00 ..2027-01-15');
      for (;;) {
        const n = rangos.length;
        const r = await preguntar(n ? `Rango ${n + 1} (menos preferido) · Enter = terminar` : (modo.v === 'varios' ? 'Rango 1 (el preferido)' : 'Rango'), {
          ejemplo: n ? '' : 'mañana 2027-01-01..2027-01-10', vacio: 'listo',
          validar: (v) => {
            if (!v) return n ? '' : 'Escribe un rango.';
            try { parsearRango(v); return ''; } catch (e) { return e.message; }
          },
        });
        if (!r) break;
        rangos.push(r);
        if (modo.v === 'uno') break;
      }
      if (rangos.length > 1) {
        esperar = await preguntar('¿Cuántos minutos esperar por cada rango preferido antes de aceptar el siguiente?', {
          defecto: '5', validar: (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? '' : 'Un número de minutos (0 = aceptar cualquiera desde el inicio).'),
        });
      }
    }
    await comandos.programar({
      cuando, esp: elegidas.map((e) => e.codigo).join(','), paciente: pac.cod_afiliado,
      ...(medico ? { medico } : {}), ...(rangos.length ? { rango: rangos } : {}), ...(esperar !== null ? { esperar } : {}),
    });
  }

  async function verProgramadas() {
    if (sinNube()) return;
    const { repo, programadas } = await cargar('Revisando el repositorio de la nube', async () => listarProgramadas(), (r) => `${r.programadas.length} programada(s)`);
    if (!programadas.length) { msg.info('No hay reservas programadas.'); return; }
    console.log();
    tabla(programadas.map((p) => ({
      cuando: p.cuandoLocal, estado: p.estado, paciente: p.nombrePaciente, especialidad: p.nombreEspecialidad, medico: p.nombreMedico ?? '(cualquiera)',
      resultado: p.resultado ? (p.resultado.ok ? `✅ ${p.resultado.fecha} ${p.resultado.hora}` : `❌ ${p.resultado.motivo.slice(0, 40)}`) : '',
    })), ['cuando', 'estado', 'paciente', 'especialidad', 'medico', 'resultado']);
    console.log(`\nDetalle: https://github.com/${repo}\n`);
    const pend = programadas.filter((p) => p.estado === 'pendiente');
    if (!pend.length || !(await confirmar('¿Cancelar alguna programada pendiente?'))) return;
    const porGrupo = new Map();
    for (const p of pend) if (p.grupo) porGrupo.set(p.grupo, [...(porGrupo.get(p.grupo) ?? []), p]);
    const items = [
      ...[...porGrupo].filter(([, l]) => l.length > 1)
        .map(([g, l]) => ({ id: g, t: `Todas las de ${l[0].cuandoLocal} (${l.map((x) => x.nombreEspecialidad).join(', ')})` })),
      ...pend.map((p) => ({ id: p.id, t: `${p.cuandoLocal} · ${p.nombreEspecialidad} · ${p.nombrePaciente}` })),
    ];
    const el = await elegir('¿Cuál cancelar?', items, (x) => x.t);
    if (!el) return;
    if (!(await confirmar(`¿Cancelar «${el.t}»?`))) return;
    await comandos['cancelar-programada']({ id: el.id });
  }

  const opciones = [
    { n: 'Buscar cupos y reservar', h: 'especialidad, día y hora', f: buscarYReservar },
    { n: 'Vigilar una especialidad hasta que se libere un cupo', f: () => vigilar() },
    { n: 'Programar una reserva en la nube', h: 'para la hora en que SISAL libera cupos', f: programarNube },
    { n: 'Ver o cancelar reservas programadas', f: verProgramadas },
    { n: 'Ver mis próximas citas', f: () => listado('Cargando tus citas', () => comandos.citas()) },
    { n: 'Ver historial de citas', f: () => listado('Cargando el historial', () => comandos.historial({ todas: true })) },
    { n: 'Anular una cita', f: anular },
    { n: 'Descargar comprobante PDF', f: pdf },
    { n: 'Cambiar paciente por defecto', h: () => pacienteDef()?.nombres, f: cambiarPaciente },
    { n: 'Cambiar de cuenta / agregar otra cuenta de SISAL', h: () => (listarCuentas().length > 1 ? `ahora: ${cuentaActual()}` : null), f: cambiarCuenta },
    { n: 'Iniciar sesión / renovar token', h: () => ({ vencida: 'la sesión venció', 'sin-token': 'no hay sesión' })[sesion?.estado], f: renovarToken },
    { n: 'Instalar el marcador «Copiar token SISAL»', f: () => comandos.marcador() },
  ];

  /** Pantalla de inicio: letras grandes y recuadro con el saludo, la sesión y el paciente. */
  function cabecera() {
    ui.limpiarPantalla();
    ui.banner();
    console.log();
    const { c } = ui;
    const titular = loadCfg().titular ?? afiliadosCache?.find((a) => String(a.cod_paren).trim().toUpperCase() === 'A')?.nombres;
    const def = pacienteDef();
    const lineas = [['sisal · citas del Hospital FAP', c.bold], ''];
    if (titular) lineas.push([`Hola, ${titular}`, c.bold]);
    switch (sesion?.estado) {
      case 'vigente': lineas.push(['sesión vigente ✓', c.green]); break;
      case 'vencida': lineas.push(['sesión vencida: elige «Iniciar sesión»', c.red]); break;
      case 'sin-token': lineas.push(['sin sesión guardada: elige «Iniciar sesión»', c.yellow]); break;
      default: lineas.push([`sesión sin verificar (${sesion?.motivo ?? 'sin datos'})`, c.yellow]);
    }
    if (def) lineas.push(`Paciente: ${def.nombres} (${parentesco(def.cod_paren)})`);
    if (listarCuentas().length > 1) lineas.push([`Cuenta: ${cuentaActual()}`, c.gray]);
    if (aviso) lineas.push('', [aviso, c.yellow]);
    lineas.push('', [`v${VERSION} · Elige una opción ↓`, c.gray]);
    ui.caja(lineas);
    console.log();
  }

  try {
    const sinToken = !existsSync(archivoToken()) && !process.env.SISAL_TOKEN;
    if (tui) {
      // Con flechas no se pregunta al arrancar: el recuadro muestra el estado y el cursor ya está en «Iniciar sesión».
      if (sinToken) sesion = { estado: 'sin-token' }; else await verificarSesion();
    } else {
      if (aviso) console.log(`ℹ️  ${aviso}\n`);
      if (sinToken) {
        console.log(cuentaActual() === CUENTA_PRINCIPAL
          ? 'Todavía no hay una sesión guardada. Vamos a iniciar sesión primero.'
          : `La cuenta «${cuentaActual()}» todavía no tiene sesión guardada. Vamos a iniciar sesión primero.`);
        await renovarToken(); // ya verifica la sesión al terminar
      } else await verificarSesion();
      if (sesion.estado === 'vencida') {
        console.log('\nTu sesión de SISAL venció.');
        if (await confirmar('¿Renovar el token ahora?')) await renovarToken();
      }
    }
    let ultima = 0;
    for (;;) {
      let op;
      if (tui) {
        cabecera();
        const inicial = ['vencida', 'sin-token'].includes(sesion?.estado) ? opciones.findIndex((o) => o.f === renovarToken) : ultima;
        op = await ui.seleccionar('¿Qué quieres hacer?', [
          ...opciones.map((o) => ({ label: o.n, hint: typeof o.h === 'function' ? o.h() : o.h, value: o })),
          { label: 'Salir', value: null },
        ], { inicial, visibles: 13, alSalir: 'salir' });
        if (!op) break;
        ultima = opciones.indexOf(op);
      } else {
        linea();
        console.log(` SISAL FAP · citas   (sisal-cita v${VERSION})`);
        const lc = lineaCuenta();
        if (lc) console.log(lc);
        console.log(lineaSesion());
        linea();
        opciones.forEach((o, i) => console.log(` ${String(i + 1).padStart(2)}) ${o.n}`));
        console.log('  0) Salir');
        const r = await ask('\n¿Qué quieres hacer? ');
        if (r === null) throw SALIR;
        if (r === '0' || norm(r) === 'salir') break;
        op = opciones[Number(r) - 1];
        if (!op) { console.log('Opción no válida.'); continue; }
      }
      try {
        await op.f();
        if (sesion?.estado === 'desconocido' && op.f !== renovarToken) sesion = { estado: 'vigente' }; // si funcionó, la sesión sirve
      } catch (e) {
        if (e === SALIR) throw e;
        if (e === VOLVER) continue; // Esc: de vuelta al menú, sin pausa
        if (e instanceof SesionExpirada) {
          sesion = { estado: 'vencida' };
          msg.error('Tu sesión de SISAL venció.');
          if (await confirmar('¿Iniciar sesión ahora?')) {
            try { await renovarToken(); } catch (e2) { if (e2 !== VOLVER) throw e2; }
          }
        } else if (/No hay token guardado/.test(e.message)) {
          sesion = { estado: 'sin-token' };
          msg.error('No hay una sesión guardada.');
          if (await confirmar('¿Iniciar sesión ahora?')) {
            try { await renovarToken(); } catch (e2) { if (e2 !== VOLVER) throw e2; }
          }
        } else msg.error(e.message);
      }
      await pausa();
    }
  } catch (e) {
    if (e !== SALIR && e !== VOLVER) throw e;
  }
  console.log('\nHasta luego.');
}
