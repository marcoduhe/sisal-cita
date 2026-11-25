// Lógica compartida por el CLI (sisal.mjs) y el servidor MCP (mcp.mjs).
// El login de la web tiene reCAPTCHA: aquí NO se inicia sesión, se reutiliza
// el token de una sesión abierta en el navegador (guardado con `sisal token`).

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import tls from 'node:tls';

// sisalback.fap.mil.pe no envía el certificado intermedio de Sectigo (OV R36).
// Los navegadores lo completan solos; Node no. Se suma el intermedio (ya verificado
// contra la raíz Sectigo R46) a las CA por defecto, sin desactivar la verificación TLS.
try {
  const pem = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'certs', 'sectigo-ov-r36.pem'), 'utf8');
  tls.setDefaultCACertificates([...tls.getCACertificates('default'), pem]);
} catch (e) {
  console.error('[sisal] No se pudo cargar certs/sectigo-ov-r36.pem:', e.message);
}

export const BASE = 'https://sisalback.fap.mil.pe/api/v1/';
export const DIR = join(homedir(), '.sisal-cita');
export const CFG_FILE = join(DIR, 'config.json'); // configuración general (nube) y de la cuenta principal
const TIMEOUT_MS = 180_000; // el servidor llega a tardar 80+ s en horas pico

export class SesionExpirada extends Error {}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const hora = () => new Date().toLocaleTimeString('es-PE', { hour12: false });
export const log = (...a) => console.error(`[${hora()}]`, ...a); // stderr: no ensucia stdout del MCP

// ---------- cuentas ----------
// Una CUENTA es un inicio de sesión en SISAL (un token). Dentro de cada cuenta están sus
// PACIENTES (afiliados: titular y familiares), que se eligen con `sisal usar --afiliado`.
// La cuenta «principal» usa ~/.sisal-cita/{token,config.json}; las demás, ~/.sisal-cita/cuentas/<nombre>/.
export const CUENTA_PRINCIPAL = 'principal';
const CUENTAS_DIR = join(DIR, 'cuentas');
const ACTIVA_FILE = join(DIR, 'cuenta-activa');
const alcance = new AsyncLocalStorage(); // cuenta de una operación concreta (MCP: parámetro `cuenta`)
let cuentaProceso = null;                // cuenta fijada para este proceso (CLI: --cuenta)

export function validarCuenta(nombre) {
  const n = norm(nombre).replace(/[\s_]+/g, '-');
  if (!/^[a-z0-9][a-z0-9-]{0,19}$/.test(n)) {
    throw new Error(`Nombre de cuenta no válido: "${nombre}". Usa letras, números y guiones (máx. 20), p. ej.  esposa  o  papa.`);
  }
  return n;
}
const dirCuenta = (c) => (c === CUENTA_PRINCIPAL ? DIR : join(CUENTAS_DIR, c));
export function cuentaGuardada() {
  try { return validarCuenta(readFileSync(ACTIVA_FILE, 'utf8').trim()); } catch { return CUENTA_PRINCIPAL; }
}
/** Cuenta con la que se trabaja ahora: la de la operación, la de --cuenta, SISAL_CUENTA o la activa guardada. */
export function cuentaActual() {
  return alcance.getStore() ?? cuentaProceso ?? (process.env.SISAL_CUENTA ? validarCuenta(process.env.SISAL_CUENTA) : null) ?? cuentaGuardada();
}
/** Usa esta cuenta solo en este proceso (no cambia la activa). */
export function usarCuenta(nombre) { cuentaProceso = validarCuenta(nombre); return cuentaProceso; }
/** Cambia la cuenta activa para los próximos comandos. */
export function fijarCuentaActiva(nombre) {
  const n = validarCuenta(nombre);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(ACTIVA_FILE, n);
  cuentaProceso = n;
  return n;
}
/** Ejecuta fn con otra cuenta sin afectar a las operaciones que corren en paralelo. */
export function conCuenta(nombre, fn) { return nombre ? alcance.run(validarCuenta(nombre), fn) : fn(); }
export const archivoToken = (c = cuentaActual()) => join(dirCuenta(c), 'token');
export const archivoCfg = (c = cuentaActual()) => join(dirCuenta(c), 'config.json');
export const perfilNavegador = (c = cuentaActual()) => join(dirCuenta(c), 'navegador');
export const existeCuenta = (c) => c === CUENTA_PRINCIPAL || existsSync(dirCuenta(c));
/** Nombre del secret de GitHub con el token de esa cuenta. */
export const secretCuenta = (c = cuentaActual()) => (c === CUENTA_PRINCIPAL ? 'SISAL_TOKEN' : `SISAL_TOKEN_${c.toUpperCase().replace(/-/g, '_')}`);
/** Comando para renovar la sesión de una cuenta, para los mensajes. */
export const comandoLogin = (c = cuentaActual()) => (c === CUENTA_PRINCIPAL ? 'sisal login' : `sisal login --cuenta ${c}`);

