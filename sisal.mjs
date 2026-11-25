#!/usr/bin/env node
// sisal: CLI para buscar cupos y reservar citas en SISAL / SIGHO WEB FAP.
import readline from 'node:readline';
import {
  SesionExpirada, ep, contexto, requiereAfiliado, buscarCupos, reservar,
  loadCfg, saveCfg, saveToken, norm, log, sleep, guardarPdfCita,
  misCitas, historial, buscarCitaAnulable, resolverEspecialidad,
} from './sisal-core.mjs';
import { VERSION, REPO, PAQUETE, ultimaVersion, esMasNueva, instalarVersion, registrarMcp, avisoActualizacion, fuenteUltimaVersion } from './sisal-update.mjs';
import { PATRON_TOKEN, tokenEnPortapapeles, vaciarPortapapeles, crearPaginaMarcador, abrirArchivo, MARCADOR } from './sisal-marcador.mjs';
import { obtenerTokenConNavegador } from './sisal-login.mjs';
import { prepararNube, subirToken, repoNube, programar, listarProgramadas, cancelarProgramada, relanzarPendientesProximas } from './sisal-nube.mjs';

/** Tras guardar un token nuevo, lo actualiza también en la nube si está configurada. */
function actualizarTokenNube() {
  if (!repoNube()) return;
  try {
    if (!subirToken()) return;
    log('Token actualizado también en la nube.');
    const ids = relanzarPendientesProximas();
    if (ids.length) log(`Relancé ${ids.length} reserva(s) programada(s) que empiezan pronto: ${ids.join(', ')}`);
  } catch (e) { log(`⚠️  No pude actualizar el token en la nube: ${e.message}`); }
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) args[k] = true;
      else { args[k] = v; i++; }
    } else args._.push(a);
  }
  return args;
}

// Una sola interfaz de teclado para toda la ejecución (el menú hace muchas preguntas seguidas).
// Las líneas se guardan en cola: lo que se teclea mientras el servidor responde no se pierde.
let rl = null;
let cerrado = false;
const cola = [];
let esperandoLinea = null;
function getRl() {
  if (!rl && !cerrado) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
    rl.on('line', (l) => {
      if (esperandoLinea) { const f = esperandoLinea; esperandoLinea = null; f(l); } else cola.push(l);
    });
    rl.on('close', () => {
      cerrado = true; rl = null;
      if (esperandoLinea) { const f = esperandoLinea; esperandoLinea = null; f(null); }
    });
  }
  return rl;
}
/** Pregunta y devuelve la respuesta sin espacios; null si se cerró la entrada (Ctrl+D / fin de archivo). */
async function ask(q, { hidden = false } = {}) {
  const r = getRl();
  process.stdout.write(q);
  if (cola.length) { const l = cola.shift(); if (!process.stdin.isTTY) process.stdout.write('\n'); return l.trim(); }
  if (!r) { process.stdout.write('\n'); return null; }
  const original = r._writeToOutput;
  if (hidden) r._writeToOutput = () => {}; // no mostrar lo que se pega
  const l = await new Promise((res) => { esperandoLinea = res; });
  if (hidden) { r._writeToOutput = original; process.stdout.write('\n'); }
  else if (!process.stdin.isTTY) process.stdout.write('\n');
  return l === null ? null : l.trim();
}
function cerrarTeclado() { rl?.close(); }
async function confirmar(q) {
  const r = norm(await ask(`${q} [s/N]: `));
  return r === 's' || r === 'si';
}
/** Como confirmar, pero Enter = sí. */
async function confirmarSi(q) {
  const r = await ask(`${q} [S/n]: `);
  if (r === null) return false;
  return !['n', 'no'].includes(norm(r));
}

function tabla(rows, cols) {
  if (!rows.length) { console.log('(sin resultados)'); return; }
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  const line = (vals) => vals.map((v, i) => String(v ?? '').padEnd(w[i])).join('  ');
  console.log(line(cols));
  console.log(w.map((n) => '-'.repeat(n)).join('  '));
  rows.forEach((r) => console.log(line(cols.map((c) => r[c]))));
}

