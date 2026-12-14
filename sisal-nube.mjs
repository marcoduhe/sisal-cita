// Programar reservas que corren en la nube (GitHub Actions de un repositorio PRIVADO tuyo),
// para que funcionen con la PC apagada. Requiere `git` y `gh` (GitHub CLI) con sesión iniciada.
//
// Estructura del repositorio de programaciones:
//   sisal-core.mjs, certs/, nube/ejecutar.mjs   ← copia del código necesario
//   programadas/<id>.json                        ← filtros de cada programación
//   programadas/<id>.resultado.json              ← lo que pasó (lo escribe la nube)
//   .github/workflows/prog-<id>.yml              ← tarea que se despierta a la hora indicada
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DIR, ep, loadCfg, loadCfgGeneral, saveCfgGeneral, norm, contexto,
  CUENTA_PRINCIPAL, cuentaActual, archivoToken, secretCuenta, listarCuentas, comandoLogin, parsearRango,
} from './sisal-core.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const CLON = join(DIR, 'nube');
const ARCHIVOS_NUBE = ['sisal-core.mjs', 'certs/sectigo-ov-r36.pem', 'nube/ejecutar.mjs'];
const ZONA = '-05:00'; // Perú no usa horario de verano
const shell = process.platform === 'win32';

function ejecutar(cmd, args, { cwd, input, permitirFallo = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf8', windowsHide: true });
  if (r.error) throw new Error(`No encontré \`${cmd}\`. ${cmd === 'gh' ? 'Instala GitHub CLI (https://cli.github.com) y corre  gh auth login' : 'Instala Git (https://git-scm.com)'}`);
  if (r.status !== 0 && !permitirFallo) throw new Error(`${cmd} ${args[0]} falló: ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}`);
  return r.status === 0 ? r.stdout.trim() : null;
}
const gh = (args, op) => ejecutar('gh', args, op);
const git = (args, op = {}) => ejecutar('git', args, { cwd: CLON, ...op });

export function repoNube() { return loadCfgGeneral().nube?.repo ?? null; }

// ---------- preparar ----------
/** Crea (si hace falta) el repo privado, lo clona, copia el código y sube el token. */
export async function prepararNube({ repo } = {}) {
  if (gh(['auth', 'status'], { permitirFallo: true }) === null) throw new Error('GitHub CLI no tiene sesión. Corre:  gh auth login');
  const usuario = gh(['api', 'user', '-q', '.login']);
  repo ??= repoNube() ?? `${usuario}/sisal-programadas`;
  let creado = false;
  const vis = gh(['repo', 'view', repo, '--json', 'visibility', '-q', '.visibility'], { permitirFallo: true });
  if (vis === null) {
    gh(['repo', 'create', repo, '--private', '--description', 'Reservas programadas de SISAL FAP (privado: contiene datos de citas)']);
    creado = true;
  } else if (vis !== 'PRIVATE') {
    throw new Error(`El repositorio ${repo} es ${vis}. Debe ser PRIVADO: guarda datos de tus citas y usa tu token.`);
  }
  if (!existsSync(join(CLON, '.git'))) {
    rmSync(CLON, { recursive: true, force: true });
    gh(['repo', 'clone', repo, CLON]);
  }
  saveCfgGeneral({ ...loadCfgGeneral(), nube: { repo } });
  sincronizarCodigo('Actualizar código de sisal-cita');
  const cuentas = listarCuentas().filter((c) => c.tieneToken && subirToken(c.nombre)).map((c) => c.nombre);
  return { repo, creado, token: cuentas.length > 0, cuentas };
}

function asegurarClon() {
  const repo = repoNube();
  if (!repo) throw new Error('Todavía no configuraste la nube. Corre:  sisal nube preparar');
  if (!existsSync(join(CLON, '.git'))) gh(['repo', 'clone', repo, CLON]);
  git(['pull', '--rebase', '-q'], { permitirFallo: true });
  return repo;
}

function commitYPush(mensaje) {
  git(['add', '-A']);
  if (git(['status', '--porcelain']) === '') return false;
  git(['commit', '-q', '-m', mensaje]);
  // En un repo recién creado no hay rama remota todavía.
  if (git(['push', '-q'], { permitirFallo: true }) === null) git(['push', '-q', '-u', 'origin', 'HEAD:main']);
  return true;
}

function sincronizarCodigo(mensaje) {
  for (const f of ARCHIVOS_NUBE) {
    mkdirSync(dirname(join(CLON, f)), { recursive: true });
    copyFileSync(join(AQUI, f), join(CLON, f));
  }
  writeFileSync(join(CLON, 'package.json'), JSON.stringify({ name: 'sisal-programadas', private: true, type: 'module' }, null, 2) + '\n');
  writeFileSync(join(CLON, '.gitattributes'), '* text=auto eol=lf\n');
  writeFileSync(join(CLON, 'README.md'), [
    '# sisal-programadas (privado)', '',
    'Reservas de citas SISAL FAP programadas con [sisal-cita](https://github.com/marcoduhe/sisal-cita).',
    'Lo gestiona el comando `sisal`: `sisal programar`, `sisal programadas`, `sisal cancelar-programada`.', '',
    '- `programadas/<id>.json`: filtros de cada programación', '- `programadas/<id>.resultado.json`: resultado',
    '- `.github/workflows/prog-<id>.yml`: tarea que se despierta a la hora indicada', '',
    '**Mantén este repositorio privado**: tiene datos de tus citas y los secrets `SISAL_TOKEN` (cuenta principal)',
    'y `SISAL_TOKEN_<CUENTA>` (uno por cada cuenta adicional de SISAL).', '',
  ].join('\n'));
  mkdirSync(join(CLON, 'programadas'), { recursive: true });
  if (!existsSync(join(CLON, 'programadas', '.gitkeep'))) writeFileSync(join(CLON, 'programadas', '.gitkeep'), '');
  return commitYPush(mensaje);
}

/**
 * Sube el token local de la cuenta como secret (SISAL_TOKEN o SISAL_TOKEN_<CUENTA>), sin mostrarlo.
 * Devuelve false si no hay nube o la cuenta no tiene token.
 */
export function subirToken(cuenta = cuentaActual()) {
  const repo = repoNube();
  const f = archivoToken(cuenta);
  if (!repo || !existsSync(f)) return false;
  gh(['secret', 'set', secretCuenta(cuenta), '-R', repo], { input: readFileSync(f, 'utf8').trim() });
  return true;
}

/** Quita de la nube el secret de una cuenta borrada. */
export function borrarTokenNube(cuenta) {
  const repo = repoNube();
  if (!repo || cuenta === CUENTA_PRINCIPAL) return false;
  return gh(['secret', 'delete', secretCuenta(cuenta), '-R', repo], { permitirFallo: true }) !== null;
}

// ---------- resolver nombres → códigos ----------
function elegirUno(lista, texto, etiqueta, que) {
  if (!texto) return null;
  const f = norm(texto);
  const exactos = lista.filter((x) => norm(etiqueta(x)) === f);
  if (exactos.length === 1) return exactos[0];
  const palabras = f.split(/\s+/).filter(Boolean);
  const parciales = lista.filter((x) => palabras.every((p) => norm(etiqueta(x)).includes(p)));
  if (parciales.length === 1) return parciales[0];
  if (parciales.length > 1) throw new Error(`"${texto}" coincide con varios ${que}: ${parciales.map(etiqueta).join(' / ')}. Sé más específico.`);
  return undefined;
}

/**
 * Convierte lo que dice el usuario ("cardiología", "Dr. Pedro…", "García López") en códigos,
 * validando contra SISAL. Si el médico aún no aparece (los horarios nuevos no salieron),
 * se guarda su nombre como filtro y se busca a la hora de reservar.
 */
export async function resolverProgramacion(e) {
  const avisos = [];
  const afs = await ep.afiliados();
  const pac = e.paciente
    ? (afs.find((a) => a.cod_afiliado === String(e.paciente)) ?? elegirUno(afs, e.paciente, (a) => a.nombres, 'pacientes'))
    : afs.find((a) => a.cod_afiliado === loadCfg().afiliado);
  if (!pac) throw new Error(`No encontré al paciente "${e.paciente ?? '(por defecto)'}". Pacientes: ${afs.map((a) => a.nombres).join(' / ')}`);

  const c = { ...contexto({ hospital: e.hospital }), afiliado: pac.cod_afiliado };
  const textos = listaEspecialidades(e.especialidad);
  if (!textos.length) throw new Error('Falta la especialidad.');
  if (e.medico && textos.length > 1) throw new Error('--medico solo sirve con una especialidad. Para varias especialidades a la misma hora, programa sin médico (o una programación por médico).');
  const esps = await ep.especialidades(c);
  const elegidas = [];
  for (const t of textos) {
    const esp = esps.find((x) => x.codigo === t) ?? elegirUno(esps, t, (x) => x.consultorio, 'especialidades');
    if (!esp) throw new Error(`No encontré la especialidad "${t}". Opciones: ${esps.map((x) => x.consultorio).join(', ')}`);
    if (!elegidas.includes(esp)) elegidas.push(esp);
  }

  let medico = null, nombreMedico = null;
  if (e.medico) {
    const esp = elegidas[0];
    const meds = await ep.medicos(c, esp.codigo);
    const quitarTitulo = (s) => String(s).replace(/^(dr|dra)\.?\s+/i, '');
    const m = meds.find((x) => x.cod_psaco === String(e.medico)) ?? elegirUno(meds, quitarTitulo(e.medico), (x) => quitarTitulo(x.medico), 'médicos');
    if (m) { medico = m.cod_psaco; nombreMedico = m.medico; }
    else {
      medico = quitarTitulo(e.medico); nombreMedico = e.medico;
      avisos.push(`El médico "${e.medico}" no aparece hoy en ${esp.consultorio} (puede que sus horarios aún no salgan). Se buscará por nombre a la hora programada.`);
    }
  }
  return { pac, esps: elegidas, c, medico, nombreMedico, avisos };
}

/** "cardiología, otorrino" o ['cardiología','otorrino'] → ['cardiología','otorrino'] */
export function listaEspecialidades(v) {
  const l = (Array.isArray(v) ? v : String(v ?? '').split(/[,;]/)).map((s) => String(s).trim()).filter(Boolean);
  return [...new Set(l)];
}

// ---------- programar ----------
export function parsearCuando(s) {
  const t = String(s).trim().replace(' ', 'T');
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.length === 16 ? `${t}:00` : t}${ZONA}`);
  if (Number.isNaN(ms)) throw new Error(`Fecha y hora no válidas: "${s}". Usa AAAA-MM-DD HH:mm (hora de Perú), por ejemplo 2026-11-27 08:59`);
  return ms;
}
const local = (ms) => new Date(ms).toLocaleString('es-PE', { timeZone: 'America/Lima', hour12: false, dateStyle: 'full', timeStyle: 'short' });
/** Minutos antes de la hora programada en que arranca la tarea en la nube, y su respaldo. */
export const ANTICIPO_MIN = 8;
export const RESPALDO_MIN = 4;
const cronUTC = (ms) => { const d = new Date(ms); return `${d.getUTCMinutes()} ${d.getUTCHours()} ${d.getUTCDate()} ${d.getUTCMonth() + 1} *`; };

function workflow(id, crons, timeoutMin, secret) {
  return `# Generado por sisal-cita. Para cancelar:  sisal cancelar-programada --id ${id}
name: "reserva ${id}"
on:
  schedule:
${crons.map((c) => `    - cron: "${c}"`).join('\n')}
  workflow_dispatch:
concurrency:
  group: prog-${id}
  cancel-in-progress: false
permissions:
  contents: write
  issues: write
jobs:
  reservar:
    runs-on: ubuntu-latest
    timeout-minutes: ${timeoutMin}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - name: Reservar
        env:
          SISAL_TOKEN: \${{ secrets.${secret} }}
          GH_TOKEN: \${{ github.token }}
        run: node nube/ejecutar.mjs ${id}
`;
}

/**
 * Programa una reserva en la nube. `especialidad` puede ser una lista ("cardiología, otorrino"):
 * se crea una programación por especialidad (misma hora, mismos filtros, mismo `grupo`), cada una
 * con su propia tarea, así buscan y reservan en paralelo y una no retrasa a la otra.
 * `confirmar(specs, avisos)` recibe la lista de programaciones que se crearían.
 * @param {{cuando:string, especialidad:string|string[], paciente?:string, medico?:string, turno?:string,
 *          desde?:string, hasta?:string, horaDesde?:string, horaHasta?:string, durante?:number, cada?:number, hospital?:string,
 *          rangos?:string[], esperar?:number}} e
 * `rangos`: filtros en orden de preferencia (ver parsearRango). Con `esperar` (min, por defecto 5)
 * el 2.º rango recién se acepta tras `esperar` min desde la hora de inicio, el 3.º tras el doble, etc.
 */
export async function programar(e) {
  const repo = asegurarClon();
  const inicio = parsearCuando(e.cuando);
  const ahora = Date.now();
  if (inicio < ahora - 60_000) throw new Error(`Esa hora ya pasó (${local(inicio)}).`);
  const durante = Math.min(300, Math.max(5, Number(e.durante ?? 60)));
  const cada = Math.max(30, Number(e.cada ?? 30));
  const cuenta = cuentaActual();
  // Rangos en orden de preferencia: el 1.º se acepta desde el inicio, el 2.º tras `esperar` min, etc.
  const rangos = (Array.isArray(e.rangos) ? e.rangos : e.rangos ? [e.rangos] : []).filter((x) => String(x).trim()).map(parsearRango);
  const esperar = rangos.length > 1 ? Math.max(0, Number(e.esperar ?? 5)) : 0;
  const r = await resolverProgramacion(e);
  if (rangos.length > 1 && (rangos.length - 1) * esperar >= durante) {
    r.avisos.push(`El último rango recién se aceptaría a los ${(rangos.length - 1) * esperar} min, pero la búsqueda dura ${durante} min. Sube --durante o baja --esperar.`);
  }

  const fecha = new Date(inicio).toLocaleString('sv-SE', { timeZone: 'America/Lima' }).replace(/[-: ]/g, '').slice(0, 12);
  const sufijo = Math.random().toString(36).slice(2, 6);
  const grupo = r.esps.length > 1 ? `${fecha}-${sufijo}` : null;
  const specs = r.esps.map((esp) => {
    const id = `${fecha}-${esp.codigo}-${sufijo}`;
    return {
      id, estado: 'pendiente', creada: new Date(ahora).toISOString(), cuenta, grupo,
      cuando: new Date(inicio).toISOString(), cuandoLocal: local(inicio), durante, cada,
      afiliado: r.pac.cod_afiliado, nombrePaciente: r.pac.nombres, unidad: r.c.unidad, act_med: r.c.act_med,
      esp: esp.codigo, nombreEspecialidad: esp.consultorio, medico: r.medico, nombreMedico: r.nombreMedico,
      turno: e.turno ?? null, desde: e.desde ?? null, hasta: e.hasta ?? null, horaDesde: e.horaDesde ?? null, horaHasta: e.horaHasta ?? null,
      rangos, esperar,
      resumen: `${esp.consultorio}${r.nombreMedico ? ` con ${r.nombreMedico}` : ''} para ${r.pac.nombres} — ${local(inicio)}`,
    };
  });

  if (e.confirmar && !(await e.confirmar(specs, r.avisos))) return null;

  // GitHub puede atrasar las tareas programadas: se arranca ANTICIPO_MIN y RESPALDO_MIN antes y se
  // espera hasta la hora exacta dentro de la tarea. Si falta poco, se lanza ya mismo.
  const faltaMin = (inicio - ahora) / 60_000;
  const conCron = faltaMin > ANTICIPO_MIN + 5;
  const crons = conCron ? [cronUTC(inicio - ANTICIPO_MIN * 60_000), cronUTC(inicio - RESPALDO_MIN * 60_000)] : [cronUTC(inicio + 365 * 24 * 3600_000)];
  // 25 min de espera como máximo: `sisal login` puede relanzar la tarea hasta 25 min antes.
  const timeoutMin = Math.ceil(Math.min(faltaMin, 25)) + durante + 10;

  sincronizarCodigo('Actualizar código de sisal-cita');
  mkdirSync(join(CLON, '.github', 'workflows'), { recursive: true });
  for (const s of specs) {
    writeFileSync(join(CLON, 'programadas', `${s.id}.json`), JSON.stringify(s, null, 2));
    writeFileSync(join(CLON, '.github', 'workflows', `prog-${s.id}.yml`), workflow(s.id, crons, timeoutMin, secretCuenta(cuenta)));
  }
  const ids = specs.map((s) => s.id);
  const resumen = specs.length === 1 ? specs[0].resumen
    : `${specs.map((s) => s.nombreEspecialidad).join(', ')} para ${r.pac.nombres} — ${local(inicio)}`;
  commitYPush(`Programar ${ids.join(', ')}: ${resumen}`);
  if (!subirToken(cuenta)) r.avisos.push(`La cuenta "${cuenta}" no tiene token guardado: corre  ${comandoLogin(cuenta)}  antes de la hora.`);

  let lanzadaYa = false;
  if (!conCron) {
    const faltan = new Set(ids);
    for (let i = 0; i < 8 && faltan.size; i++) {
      await new Promise((ok) => setTimeout(ok, 5000));
      for (const id of [...faltan]) if (gh(['workflow', 'run', `prog-${id}.yml`, '-R', repo], { permitirFallo: true }) !== null) faltan.delete(id);
    }
    lanzadaYa = faltan.size === 0;
    if (!lanzadaYa) r.avisos.push(`No pude lanzar de inmediato ${[...faltan].join(', ')}; lánzalas desde la pestaña Actions del repositorio.`);
  }
  return {
    id: ids[0], ids, grupo, repo, resumen, spec: specs[0], specs, cuenta, avisos: r.avisos, lanzadaYa,
    arranque: conCron ? `${local(inicio - ANTICIPO_MIN * 60_000)} (y de respaldo ${local(inicio - RESPALDO_MIN * 60_000)})` : 'ahora mismo',
    url: `https://github.com/${repo}/actions`,
  };
}