export function listarCuentas() {
  let otras = [];
  try { otras = readdirSync(CUENTAS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).filter((n) => { try { return validarCuenta(n) === n; } catch { return false; } }); } catch {}
  return [CUENTA_PRINCIPAL, ...otras.sort()].map((nombre) => {
    const cfg = loadCfg(nombre);
    return { nombre, tieneToken: existsSync(archivoToken(nombre)), titular: cfg.titular ?? null, afiliado: cfg.afiliado ?? null };
  });
}
export function borrarCuenta(nombre) {
  const n = validarCuenta(nombre);
  if (n === CUENTA_PRINCIPAL) throw new Error('La cuenta principal no se borra; renueva su sesión con  sisal login.');
  if (!existsSync(dirCuenta(n))) throw new Error(`No existe la cuenta "${n}". Míralas con:  sisal cuentas`);
  rmSync(dirCuenta(n), { recursive: true, force: true });
  if (cuentaGuardada() === n) fijarCuentaActiva(CUENTA_PRINCIPAL);
  return n;
}

/** Configuración de la cuenta (paciente, hospital…). La de la principal también guarda la nube. */
export function loadCfg(c = cuentaActual()) {
  try { return JSON.parse(readFileSync(archivoCfg(c), 'utf8')); } catch { return {}; }
}
export function saveCfg(cfg, c = cuentaActual()) {
  mkdirSync(dirCuenta(c), { recursive: true });
  writeFileSync(archivoCfg(c), JSON.stringify(cfg, null, 2));
}
/** Configuración general (no depende de la cuenta): repositorio de la nube. */
export const loadCfgGeneral = () => loadCfg(CUENTA_PRINCIPAL);
export const saveCfgGeneral = (cfg) => saveCfg(cfg, CUENTA_PRINCIPAL);
export function saveToken(t, c = cuentaActual()) {
  mkdirSync(dirCuenta(c), { recursive: true });
  writeFileSync(archivoToken(c), t, { mode: 0o600 });
}
const hayToken = () => !!process.env.SISAL_TOKEN || existsSync(archivoToken());
function getToken() {
  if (process.env.SISAL_TOKEN) return process.env.SISAL_TOKEN.trim();
  const f = archivoToken();
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  const c = cuentaActual();
  throw new Error(`No hay token guardado${c === CUENTA_PRINCIPAL ? '' : ` para la cuenta "${c}"`}. Corre en una terminal:  ${comandoLogin(c)}`);
}