function mostrarCupos(cupos) {
  tabla(cupos.map((p) => ({
    fecha: p.fecha.slice(0, 10), turno: p.turno, medico: p.medico, prog: p.numprogramacion,
    libres: `${p.libres.length}: ${p.libres.slice(0, 6).join(' ')}${p.libres.length > 6 ? ' …' : ''}`,
  })), ['fecha', 'turno', 'medico', 'prog', 'libres']);
}

async function hacerReserva(c, prog, horaCita, { sinPreguntar = false, detalle = '' } = {}) {
  requiereAfiliado(c);
  if (!sinPreguntar && !(await confirmar(`¿Reservar ${detalle || `programación ${prog}`} a las ${horaCita} para el afiliado ${c.afiliado}?`))) {
    console.log('Cancelado, no se reservó nada.');
    return null;
  }
  const d = await reservar(c, prog, horaCita);
  console.log(`\x07✅ Cita reservada. Código de cita (sec_cita): ${d?.sec_cita ?? '(no informado)'}`);
  if (d?.sec_cita) {
    const pdf = await guardarPdfCita(c, d.sec_cita, process.cwd());
    console.log(pdf ? `   PDF de la cita: ${pdf}` : '   Descarga el comprobante desde "Historial de citas" en la web.');
  }
  return d ?? {};
}

