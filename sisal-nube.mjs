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
  CUENTA_PRINCIPAL, cuentaActual, archivoToken, secretCuenta, listarCuentas, comandoLogin,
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
  const esps = await ep.especialidades(c);
  const esp = esps.find((x) => x.codigo === String(e.especialidad)) ?? elegirUno(esps, e.especialidad, (x) => x.consultorio, 'especialidades');
  if (!esp) throw new Error(`No encontré la especialidad "${e.especialidad}". Opciones: ${esps.map((x) => x.consultorio).join(', ')}`);

  let medico = null, nombreMedico = null;
  if (e.medico) {
    const meds = await ep.medicos(c, esp.codigo);
    const quitarTitulo = (s) => String(s).replace(/^(dr|dra)\.?\s+/i, '');
    const m = meds.find((x) => x.cod_psaco === String(e.medico)) ?? elegirUno(meds, quitarTitulo(e.medico), (x) => quitarTitulo(x.medico), 'médicos');
    if (m) { medico = m.cod_psaco; nombreMedico = m.medico; }
    else {
      medico = quitarTitulo(e.medico); nombreMedico = e.medico;
      avisos.push(`El médico "${e.medico}" no aparece hoy en ${esp.consultorio} (puede que sus horarios aún no salgan). Se buscará por nombre a la hora programada.`);
    }
  }
  return { pac, esp, c, medico, nombreMedico, avisos };
}

// ---------- programar ----------
export function parsearCuando(s) {
  const t = String(s).trim().replace(' ', 'T');
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(t) ? t : `${t.length === 16 ? `${t}:00` : t}${ZONA}`);
  if (Number.isNaN(ms)) throw new Error(`Fecha y hora no válidas: "${s}". Usa AAAA-MM-DD HH:mm (hora de Perú), por ejemplo 2026-11-27 08:59`);
  return ms;
}
const local = (ms) => new Date(ms).toLocaleString('es-PE', { timeZone: 'America/Lima', hour12: false, dateStyle: 'full', timeStyle: 'short' });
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
 * Programa una reserva en la nube.
 * @param {{cuando:string, especialidad:string, paciente?:string, medico?:string, turno?:string,
 *          desde?:string, hasta?:string, horaDesde?:string, horaHasta?:string, durante?:number, cada?:number, hospital?:string}} e
 */
export async function programar(e) {
  const repo = asegurarClon();
  const inicio = parsearCuando(e.cuando);
  const ahora = Date.now();
  if (inicio < ahora - 60_000) throw new Error(`Esa hora ya pasó (${local(inicio)}).`);
  const durante = Math.min(300, Math.max(5, Number(e.durante ?? 60)));
  const cada = Math.max(30, Number(e.cada ?? 30));
  const cuenta = cuentaActual();
  const r = await resolverProgramacion(e);

  const fecha = new Date(inicio).toLocaleString('sv-SE', { timeZone: 'America/Lima' }).replace(/[-: ]/g, '').slice(0, 12);
  const id = `${fecha}-${r.esp.codigo}-${Math.random().toString(36).slice(2, 6)}`;
  const resumen = `${r.esp.consultorio}${r.nombreMedico ? ` con ${r.nombreMedico}` : ''} para ${r.pac.nombres} — ${local(inicio)}`;
  const spec = {
    id, estado: 'pendiente', creada: new Date(ahora).toISOString(), cuenta,
    cuando: new Date(inicio).toISOString(), cuandoLocal: local(inicio), durante, cada,
    afiliado: r.pac.cod_afiliado, nombrePaciente: r.pac.nombres, unidad: r.c.unidad, act_med: r.c.act_med,
    esp: r.esp.codigo, nombreEspecialidad: r.esp.consultorio, medico: r.medico, nombreMedico: r.nombreMedico,
    turno: e.turno ?? null, desde: e.desde ?? null, hasta: e.hasta ?? null, horaDesde: e.horaDesde ?? null, horaHasta: e.horaHasta ?? null,
    resumen,
  };

  if (e.confirmar && !(await e.confirmar(spec, r.avisos))) return null;

  // GitHub puede atrasar las tareas programadas: se arranca 20 y 10 min antes y se espera
  // hasta la hora exacta dentro de la tarea. Si falta poco, se lanza ya mismo.
  const faltaMin = (inicio - ahora) / 60_000;
  const crons = faltaMin > 25 ? [cronUTC(inicio - 20 * 60_000), cronUTC(inicio - 10 * 60_000)] : [cronUTC(inicio + 365 * 24 * 3600_000)];
  const timeoutMin = Math.ceil(Math.min(faltaMin, 20)) + durante + 10;

  sincronizarCodigo('Actualizar código de sisal-cita');
  writeFileSync(join(CLON, 'programadas', `${id}.json`), JSON.stringify(spec, null, 2));
  mkdirSync(join(CLON, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(CLON, '.github', 'workflows', `prog-${id}.yml`), workflow(id, crons, timeoutMin, secretCuenta(cuenta)));
  commitYPush(`Programar ${id}: ${resumen}`);
  if (!subirToken(cuenta)) r.avisos.push(`La cuenta "${cuenta}" no tiene token guardado: corre  ${comandoLogin(cuenta)}  antes de la hora.`);

  let lanzadaYa = false;
  if (faltaMin <= 25) {
    for (let i = 0; i < 8 && !lanzadaYa; i++) {
      await new Promise((ok) => setTimeout(ok, 5000));
      lanzadaYa = gh(['workflow', 'run', `prog-${id}.yml`, '-R', repo], { permitirFallo: true }) !== null;
    }
    if (!lanzadaYa) r.avisos.push('No pude lanzar la tarea de inmediato; lánzala desde la pestaña Actions del repositorio.');
  }
  return {
    id, repo, resumen, spec, cuenta, avisos: r.avisos, lanzadaYa,
    arranque: faltaMin > 25 ? `${local(inicio - 20 * 60_000)} (y de respaldo ${local(inicio - 10 * 60_000)})` : 'ahora mismo',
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

export function cancelarProgramada(id) {
  const repo = asegurarClon();
  const arch = join(CLON, 'programadas', `${id}.json`);
  if (!existsSync(arch)) throw new Error(`No existe la programación ${id}. Míralas con:  sisal programadas`);
  const spec = JSON.parse(readFileSync(arch, 'utf8'));
  // Si la tarea ya está corriendo (esperando la hora) o en cola, se cancela también.
  const activas = ['in_progress', 'queued'].flatMap((st) => (gh(['run', 'list', '-R', repo, '-w', `prog-${id}.yml`, '--status', st, '--json', 'databaseId', '-q', '.[].databaseId'], { permitirFallo: true }) ?? '').split('\n').filter(Boolean));
  for (const runId of activas) gh(['run', 'cancel', runId, '-R', repo], { permitirFallo: true });
  for (const f of [arch, join(CLON, 'programadas', `${id}.resultado.json`), join(CLON, '.github', 'workflows', `prog-${id}.yml`)]) rmSync(f, { force: true });
  commitYPush(`Cancelar ${id}`);
  return { repo, spec, tareasCanceladas: activas.length };
}