// ---------- cliente HTTP ----------
async function api(path, { params, method = 'GET', body, reintentos = 3, binario = false, timeoutMs = TIMEOUT_MS } = {}) {
  const url = new URL(path, BASE);
  if (params) for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  const headers = { Accept: 'application/json', Authorization: `Bearer ${getToken()}` };
  if (body) headers['Content-Type'] = 'application/json';

  let ultimoError;
  for (let intento = 1; intento <= reintentos; intento++) {
    try {
      const r = await fetch(url, {
        method, headers, body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.status === 401) throw new SesionExpirada(`La sesión${cuentaActual() === CUENTA_PRINCIPAL ? '' : ` de la cuenta "${cuentaActual()}"`} expiró. Renuévala con:  ${comandoLogin()}`);
      if (binario && r.ok) return Buffer.from(await r.arrayBuffer());
      const txt = await r.text();
      let j; try { j = JSON.parse(txt); } catch { j = null; }
      if (r.ok && j && j.status !== false) return j.data;
      const errs = j?.errors && (Array.isArray(j.errors) ? j.errors : Object.values(j.errors).flat());
      const msg = j?.message || (errs?.length ? errs.join(' ') : '') || `HTTP ${r.status}`;
      // Error de negocio: 4xx, o el backend responde 500 con {status:false, message}
      // (p. ej. "El horario de la cita ya esta reservado"). No se reintenta.
      if ((r.status >= 400 && r.status < 500) || (j && j.status === false && j.message)) {
        const e = new Error(msg); e.status = r.status; e.noRetry = true; e.negocio = true; throw e;
      }
      ultimoError = new Error(msg);
    } catch (e) {
      if (e instanceof SesionExpirada || e.noRetry) throw e;
      ultimoError = e.name === 'TimeoutError' ? new Error(`El servidor no respondió en ${timeoutMs / 1000}s`) : e;
      if (e.name === 'TimeoutError') ultimoError.timeout = true;
    }
    if (intento < reintentos) {
      const espera = 2000 * intento;
      log(`  ${path}: ${ultimoError.message} → reintento ${intento}/${reintentos - 1} en ${espera / 1000}s`);
      await sleep(espera);
    }
  }
  throw ultimoError;
}

async function enParalelo(items, limite, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limite, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// ---------- endpoints ----------
export const ep = {
  afiliados: () => api('cita/get_afiliados'),
  hospitales: (act_med) => api('ipress/list_ipress_programadas', { params: { cod_actmed: act_med } }),
  especialidades: (c) => api('consultorio/list_consultorio_by_afiliado', { params: { cod_afiliado: c.afiliado, act_med: c.act_med, unidad: c.unidad } }),
  medicos: (c, esp) => api('doctor/list_doctor_by_afiliado', { params: { cod_consultorio: esp, cod_afiliado: c.afiliado, act_med: c.act_med, unidad: c.unidad } }),
  programacion: (c, esp, psaco) => api('programacion_doctores/list_programacion_by_doctor_for_afiliado', { params: { cod_consultorio: esp, cod_afiliado: c.afiliado, act_med: c.act_med, cod_psaco: psaco, unidad: c.unidad } }),
  ocupados: (c, psaco, prog) => api('cita/list_horarios_by_programacion_ocupados', { params: { act_med: c.act_med, cod_psaco: psaco, sec_prog: prog } }),
  reservar: (c, prog, horaCita) => api('cita/store_cita', { method: 'POST', body: { cod_afiliado: c.afiliado, sec_prog: prog, hora_cita: horaCita }, reintentos: 1 }),
  pdfCita: (c, secCita) => api('pdf/mi_cita_by_correo', { params: { sec_cita: secCita, cod_afiliado: c.afiliado }, binario: true }),
  // `url` es la ruta de la pantalla de la web; el backend la exige (sin ella responde 422).
  citasAnulables: (page = 1, per_page = 10) => api('cita/citas_by_anular', { params: { url: '/citas/anulacion_citas', page, per_page } }),
  historial: (page = 1, per_page = 10, consultorio = '', actividad_medica = '') =>
    api('cita/historial_citas', { params: { url: '/citas/historial_citas', page, per_page, consultorio, actividad_medica } }),
  anular: (secCita, codAfiliado) => api('cita/anular_mi_cita', { method: 'DELETE', body: { sec_cita: secCita, cod_afiliado: codAfiliado }, reintentos: 1 }),
};

/**
 * Estado de la sesión sin bloquear mucho: 'sin-token' | 'vigente' | 'vencida' | 'desconocido'.
 * Usa una consulta liviana con tiempo límite corto; si el servidor tarda, devuelve 'desconocido'.
 */
export async function estadoSesion({ timeoutMs = 20_000 } = {}) {
  if (!hayToken()) return { estado: 'sin-token' };
  try {
    const afiliados = await api('cita/get_afiliados', { timeoutMs, reintentos: 1 });
    return { estado: 'vigente', afiliados };
  } catch (e) {
    if (e instanceof SesionExpirada) return { estado: 'vencida' };
    return { estado: 'desconocido', motivo: e.timeout ? 'el servidor tarda en responder' : e.message };
  }
}

// Recorre la paginación de Laravel ({current_page, last_page, data:[…]}) hasta `maxPaginas`.
async function todasLasPaginas(fn, maxPaginas = 30) {
  const filas = [];
  for (let p = 1; p <= maxPaginas; p++) {
    const r = await fn(p);
    const datos = Array.isArray(r) ? r : r?.data ?? [];
    filas.push(...datos);
    if (Array.isArray(r) || !r?.last_page || p >= Number(r.last_page) || !datos.length) break;
  }
  return filas;
}

const citaCorta = (x) => ({
  cita: x.codcita,
  fecha: String(x.hor_cita ?? x.fec_cita ?? '').slice(0, 16),
  situacion: x.situacion,
  paciente: x.paciente,
  afiliado: x.cod_afiliado,
  especialidad: x.consultorio,
  medico: x.medico,
  actividad: x.actividad,
  turno: x.turno,
  ...(x.pago !== undefined ? { pago: x.pago } : {}),
});

/** Citas que todavía se pueden anular (reservadas, futuras), de todos los pacientes de la cuenta. */
export async function misCitas() {
  return (await todasLasPaginas((p) => ep.citasAnulables(p))).map(citaCorta);
}

/** Historial de citas (incluye atendidas, anuladas, etc.). */
export async function historial({ especialidad = '', paginas = 3 } = {}) {
  return (await todasLasPaginas((p) => ep.historial(p, 10, especialidad), paginas)).map(citaCorta);
}

/** Anula una cita. Busca primero la cita entre las anulables para usar su cod_afiliado real. */
export async function anularCita(secCita) {
  const cita = (await misCitas()).find((x) => x.cita === String(secCita));
  if (!cita) throw new Error(`La cita ${secCita} no aparece entre las citas que se pueden anular.`);
  const r = await ep.anular(cita.cita, cita.afiliado);
  return { cita, respuesta: r };
}

export async function buscarCitaAnulable(secCita) {
  return (await misCitas()).find((x) => x.cita === String(secCita)) ?? null;
}

// Descarga el PDF de la cita (lo mismo que hace la web tras reservar). Devuelve la ruta o null.
export async function guardarPdfCita(c, secCita, carpeta = join(DIR, 'citas')) {
  try {
    const buf = await ep.pdfCita(c, secCita);
    if (!buf?.length) return null;
    mkdirSync(carpeta, { recursive: true });
    const ruta = join(carpeta, `cita_${secCita}.pdf`);
    writeFileSync(ruta, buf);
    return ruta;
  } catch (e) {
    log(`No se pudo descargar el PDF de la cita: ${e.message}`);
    return null;
  }
}

// ---------- lógica ----------
export function contexto(args = {}) {
  const cfg = loadCfg();
  return {
    afiliado: args.afiliado ?? cfg.afiliado,
    unidad: args.hospital ?? args.unidad ?? cfg.unidad ?? '721',
    act_med: args['act-med'] ?? args.act_med ?? cfg.act_med ?? '01',
  };
}
export function requiereAfiliado(c) {
  if (!c.afiliado) throw new Error('Falta el paciente (afiliado). Indícalo o fíjalo con:  sisal usar --afiliado <código>');
}

// Igual que la web: los horarios = h_inicio + i*intervalo (i < cupos), menos los ocupados.
export function horasLibres(prog, ocupadas) {
  const set = new Set(ocupadas.map((o) => o.hora));
  const [fecha, hIni] = prog.h_inicio.split(' ');
  const [hh, mm] = hIni.split(':').map(Number);
  const intervalo = Number(prog.intervalo);
  const ahora = new Date();
  const hoy = ahora.toLocaleDateString('en-CA'); // YYYY-MM-DD local
  const minAhora = ahora.getHours() * 60 + ahora.getMinutes();
  const libres = [];
  for (let i = 0; i < Number(prog.cupos); i++) {
    const min = hh * 60 + mm + i * intervalo;
    const h = `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
    if (set.has(h)) continue;
    if (fecha === hoy && min <= minAhora) continue;
    libres.push(h);
  }
  return libres;
}

function filtrarMedicos(meds, filtro) {
  if (!filtro || filtro === true) return meds;
  const f = norm(filtro);
  return meds.filter((m) => norm(m.cod_psaco) === f || norm(m.medico).includes(f));
}

/** Acepta el código (p. ej. 024) o el nombre o parte de él ("cardiologia", "endo") y devuelve el código. */
export async function resolverEspecialidad(c, texto) {
  if (!texto) throw new Error('Falta la especialidad (nombre o código, p. ej. cardiologia o 002).');
  const t = String(texto).trim();
  if (/^\d+$/.test(t)) return t;
  const esps = await ep.especialidades(c);
  const f = norm(t);
  const exacta = esps.filter((e) => norm(e.consultorio) === f);
  const parcial = exacta.length ? exacta : esps.filter((e) => f.split(/\s+/).every((p) => norm(e.consultorio).includes(p)));
  if (parcial.length === 1) return parcial[0].codigo;
  if (parcial.length > 1) throw new Error(`"${t}" coincide con varias especialidades: ${parcial.map((e) => e.consultorio).join(' / ')}`);
  throw new Error(`No encontré la especialidad "${t}". Míralas con:  sisal especialidades`);
}

export async function buscarCupos(c, args) {
  requiereAfiliado(c);
  const esp = await resolverEspecialidad(c, args.esp ?? args.especialidad);
  const { desde, hasta } = args;
  const turno = args.turno ? norm(args.turno) : null;

  const meds = filtrarMedicos(await ep.medicos(c, esp), args.medico);
  if (!meds.length) throw new Error('No hay médicos que coincidan con ese filtro.');

  const progs = (await enParalelo(meds, 3, async (m) => {
    const ps = (await ep.programacion(c, esp, m.cod_psaco)) || [];
    return ps.map((p) => ({ ...p, cod_psaco: m.cod_psaco, medico: m.medico }));
  })).flat();

  const candidatas = progs.filter((p) => {
    const f = p.fecha.slice(0, 10);
    if (Number(p.cupos_ocupados) >= Number(p.cupos)) return false;
    if (desde && f < desde) return false;
    if (hasta && f > hasta) return false;
    if (turno && !norm(p.turno).startsWith(turno)) return false;
    return true;
  }).sort((a, b) => a.h_inicio.localeCompare(b.h_inicio)); // h_inicio = "AAAA-MM-DD HH:mm": día y hora más cercanos primero

  // Rango de horas opcional (HH:mm), p. ej. --hora-desde 08:00 --hora-hasta 10:00
  const hDesde = args['hora-desde'] ?? args.horaDesde ?? null;
  const hHasta = args['hora-hasta'] ?? args.horaHasta ?? null;
  const enRango = (h) => (!hDesde || h >= hDesde) && (!hHasta || h <= hHasta);

  const res = await enParalelo(candidatas, 3, async (p) => {
    const libres = horasLibres(p, (await ep.ocupados(c, p.cod_psaco, p.numprogramacion)) || []).filter(enRango);
    return { ...p, libres };
  });
  return { medicosRevisados: meds.length, totalProgramaciones: progs.length, cupos: res.filter((r) => r.libres.length) };
}

// ---------- rangos de preferencia (para reservas programadas) ----------
/**
 * Convierte un rango escrito por el usuario en filtros. Partes separadas por espacios, en cualquier orden:
 *   turno:  mañana | tarde | cualquiera   (morning, afternoon, any)
 *   días:   2027-01-01..2027-01-10 | 2027-01-05 | ..2027-01-10 | 2027-01-20..
 *   horas:  08:00-10:30
 * Ej.: "mañana 2027-01-01..2027-01-10", "tarde", "08:00-10:00 2027-01-05".
 */
export function parsearRango(texto) {
  const r = { texto: String(texto).trim(), turno: null, desde: null, hasta: null, horaDesde: null, horaHasta: null };
  const F = '\\d{4}-\\d{2}-\\d{2}', H = '\\d{1,2}:\\d{2}';
  const pad = (h) => h.padStart(5, '0');
  for (const p of r.texto.split(/\s+/).filter(Boolean)) {
    const t = norm(p);
    let m;
    if (['manana', 'morning', 'am'].includes(t)) r.turno = 'mañana';
    else if (['tarde', 'afternoon', 'pm'].includes(t)) r.turno = 'tarde';
    else if (['cualquiera', 'any', 'todo', 'todos'].includes(t)) { /* sin filtro */ }
    else if ((m = p.match(new RegExp(`^(${F})?\\.\\.(${F})?$`))) && (m[1] || m[2])) { r.desde = m[1] ?? null; r.hasta = m[2] ?? null; }
    else if (new RegExp(`^${F}$`).test(p)) { r.desde = p; r.hasta = p; }
    else if ((m = p.match(new RegExp(`^(${H})?-(${H})?$`))) && (m[1] || m[2])) { r.horaDesde = m[1] ? pad(m[1]) : null; r.horaHasta = m[2] ? pad(m[2]) : null; }
    else throw new Error(`No entiendo "${p}" en el rango "${r.texto}". Usa turno (mañana/tarde/cualquiera), días (2027-01-01..2027-01-10) y/u horas (08:00-10:30).`);
  }
  if (r.desde && r.hasta && r.desde > r.hasta) throw new Error(`En el rango "${r.texto}" la fecha inicial es posterior a la final.`);
  if (r.horaDesde && r.horaHasta && r.horaDesde > r.horaHasta) throw new Error(`En el rango "${r.texto}" la hora inicial es posterior a la final.`);
  return r;
}

/** ¿La hora `h` del turno `p` (de buscarCupos) cumple el rango? */
export function encajaRango(rango, p, h) {
  const f = p.fecha.slice(0, 10);
  if (rango.desde && f < rango.desde) return false;
  if (rango.hasta && f > rango.hasta) return false;
  if (rango.turno && !norm(p.turno).startsWith(norm(rango.turno))) return false;
  if (rango.horaDesde && h < rango.horaDesde) return false;
  if (rango.horaHasta && h > rango.horaHasta) return false;
  return true;
}

/**
 * Ordena las horas libres por preferencia. Con rangos, cada hora toma el índice del PRIMER rango
 * que cumple (las que no cumplen ninguno se descartan) y solo se aceptan los rangos ya habilitados:
 * el 1.º desde el inicio, el 2.º tras `esperarMin`, el 3.º tras 2×`esperarMin`, etc.
 * Devuelve [{ p, h, rango }] en orden: rango preferido, luego día y hora más cercanos.
 */
export function opcionesPorPreferencia(cupos, rangos, { inicio = 0, ahora = Date.now(), esperarMin = 0 } = {}) {
  const todas = cupos.flatMap((p) => p.libres.map((h) => ({ p, h })));
  if (!rangos?.length) return todas.map((o) => ({ ...o, rango: null }));
  const habilitados = esperarMin > 0 ? Math.min(rangos.length, 1 + Math.floor(Math.max(0, ahora - inicio) / (esperarMin * 60_000))) : rangos.length;
  return todas
    .map((o) => ({ ...o, rango: rangos.findIndex((r) => encajaRango(r, o.p, o.h)) }))
    .filter((o) => o.rango >= 0 && o.rango < habilitados)
    .sort((a, b) => a.rango - b.rango || `${a.p.fecha.slice(0, 10)} ${a.h}`.localeCompare(`${b.p.fecha.slice(0, 10)} ${b.h}`));
}

export async function reservar(c, prog, horaCita) {
  requiereAfiliado(c);
  if (!/^\d{2}:\d{2}$/.test(horaCita)) throw new Error('La hora debe tener formato HH:mm, por ejemplo 09:45');
  return ep.reservar(c, String(prog), horaCita);
}