const comandos = {
  async token() {
    for (;;) {
      // 1) ¿Ya hay un token copiado (con el marcador)? Se usa sin pegar nada.
      let t = tokenEnPortapapeles();
      if (t && !(await confirmarSi('📋 Encontré un token de SISAL en el portapapeles. ¿Usarlo?'))) t = null;

      // 2) Si no, se explica cómo copiarlo y se espera.
      if (!t) {
        console.log('\nPara renovar la sesión (o usa  sisal login  y no copias nada):');
        console.log('  1) Inicia sesión en https://sisal.fap.mil.pe (resuelve el CAPTCHA).');
        console.log('  2) Haz clic en tu marcador «Copiar token SISAL».   (¿No lo tienes? Corre:  sisal marcador)');
        console.log('  3) Vuelve aquí y presiona Enter.');
        console.log('  Sin marcador: en la consola del navegador (F12) ejecuta  copy(sessionStorage.getItem("token"))  y presiona Enter aquí.\n');
        const crudo = await ask('Enter cuando lo hayas copiado (o pega el token; no se verá): ', { hidden: true });
        if (crudo === null) return;
        if (crudo.trim() === '') {
          t = tokenEnPortapapeles();
          if (!t) {
            console.log('No encontré un token de SISAL en el portapapeles.');
            if (await confirmar('¿Intentar de nuevo?')) continue;
            return;
          }
        } else {
          // Pegado a mano: tolera comillas, "Bearer " y el token pegado dos veces.
          const limpio = crudo.replace(/Bearer\s+/gi, '');
          t = limpio.split(/["'\s]+/).find((s) => PATRON_TOKEN.test(s)) ?? limpio.trim();
          if (!PATRON_TOKEN.test(t)) {
            console.log(`Eso no parece un token de SISAL (se esperaba algo como 1234567|abc…, ${t.length} caracteres recibidos).`);
            if (await confirmar('¿Intentar de nuevo?')) continue;
            if (!(await confirmar('¿Guardarlo de todas formas?'))) return;
          }
        }
      }

      saveToken(t);
      // No dejar el token en el portapapeles, donde cualquier programa puede leerlo.
      if (tokenEnPortapapeles() === t && vaciarPortapapeles()) log('Portapapeles vaciado.');
      log('Token guardado. Verificando (puede tardar si el servidor está lento)…');
      actualizarTokenNube();
      try {
        await comandos.afiliados();
        return;
      } catch (e) {
        if (e instanceof SesionExpirada) {
          console.log('❌ El servidor rechazó el token (inválido o vencido). ¿Iniciaste sesión de nuevo antes de copiarlo?');
          if (await confirmar('¿Intentar con otro token?')) continue;
          throw e;
        }
        console.log(`⚠️  El token quedó guardado, pero no se pudo verificar: ${e.message}`);
        console.log('   Es un problema de conexión con el servidor, no del token. Prueba luego con:  sisal afiliados');
        return;
      }
    }
  },

  async login(args) {
    const minutos = Number(args?.minutos ?? 10);
    console.log('Voy a abrir una ventana del navegador en SISAL.');
    console.log('  1) Inicia sesión y resuelve el CAPTCHA como siempre.');
    console.log('  2) Cuando entres, tomo el token y cierro la ventana yo solo.');
    console.log(`  (Esperaré hasta ${minutos} minutos. Ctrl+C para cancelar.)\n`);
    const t = await obtenerTokenConNavegador({
      minutos,
      alAbrir: (nav) => log(`Abrí ${/msedge/i.test(nav) ? 'Microsoft Edge' : /chrome/i.test(nav) ? 'Google Chrome' : nav} con el perfil de sisal. Esperando tu inicio de sesión…`),
    });
    saveToken(t);
    log('✅ Sesión detectada; token guardado. Verificando…');
    actualizarTokenNube();
    try {
      await comandos.afiliados();
    } catch (e) {
      if (e instanceof SesionExpirada) throw new Error('El servidor rechazó el token recién obtenido. Intenta  sisal login  de nuevo.');
      console.log(`⚠️  El token quedó guardado, pero no se pudo verificar: ${e.message}`);
    }
  },

  // ---------- reservas programadas en la nube ----------
  async nube(args) {
    const sub = args._[1] ?? 'estado';
    if (sub === 'preparar') {
      console.log('Preparando tu repositorio PRIVADO de programaciones en GitHub…');
      const r = await prepararNube({ repo: args.repo });
      console.log(`✅ ${r.creado ? 'Creado' : 'Listo'}: https://github.com/${r.repo}`);
      console.log(r.token ? '   Token de SISAL subido como secret (cifrado).' : '   ⚠️  No hay token local; corre  sisal login  para subirlo.');
      console.log('   Ya puedes usar:  sisal programar --cuando "AAAA-MM-DD HH:mm" --esp <especialidad> …');
    } else if (sub === 'token') {
      console.log(subirToken() ? '✅ Token actualizado en la nube.' : 'No hay nube configurada o no hay token local.');
    } else {
      const repo = repoNube();
      console.log(repo ? `Nube: https://github.com/${repo}` : 'Nube no configurada. Corre:  sisal nube preparar');
    }
  },

  async programar(args) {
    if (!args.cuando || !(args.esp ?? args.especialidad)) {
      throw new Error('Uso: sisal programar --cuando "2026-11-27 08:59" --esp cardiologia [--medico <apellido>] [--paciente <nombre o código>]\n' +
        '       [--turno mañana|tarde] [--desde AAAA-MM-DD] [--hasta AAAA-MM-DD] [--hora-desde HH:mm] [--hora-hasta HH:mm] [--durante 60] [--si]');
    }
    log('Validando paciente, especialidad y médico con SISAL…');
    const r = await programar({
      cuando: args.cuando, especialidad: args.esp ?? args.especialidad, paciente: args.paciente ?? args.afiliado,
      medico: args.medico, turno: args.turno, desde: args.desde, hasta: args.hasta,
      horaDesde: args['hora-desde'], horaHasta: args['hora-hasta'], durante: args.durante, cada: args.cada, hospital: args.hospital,
      confirmar: async (s, avisos) => {
        console.log('\nSe programará esta reserva AUTOMÁTICA en la nube:');
        console.log(`  Paciente:      ${s.nombrePaciente} (${s.afiliado})`);
        console.log(`  Especialidad:  ${s.nombreEspecialidad}`);
        console.log(`  Médico:        ${s.nombreMedico ?? 'cualquiera'}`);
        console.log(`  Empieza:       ${s.cuandoLocal} (hora de Perú) y busca durante ${s.durante} min`);
        const f = [s.turno && `turno ${s.turno}`, s.desde && `desde ${s.desde}`, s.hasta && `hasta ${s.hasta}`, (s.horaDesde || s.horaHasta) && `horas ${s.horaDesde ?? '…'}–${s.horaHasta ?? '…'}`].filter(Boolean);
        if (f.length) console.log(`  Filtros:       ${f.join(', ')}`);
        console.log('  Reservará la PRIMERA hora libre que cumpla esto, sin volver a preguntarte.');
        avisos.forEach((a) => console.log(`  ⚠️  ${a}`));
        return args.si === true || (await confirmar('\n¿Programarla?'));
      },
    });
    if (!r) { console.log('No se programó nada.'); return; }
    console.log(`\n✅ Programada (id ${r.id}).`);
    console.log(`   La tarea arranca: ${r.arranque} y espera hasta la hora exacta.`);
    console.log(`   Seguimiento: ${r.url}`);
    console.log('   El resultado llegará como issue en ese repositorio (GitHub te avisa por correo).');
    console.log('\n   ⚠️  La sesión de SISAL vence tras 45–60 min sin uso. Ese día haz  sisal login  entre');
    console.log('      15 y 45 min antes de la hora programada (eso actualiza el token en la nube). Si venció,');
    console.log('      la tarea te avisa por correo 20 min antes y espera tu login hasta 10 min antes.');
    console.log(`   Cancelar:  sisal cancelar-programada --id ${r.id}`);
  },

  async programadas() {
    const { repo, programadas } = listarProgramadas();
    console.log(`Repositorio: https://github.com/${repo}\n`);
    tabla(programadas.map((p) => ({
      id: p.id, cuando: p.cuandoLocal, estado: p.estado, paciente: p.nombrePaciente,
      especialidad: p.nombreEspecialidad, medico: p.nombreMedico ?? '(cualquiera)',
      resultado: p.resultado ? (p.resultado.ok ? `✅ ${p.resultado.fecha} ${p.resultado.hora}` : `❌ ${p.resultado.motivo.slice(0, 40)}`) : '',
    })), ['id', 'cuando', 'estado', 'paciente', 'especialidad', 'medico', 'resultado']);
  },

  async 'cancelar-programada'(args) {
    if (!args.id) throw new Error('Uso: sisal cancelar-programada --id <id>   (míralos con: sisal programadas)');
    const r = cancelarProgramada(String(args.id));
    console.log(`✅ Cancelada: ${r.spec.resumen}${r.tareasCanceladas ? ` (detuve ${r.tareasCanceladas} tarea en curso)` : ''}`);
  },

  async marcador(args) {
    const ruta = crearPaginaMarcador();
    console.log('Abrí una página con el marcador «Copiar token SISAL».');
    console.log('Arrástralo a la barra de favoritos (Ctrl+Shift+B la muestra).');
    console.log(`\nSi no se abrió, ábrela tú:  ${ruta}`);
    if (args?.codigo === true) console.log(`\nO crea un favorito a mano y pega esto como URL:\n${MARCADOR}`);
    else console.log('Para ver el código del marcador:  sisal marcador --codigo');
    if (args?.['no-abrir'] !== true) abrirArchivo(ruta);
  },

  async afiliados() {
    const afs = await ep.afiliados();
    tabla(afs.map((a) => ({ afiliado: a.cod_afiliado, nombre: a.nombres, parentesco: a.cod_paren })), ['afiliado', 'nombre', 'parentesco']);
    console.log('\nFija el paciente por defecto con:  sisal usar --afiliado <código>');
  },

  async usar(args) {
    const cfg = loadCfg();
    if (args.afiliado) cfg.afiliado = args.afiliado;
    if (args.hospital ?? args.unidad) cfg.unidad = args.hospital ?? args.unidad;
    if (args['act-med']) cfg.act_med = args['act-med'];
    saveCfg(cfg);
    console.log('Configuración guardada:', cfg);
  },

  async hospitales(args) {
    const c = contexto(args);
    tabla((await ep.hospitales(c.act_med)).map((h) => ({ hospital: h.ipress, nombre: h.nombre_ipress })), ['hospital', 'nombre']);
  },

  async especialidades(args) {
    const c = contexto(args); requiereAfiliado(c);
    tabla((await ep.especialidades(c)).map((e) => ({ esp: e.codigo, nombre: e.consultorio })), ['esp', 'nombre']);
  },

  async medicos(args) {
    const c = contexto(args); requiereAfiliado(c);
    if (!args.esp) throw new Error('Falta --esp <código>');
    tabla((await ep.medicos(c, await resolverEspecialidad(c, args.esp))).map((m) => ({ medico: m.cod_psaco, nombre: m.medico })), ['medico', 'nombre']);
  },

  async cupos(args) {
    const c = contexto(args);
    log('Buscando cupos…');
    const { totalProgramaciones, cupos } = await buscarCupos(c, args);
    log(`${totalProgramaciones} programaciones revisadas, ${cupos.length} con horas libres.`);
    mostrarCupos(cupos);
    if (cupos.length) console.log(`\nReserva con:  sisal reservar --prog ${cupos[0].numprogramacion} --hora ${cupos[0].libres[0]}`);
  },

  async reservar(args) {
    const c = contexto(args);
    if (!args.prog || !args.hora) throw new Error('Uso: sisal reservar --prog <numprogramacion> --hora HH:mm [--si]');
    await hacerReserva(c, String(args.prog), String(args.hora), { sinPreguntar: args.si === true });
  },

  async citas() {
    const cs = await misCitas();
    tabla(cs, ['cita', 'fecha', 'paciente', 'especialidad', 'medico', 'turno']);
    if (cs.length) console.log(`\nAnula con:  sisal anular --cita <código>      PDF:  sisal pdf --cita <código>`);
  },

  async historial(args) {
    const paginas = args.todas === true ? 20 : Number(args.paginas ?? 1);
    const hs = await historial({ especialidad: args.esp ?? '', paginas });
    tabla(hs, ['cita', 'fecha', 'situacion', 'paciente', 'especialidad', 'medico', 'pago']);
    if (args.todas !== true) console.log('\n(Mostrando la primera página; usa --todas para ver más.)');
  },

  async anular(args) {
    if (!args.cita) throw new Error('Uso: sisal anular --cita <código>   (mira los códigos con: sisal citas)');
    const cita = await buscarCitaAnulable(args.cita);
    if (!cita) throw new Error(`La cita ${args.cita} no aparece entre las que se pueden anular (sisal citas).`);
    console.log(`Cita ${cita.cita}: ${cita.fecha} · ${cita.especialidad} · ${cita.medico} · ${cita.paciente}`);
    if (args.si !== true && !(await confirmar('¿ANULAR esta cita? No se puede deshacer desde aquí; tendrías que volver a reservar'))) {
      console.log('Cancelado, la cita sigue reservada.');
      return;
    }
    await ep.anular(cita.cita, cita.afiliado);
    console.log(`✅ Cita ${cita.cita} anulada.`);
  },

  async pdf(args) {
    if (!args.cita) throw new Error('Uso: sisal pdf --cita <código>');
    const cita = await buscarCitaAnulable(args.cita);
    const c = { ...contexto(args), ...(cita ? { afiliado: cita.afiliado } : {}) };
    const ruta = await guardarPdfCita(c, String(args.cita), process.cwd());
    if (!ruta) throw new Error('No se pudo descargar el PDF de esa cita.');
    console.log(`PDF guardado: ${ruta}`);
  },

  async version() {
    console.log(`sisal-cita v${VERSION}  (npm: ${PAQUETE} · código: github.com/${REPO})`);
    const u = await ultimaVersion({ usarCache: false }).catch((e) => { console.log(`No pude comprobar si hay versión nueva: ${e.message}`); return null; });
    if (u) console.log(esMasNueva(u, VERSION) ? `Hay una versión nueva: ${u}. Corre:  sisal actualizar` : 'Estás en la última versión.');
  },

  async actualizar(args) {
    const u = await ultimaVersion({ usarCache: false });
    if (!esMasNueva(u, VERSION) && args.forzar !== true) {
      console.log(`Ya tienes la última versión (v${VERSION}).`);
      return;
    }
    console.log(`Actualizando v${VERSION} → ${u} desde ${fuenteUltimaVersion()} …`);
    instalarVersion(u);
    console.log(`✅ Listo. Si usas el MCP, abre una sesión nueva de Claude Code para que cargue ${u}.`);
  },

  async 'instalar-mcp'() {
    const r = registrarMcp();
    console.log(`✅ MCP "sisal-cita" registrado en ${r.archivo}\n   → node ${r.mcp}\n   (copia previa: ${r.archivo}.bak-sisal). Abre una sesión nueva de Claude Code.`);
  },

  async cazar(args) {
    const c = contexto(args);
    const cada = Math.max(30, Number(args.cada ?? 60));
    const auto = args.auto === true;
    const max = args.max ? Number(args.max) : Infinity;
    log(`Vigilando cupos cada ${cada}s${auto ? ' — reservará AUTOMÁTICAMENTE el primero que aparezca' : ''}. Ctrl+C para salir.`);
    for (let n = 1; n <= max; n++) {
      try {
        const { totalProgramaciones, cupos } = await buscarCupos(c, args);
        if (cupos.length) {
          log(`\x07¡Hay ${cupos.length} programación(es) con horas libres!`);
          mostrarCupos(cupos);
          // Se prueban las horas en orden: si otra persona gana una, se pasa a la siguiente al instante.
          const intentos = cupos.flatMap((p) => p.libres.map((h) => ({ p, h })));
          let preguntado = false;
          for (const { p, h } of intentos) {
            const detalle = `${p.fecha.slice(0, 10)} ${p.turno} con ${p.medico}`;
            try {
              const r = await hacerReserva(c, p.numprogramacion, h, { sinPreguntar: auto || preguntado, detalle });
              if (r === null) break; // el usuario dijo que no: seguir vigilando
              return;
            } catch (e) {
              if (e instanceof SesionExpirada) throw e;
              preguntado = true; // ya aceptó reservar; las siguientes horas no vuelven a preguntar
              log(`${detalle} ${h}: ${e.message}${e.negocio ? ' → pruebo la siguiente hora' : ''}`);
              if (!e.negocio) break;
            }
          }
        } else log(`Intento ${n}: ${totalProgramaciones} programaciones, ninguna hora libre.`);
      } catch (e) {
        if (e instanceof SesionExpirada) throw e;
        log(`Intento ${n} falló: ${e.message}`);
      }
      await sleep(cada * 1000);
    }
  },

  async menu() {
    const { menu } = await import('./sisal-menu.mjs');
    await menu({ ask, confirmar, confirmarSi, tabla, comandos, mostrarCupos, hacerReserva });
  },

  ayuda() {
    console.log(`sisal — citas SISAL FAP desde la terminal

  sisal                            Menú interactivo (te guía paso a paso)
  sisal ayuda                      Esta lista de comandos
  sisal login                      Abre el navegador, inicias sesión y guarda el token solo
  sisal marcador                   Instala el marcador «Copiar token SISAL» en tu navegador
  sisal token                    Guarda el token de tu sesión de la web (una vez por sesión)
  sisal afiliados                  Lista los pacientes de tu cuenta (titular y familiares)
  sisal usar --afiliado <cod> [--hospital 721]   Fija paciente/hospital por defecto
  sisal hospitales                 Lista hospitales (721 = Hospital Central FAP)
  sisal especialidades             Lista especialidades y sus códigos
  sisal medicos --esp <cod>        Lista médicos de una especialidad
  sisal cupos --esp <cod> [filtros]          Muestra fechas y horas libres
  sisal reservar --prog <n> --hora HH:mm [--si]   Reserva una hora concreta
  sisal cazar --esp <cod> [filtros] [--cada 60] [--auto]
                                   Revisa cada N s y reserva el primer cupo libre
                                   (pide confirmación salvo que pases --auto)
  sisal citas                      Tus próximas citas reservadas (todos los pacientes)
  sisal historial [--esp <cod>] [--todas]   Historial de citas (atendidas, anuladas…)
  sisal anular --cita <código> [--si]       Anula una cita (pide confirmación)
  sisal pdf --cita <código>        Descarga el comprobante PDF de una cita

  Reservas programadas en la nube (funcionan con la PC apagada; requieren git y gh):
  sisal nube preparar              Crea tu repositorio PRIVADO de programaciones y sube el token
  sisal programar --cuando "AAAA-MM-DD HH:mm" --esp <nombre> [--medico …] [--paciente …]
                  [--turno …] [--desde …] [--hasta …] [--hora-desde HH:mm] [--hora-hasta HH:mm] [--durante 60]
  sisal programadas                Lista las programaciones y su resultado
  sisal cancelar-programada --id <id>

  sisal version                    Versión instalada y si hay una nueva
  sisal actualizar                 Instala la última versión publicada (npm, o GitHub)
  sisal instalar-mcp               Registra el servidor MCP en Claude Code

Filtros: --medico <cod o parte del nombre>  --desde AAAA-MM-DD  --hasta AAAA-MM-DD  --turno mañana|tarde
Comunes: --afiliado <cod>  --hospital <cod>  --act-med 01

English aliases (both languages work):
  help · patients · use · hospitals · specialties · doctors · slots · book · watch
  appointments · history · cancel · schedule · scheduled · unschedule · cloud setup
  bookmark · update · install-mcp · login · token · pdf · version
  --specialty --doctor --shift morning|afternoon --from --to --time-from --time-to
  --when --duration --every --patient --affiliate --appointment --time --yes --all
  Ej.: sisal slots --specialty cardiologia --shift morning
       sisal schedule --when "2026-11-27 08:59" --specialty cardiologia --doctor perez --patient garcia`);
  },
};

// ---------- alias en inglés (los comandos en español siguen funcionando) ----------
const ALIAS_COMANDOS = {
  help: 'ayuda', patients: 'afiliados', use: 'usar', hospitals: 'hospitales', specialties: 'especialidades',
  doctors: 'medicos', slots: 'cupos', book: 'reservar', watch: 'cazar', appointments: 'citas', history: 'historial',
  cancel: 'anular', schedule: 'programar', scheduled: 'programadas', unschedule: 'cancelar-programada',
  cloud: 'nube', bookmark: 'marcador', update: 'actualizar', 'install-mcp': 'instalar-mcp',
};
const ALIAS_SUBCOMANDOS = { nube: { setup: 'preparar', status: 'estado' } };
const ALIAS_OPCIONES = {
  specialty: 'esp', doctor: 'medico', shift: 'turno', from: 'desde', to: 'hasta', 'time-from': 'hora-desde', 'time-to': 'hora-hasta',
  when: 'cuando', duration: 'durante', every: 'cada', patient: 'paciente', affiliate: 'afiliado', appointment: 'cita',
  time: 'hora', yes: 'si', all: 'todas', pages: 'paginas', minutes: 'minutos', code: 'codigo', 'no-open': 'no-abrir', force: 'forzar',
};
const ALIAS_TURNOS = { morning: 'mañana', afternoon: 'tarde' };

function traducirArgs(a) {
  const out = { _: [...a._] };
  for (const [k, v] of Object.entries(a)) if (k !== '_') out[ALIAS_OPCIONES[k] ?? k] = v;
  if (out._[0]) out._[0] = ALIAS_COMANDOS[out._[0]] ?? out._[0];
  const subs = ALIAS_SUBCOMANDOS[out._[0]];
  if (subs && out._[1]) out._[1] = subs[out._[1]] ?? out._[1];
  if (typeof out.turno === 'string') out.turno = ALIAS_TURNOS[norm(out.turno)] ?? out.turno;
  return out;
}

const args = traducirArgs(parseArgs(process.argv.slice(2)));
const cmd = args._[0] ?? 'menu';
const fn = comandos[cmd] ?? comandos.ayuda;
try {
  // En el menú el aviso de versión va al principio; en los comandos, al final.
  if (cmd === 'menu') {
    const aviso = await avisoActualizacion();
    if (aviso) console.log(`ℹ️  ${aviso}\n`);
  }
  await fn(args);
  if (!['version', 'actualizar', 'cazar', 'menu'].includes(cmd)) {
    const aviso = await avisoActualizacion();
    if (aviso) console.error(`\nℹ️  ${aviso}`);
  }
} catch (e) {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = e instanceof SesionExpirada ? 2 : 1;
} finally {
  cerrarTeclado();
}
