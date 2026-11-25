// Menú interactivo de `sisal`: guía paso a paso sin tener que saber códigos ni comandos.
import {
  SesionExpirada, ep, contexto, buscarCupos, loadCfg, saveCfg, norm,
  misCitas, guardarPdfCita, archivoToken, estadoSesion,
  CUENTA_PRINCIPAL, cuentaActual, listarCuentas, fijarCuentaActiva, validarCuenta, existeCuenta, conCuenta,
} from './sisal-core.mjs';
import { existsSync } from 'node:fs';
import { VERSION } from './sisal-update.mjs';

const SALIR = Symbol('salir');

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
const esperando = (que) => console.log(`⏳ ${que}… (el servidor de la FAP puede tardar)`);

export async function menu({ ask, confirmar, confirmarSi, tabla, comandos, mostrarCupos, hacerReserva }) {
  // Pregunta que corta todo el menú si se cierra la entrada (Ctrl+D / fin de archivo).
  const preguntar = async (q) => {
    const r = await ask(q);
    if (r === null) throw SALIR;
    return r;
  };
  const pausa = () => preguntar('\nEnter para volver al menú… ');

  /**
   * Lista numerada para elegir. Si `filtrable`, escribir texto filtra la lista.
   * `cero` es la etiqueta de la opción 0 (p. ej. "Cualquiera"); sin ella, 0 = volver.
   * Devuelve el elemento, `null` para la opción 0 o `undefined` para volver.
   */
  async function elegir(titulo, items, etiqueta, { cero = null, filtrable = false, porDefecto = null, max = Infinity } = {}) {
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
      const r = await preguntar(`Elige (${pistas}): `);
      if (r === '' && porDefecto) return porDefecto;
      if (r === '0') return cero ? null : undefined;
      if (r === '' && !porDefecto) continue;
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
  async function elegirPaciente() {
    if (!afiliadosCache) { esperando('Cargando pacientes'); afiliadosCache = await ep.afiliados(); }
    const cfg = loadCfg();
    const def = afiliadosCache.find((a) => a.cod_afiliado === cfg.afiliado) ?? null;
    if (afiliadosCache.length === 1) return afiliadosCache[0];
    return elegir('¿Para qué paciente?', afiliadosCache,
      (a) => `${a.nombres} · ${parentesco(a.cod_paren)} · ${a.cod_afiliado}`, { porDefecto: def });
  }

  async function elegirEspecialidad(c) {
    esperando('Cargando especialidades');
    const esps = await ep.especialidades(c);
    return elegir('Especialidad:', esps, (e) => e.consultorio, { filtrable: true });
  }

  async function elegirFiltros(c, esp) {
    esperando('Cargando médicos');
    const meds = await ep.medicos(c, esp.codigo);
    const med = await elegir('Médico:', meds, (m) => m.medico, { cero: 'Cualquiera', filtrable: true });
    if (med === undefined) return undefined;
    const turnos = [{ t: 'mañana', n: 'Mañana' }, { t: 'tarde', n: 'Tarde' }];
    const tur = await elegir('Turno:', turnos, (x) => x.n, { cero: 'Cualquiera' });
    if (tur === undefined) return undefined;
    const desde = await preguntar('Desde qué fecha (AAAA-MM-DD, Enter = cualquiera): ');
    if (desde && !/^\d{4}-\d{2}-\d{2}$/.test(desde)) console.log('Fecha no válida, se ignora.');
    return {
      esp: esp.codigo,
      ...(med ? { medico: med.cod_psaco } : {}),
      ...(tur ? { turno: tur.t } : {}),
      ...(/^\d{4}-\d{2}-\d{2}$/.test(desde) ? { desde } : {}),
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
      esperando(`Buscando cupos de ${esp.consultorio}`);
      const { totalProgramaciones, cupos } = await buscarCupos(c, filtros);
      if (!cupos.length) {
        console.log(`\nNo hay horas libres (${totalProgramaciones} turnos revisados).`);
        if (await confirmar('¿Quieres vigilar esta búsqueda hasta que se libere un cupo?')) {
          return vigilar({ pac, filtros, esp });
        }
        return;
      }
      // Una opción por cada hora libre, agrupadas por fecha.
      const opciones = cupos.flatMap((p) => p.libres.map((h) => ({ p, h })));
      const MAX = 40;
      if (opciones.length > MAX) console.log(`\n(${opciones.length} horas libres; se muestran las ${MAX} más próximas. Escribe una fecha como 2026-12-21 o un apellido para filtrar.)`);
      const op = await elegir(`Horas libres de ${esp.consultorio} para ${pac.nombres}:`, opciones,
        ({ p, h }) => `${p.fecha.slice(0, 10)} ${h}  ${p.turno.padEnd(6)}  ${p.medico}`, { filtrable: true, max: MAX });
      if (!op) return;
      const detalle = `${op.p.fecha.slice(0, 10)} ${op.p.turno} con ${op.p.medico}`;
      try {
        await hacerReserva(c, op.p.numprogramacion, op.h, { detalle });
        return;
      } catch (e) {
        if (e instanceof SesionExpirada) throw e;
        console.log(`\n❌ ${e.message}`);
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
    const cada = Number(await preguntar('¿Cada cuántos segundos revisar? (mínimo 30, Enter = 60): ')) || 60;
    const auto = await confirmar('¿Reservar automáticamente sin preguntarte cuando aparezca un cupo?');
    const partes = Object.entries({ ...filtros, afiliado: pac.cod_afiliado, cada: Math.max(30, cada) }).map(([k, v]) => `--${k} ${v}`);
    console.log(`\nEquivale a:  sisal cazar ${partes.join(' ')}${auto ? ' --auto' : ''}`);
    console.log('Ctrl+C para detener.\n');
    await comandos.cazar({ ...filtros, afiliado: pac.cod_afiliado, cada: String(Math.max(30, cada)), ...(auto ? { auto: true } : {}) });
  }

  async function elegirCita(titulo) {
    esperando('Cargando tus citas');
    const cs = await misCitas();
    if (!cs.length) { console.log('\nNo tienes citas reservadas.'); return undefined; }
    return elegir(titulo, cs, (x) => `${x.fecha}  ${x.especialidad.padEnd(16)} ${x.medico} · ${x.paciente}`);
  }

  async function anular() {
    const cita = await elegirCita('¿Qué cita quieres anular?'); if (!cita) return;
    console.log(`\nCita ${cita.cita}: ${cita.fecha} · ${cita.especialidad} · ${cita.medico} · ${cita.paciente}`);
    if (!(await confirmar('¿ANULAR esta cita? No se puede deshacer; tendrías que volver a reservar'))) {
      console.log('No se anuló nada.');
      return;
    }
    esperando('Anulando');
    await ep.anular(cita.cita, cita.afiliado);
    console.log(`✅ Cita ${cita.cita} anulada.`);
  }

  async function pdf() {
    const cita = await elegirCita('¿De qué cita quieres el comprobante?'); if (!cita) return;
    esperando('Descargando PDF');
    const ruta = await guardarPdfCita({ ...contexto(), afiliado: cita.afiliado }, cita.cita, process.cwd());
    console.log(ruta ? `✅ PDF guardado: ${ruta}` : '❌ No se pudo descargar el PDF.');
  }

  async function cambiarPaciente() {
    afiliadosCache = null;
    const pac = await elegirPaciente(); if (!pac) return;
    saveCfg({ ...loadCfg(), afiliado: pac.cod_afiliado });
    console.log(`✅ Paciente por defecto: ${pac.nombres} (${parentesco(pac.cod_paren)}) · Afiliado: ${pac.cod_afiliado}`);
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
      console.log('\nUna cuenta es otro usuario de SISAL (otra persona con su propio inicio de sesión).');
      console.log('Los familiares de TU cuenta no necesitan cuenta aparte: elígelos en «Cambiar paciente».');
      for (;;) {
        const r = await preguntar('Nombre corto para la cuenta (p. ej. esposa, papa; Enter = cancelar): ');
        if (!r) return;
        try { nombre = validarCuenta(r); } catch (e) { console.log(e.message); continue; }
        if (existeCuenta(nombre)) { console.log(`Ya existe la cuenta «${nombre}»; elígela de la lista.`); return; }
        break;
      }
      try {
        await conCuenta(nombre, () => comandos.login());
      } catch (e) {
        if (e === SALIR) throw e;
        console.log(`\n❌ ${e instanceof SesionExpirada ? 'El servidor rechazó ese token.' : e.message}`);
        return;
      }
    }
    if (nombre === activa) return;
    fijarCuentaActiva(nombre);
    afiliadosCache = null;
    console.log(`\n✅ Ahora usas la cuenta «${nombre}».`);
    await verificarSesion();
    if (['vencida', 'sin-token'].includes(sesion.estado)) {
      console.log(sesion.estado === 'vencida' ? 'Su sesión de SISAL venció.' : 'Esta cuenta todavía no tiene sesión guardada.');
      if (await confirmar('¿Iniciar sesión ahora con esta cuenta?')) await renovarToken();
    }
  }

  // ---------- estado de la sesión ----------
  let sesion = null; // resultado de estadoSesion()
  async function verificarSesion() {
    console.log('⏳ Verificando tu sesión…');
    sesion = await estadoSesion();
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
        const def = afiliadosCache?.find((a) => a.cod_afiliado === cod);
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
      const m = await elegir('¿Cómo quieres renovar la sesión?', metodos, (x) => x.n, { porDefecto: metodos[0] });
      if (!m) return;
      await m.f();
    } catch (e) {
      if (e === SALIR) throw e;
      console.log(`\n❌ ${e instanceof SesionExpirada ? 'El servidor rechazó ese token.' : e.message}`);
    }
    afiliadosCache = null;
    await verificarSesion();
  }

  const opciones = [
    { n: 'Buscar cupos y reservar', f: buscarYReservar },
    { n: 'Vigilar una especialidad hasta que se libere un cupo', f: () => vigilar() },
    { n: 'Ver mis próximas citas', f: async () => { esperando('Cargando'); await comandos.citas(); } },
    { n: 'Ver historial de citas', f: async () => { esperando('Cargando'); await comandos.historial({ todas: true }); } },
    { n: 'Anular una cita', f: anular },
    { n: 'Descargar comprobante PDF', f: pdf },
    { n: 'Cambiar paciente por defecto', f: cambiarPaciente },
    { n: 'Cambiar de cuenta / agregar otra cuenta de SISAL', f: cambiarCuenta },
    { n: 'Renovar token de sesión', f: renovarToken },
    { n: 'Instalar el marcador «Copiar token SISAL»', f: () => comandos.marcador() },
  ];

  try {
    if (!existsSync(archivoToken()) && !process.env.SISAL_TOKEN) {
      console.log(cuentaActual() === CUENTA_PRINCIPAL
        ? 'Todavía no hay una sesión guardada. Vamos a iniciar sesión primero.'
        : `La cuenta «${cuentaActual()}» todavía no tiene sesión guardada. Vamos a iniciar sesión primero.`);
      await renovarToken(); // ya verifica la sesión al terminar
    } else await verificarSesion();
    if (sesion.estado === 'vencida') {
      console.log('\nTu sesión de SISAL venció.');
      if (await confirmar('¿Renovar el token ahora?')) await renovarToken();
    }
    for (;;) {
      linea();
      console.log(` SISAL FAP · citas   (sisal-cita v${VERSION})`);
      const lc = lineaCuenta();
      if (lc) console.log(lc);
      console.log(lineaSesion());
      linea();
      opciones.forEach((o, i) => console.log(` ${String(i + 1).padStart(2)}) ${o.n}`));
      console.log('  0) Salir');
      const r = await preguntar('\n¿Qué quieres hacer? ');
      if (r === '0' || norm(r) === 'salir') break;
      const op = opciones[Number(r) - 1];
      if (!op) { console.log('Opción no válida.'); continue; }
      try {
        await op.f();
        if (sesion?.estado === 'desconocido' && op.f !== renovarToken) sesion = { estado: 'vigente' }; // si funcionó, la sesión sirve
      } catch (e) {
        if (e === SALIR) throw e;
        if (e instanceof SesionExpirada) {
          sesion = { estado: 'vencida' };
          console.log('\n❌ Tu sesión de SISAL venció.');
          if (await confirmar('¿Renovar el token ahora?')) await renovarToken();
        } else if (/No hay token guardado/.test(e.message)) {
          sesion = { estado: 'sin-token' };
          console.log('\n❌ No hay una sesión guardada.');
          if (await confirmar('¿Agregar el token ahora?')) await renovarToken();
        } else console.log(`\n❌ ${e.message}`);
      }
      await pausa();
    }
  } catch (e) {
    if (e !== SALIR) throw e;
  }
  console.log('\nHasta luego.');
}