/**
 * Tras renovar el token de una cuenta: relanza sus programaciones pendientes que empiezan pronto
 * (o cuya ventana sigue abierta) y no tienen una tarea corriendo o en cola. Devuelve los ids relanzados.
 */
export function relanzarPendientesProximas(cuenta = cuentaActual()) {
  const repo = repoNube();
  if (!repo) return [];
  const { programadas } = listarProgramadas();
  const ahora = Date.now();
  const relanzadas = [];
  for (const p of programadas) {
    if (p.estado !== 'pendiente' || p.resultado || p.cuenta !== cuenta) continue;
    const ini = Date.parse(p.cuando), fin = ini + p.durante * 60_000;
    if (ini - ahora > 25 * 60_000 || ahora > fin) continue;
    const activas = ['in_progress', 'queued'].some((st) =>
      (gh(['run', 'list', '-R', repo, '-w', `prog-${p.id}.yml`, '--status', st, '--json', 'databaseId', '-q', '.[].databaseId'], { permitirFallo: true }) ?? '').trim());
    if (activas) continue;
    if (gh(['workflow', 'run', `prog-${p.id}.yml`, '-R', repo], { permitirFallo: true }) !== null) relanzadas.push(p.id);
  }
  return relanzadas;
}

// ---------- listar y cancelar ----------
export function listarProgramadas() {
  const repo = asegurarClon();
  const dir = join(CLON, 'programadas');
  if (!existsSync(dir)) return { repo, programadas: [] };
  const programadas = readdirSync(dir).filter((f) => /^[\w-]+\.json$/.test(f) && !f.endsWith('.resultado.json')).map((f) => {
    const s = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const rf = join(dir, `${s.id}.resultado.json`);
    return { ...s, cuenta: s.cuenta ?? CUENTA_PRINCIPAL, resultado: existsSync(rf) ? JSON.parse(readFileSync(rf, 'utf8')) : null };
  }).sort((a, b) => a.cuando.localeCompare(b.cuando));
  return { repo, programadas };
}

