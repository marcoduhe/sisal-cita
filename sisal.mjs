#!/usr/bin/env node
// sisal: CLI para buscar cupos y reservar citas en SISAL / SIGHO WEB FAP.
import readline from 'node:readline';
import {
  SesionExpirada, ep, contexto, requiereAfiliado, buscarCupos, reservar,
  loadCfg, saveCfg, saveToken, norm, log, sleep, guardarPdfCita,
  misCitas, historial, buscarCitaAnulable,
} from './sisal-core.mjs';
import { VERSION, REPO, ultimaVersion, esMasNueva, instalarVersion, registrarMcp, avisoActualizacion } from './sisal-update.mjs';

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

function ask(q, { hidden = false } = {}) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); };
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a.trim()); });
  });
}
async function confirmar(q) {
  const r = norm(await ask(`${q} [s/N]: `));
  return r === 's' || r === 'si';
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
    console.log('1) Inicia sesión en https://sisal.fap.mil.pe en tu navegador (resuelve el CAPTCHA).');
    console.log('2) Abre la consola (F12 → Console) y escribe:  copy(sessionStorage.getItem("token"))');
    console.log('3) Pega aquí el token (no se mostrará en pantalla).\n');
    for (;;) {
      // Tolera comillas, "Bearer " y el token pegado dos veces: se queda con la primera pieza válida.
      const crudo = (await ask('Token: ', { hidden: true })).replace(/Bearer\s+/gi, '');
      const t = crudo.split(/["'\s]+/).find((s) => /^\d+\|[A-Za-z0-9]{20,}$/.test(s)) ?? crudo.trim();
      if (!t) { console.log('No pegaste nada.'); if (await confirmar('¿Intentar de nuevo?')) continue; return; }
      // Los tokens de SISAL tienen la forma  <número>|<40+ caracteres>
      if (!/^\d+\|[A-Za-z0-9]{20,}$/.test(t)) {
        console.log(`Eso no parece un token de SISAL (se esperaba algo como 1234567|abc…, ${t.length} caracteres recibidos).`);
        if (await confirmar('¿Volver a pegarlo?')) continue;
        if (!(await confirmar('¿Guardarlo de todas formas?'))) return;
      }
      saveToken(t);
      log('Token guardado. Verificando (puede tardar si el servidor está lento)…');
      try {
        await comandos.afiliados();
        return;
      } catch (e) {
        if (e instanceof SesionExpirada) {
          console.log('❌ El servidor rechazó el token (inválido o vencido).');
          if (await confirmar('¿Pegar otro token?')) continue;
          throw e;
        }
        console.log(`⚠️  El token quedó guardado, pero no se pudo verificar: ${e.message}`);
        console.log('   Es un problema de conexión con el servidor, no del token. Prueba luego con:  sisal afiliados');
        return;
      }
    }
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
    tabla((await ep.medicos(c, args.esp)).map((m) => ({ medico: m.cod_psaco, nombre: m.medico })), ['medico', 'nombre']);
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
    console.log(`sisal-cita v${VERSION}  (github.com/${REPO})`);
    const u = await ultimaVersion({ usarCache: false }).catch((e) => { console.log(`No pude consultar GitHub: ${e.message}`); return null; });
    if (u) console.log(esMasNueva(u, VERSION) ? `Hay una versión nueva: ${u}. Corre:  sisal actualizar` : 'Estás en la última versión.');
  },

  async actualizar(args) {
    const u = await ultimaVersion({ usarCache: false });
    if (!esMasNueva(u, VERSION) && args.forzar !== true) {
      console.log(`Ya tienes la última versión (v${VERSION}).`);
      return;
    }
    console.log(`Actualizando v${VERSION} → ${u} desde github.com/${REPO} …`);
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

  ayuda() {
    console.log(`sisal — citas SISAL FAP desde la terminal

  sisal token                      Guarda el token de tu sesión de la web (una vez por sesión)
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

  sisal version                    Versión instalada y si hay una nueva en GitHub
  sisal actualizar                 Instala la última versión publicada en GitHub
  sisal instalar-mcp               Registra el servidor MCP en Claude Code

Filtros: --medico <cod o parte del nombre>  --desde AAAA-MM-DD  --hasta AAAA-MM-DD  --turno mañana|tarde
Comunes: --afiliado <cod>  --hospital <cod>  --act-med 01`);
  },
};

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0] ?? 'ayuda';
const fn = comandos[cmd] ?? comandos.ayuda;
try {
  await fn(args);
  // Aviso de versión nueva (consulta GitHub como mucho una vez al día).
  if (!['version', 'actualizar', 'cazar'].includes(cmd)) {
    const aviso = await avisoActualizacion();
    if (aviso) console.error(`\nℹ️  ${aviso}`);
  }
} catch (e) {
  console.error(`\n❌ ${e.message}`);
  process.exitCode = e instanceof SesionExpirada ? 2 : 1;
}
