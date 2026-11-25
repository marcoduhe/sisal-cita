// Lógica compartida por el CLI (sisal.mjs) y el servidor MCP (mcp.mjs).
// El login de la web tiene reCAPTCHA: aquí NO se inicia sesión, se reutiliza
// el token de una sesión abierta en el navegador (guardado con `sisal token`).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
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
export const TOKEN_FILE = join(DIR, 'token');
export const CFG_FILE = join(DIR, 'config.json');
const TIMEOUT_MS = 180_000; // el servidor llega a tardar 80+ s en horas pico

export class SesionExpirada extends Error {}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const hora = () => new Date().toLocaleTimeString('es-PE', { hour12: false });
export const log = (...a) => console.error(`[${hora()}]`, ...a); // stderr: no ensucia stdout del MCP

export function loadCfg() {
  try { return JSON.parse(readFileSync(CFG_FILE, 'utf8')); } catch { return {}; }
}
export function saveCfg(cfg) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2));
}
export function saveToken(t) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
}
function getToken() {
  if (process.env.SISAL_TOKEN) return process.env.SISAL_TOKEN.trim();
  if (existsSync(TOKEN_FILE)) return readFileSync(TOKEN_FILE, 'utf8').trim();
  throw new Error('No hay token guardado. Corre en una terminal:  sisal token');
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
      if (r.status === 401) throw new SesionExpirada('La sesión expiró. Vuelve a iniciar sesión en la web y corre:  sisal token');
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
  if (!process.env.SISAL_TOKEN && !existsSync(TOKEN_FILE)) return { estado: 'sin-token' };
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
  }).sort((a, b) => a.h_inicio.localeCompare(b.h_inicio));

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

export async function reservar(c, prog, horaCita) {
  requiereAfiliado(c);
  if (!/^\d{2}:\d{2}$/.test(horaCita)) throw new Error('La hora debe tener formato HH:mm, por ejemplo 09:45');
  return ep.reservar(c, String(prog), horaCita);
}