/** Cancela una programación por su id, o todas las de un grupo (varias especialidades a la misma hora). */
export function cancelarProgramada(idOGrupo) {
  const repo = asegurarClon();
  const { programadas } = listarProgramadas();
  const specs = programadas.filter((p) => p.id === idOGrupo || (p.grupo && p.grupo === idOGrupo));
  if (!specs.length) throw new Error(`No existe la programación ${idOGrupo}. Míralas con:  sisal programadas`);
  let tareasCanceladas = 0;
  for (const { id } of specs) {
    // Si la tarea ya está corriendo (esperando la hora) o en cola, se cancela también.
    const activas = ['in_progress', 'queued'].flatMap((st) => (gh(['run', 'list', '-R', repo, '-w', `prog-${id}.yml`, '--status', st, '--json', 'databaseId', '-q', '.[].databaseId'], { permitirFallo: true }) ?? '').split('\n').filter(Boolean));
    for (const runId of activas) gh(['run', 'cancel', runId, '-R', repo], { permitirFallo: true });
    tareasCanceladas += activas.length;
    for (const f of [join(CLON, 'programadas', `${id}.json`), join(CLON, 'programadas', `${id}.resultado.json`), join(CLON, '.github', 'workflows', `prog-${id}.yml`)]) rmSync(f, { force: true });
  }
  commitYPush(`Cancelar ${specs.map((s) => s.id).join(', ')}`);
  return { repo, spec: specs[0], specs, tareasCanceladas };
}
