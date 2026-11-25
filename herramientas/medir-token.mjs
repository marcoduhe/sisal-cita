#!/usr/bin/env node
// Mide cuánto tiempo sin uso tolera un token de SISAL antes de vencer.
//
// - Usa un token APARTE (~/.sisal-cita/token-medicion), obtenido con un login nuevo en Edge,
//   para que usar el CLI o la web no "refresque" la sesión medida.
// - Al obtenerlo, comprueba si el token principal sigue vivo (¿se permiten varias sesiones?).
// - Luego consulta con pausas crecientes (1, 2, 4, 8, 16, 24 h). Cada consulta reinicia la
//   inactividad, así que el primer fallo acota el tiempo máximo de inactividad.
// - Todo queda en ~/.sisal-cita/medicion-token.log. Se puede reanudar: guarda el estado.
//
// Uso:  node herramientas/medir-token.mjs          (Ctrl+C para detener)
import { readFileSync, writeFileSync, appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, DIR, TOKEN_FILE, sleep } from '../sisal-core.mjs';
import { obtenerTokenConNavegador } from '../sisal-login.mjs';

const TOKEN_MED = join(DIR, 'token-medicion');
const ESTADO = join(DIR, 'medicion-token.json');
const LOG = join(DIR, 'medicion-token.log');
// --pausas-min 15,30,45  → pausas en minutos (por defecto 1, 2, 4, 8, 16 y 24 h)
// --nuevo                → empieza de cero con un login nuevo
const argv = process.argv.slice(2);
const iPausas = argv.indexOf('--pausas-min');
const PAUSAS_MIN = iPausas >= 0 ? argv[iPausas + 1].split(',').map(Number).filter((n) => n > 0) : [60, 120, 240, 480, 960, 1440];
const PAUSAS_H = PAUSAS_MIN.map((m) => m / 60);
const fmt = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${+h.toFixed(2)} h`);
if (argv.includes('--nuevo')) { rmSync(ESTADO, { force: true }); rmSync(TOKEN_MED, { force: true }); }

const ahora = () => new Date().toLocaleString('es-PE', { hour12: false });
function anotar(msg) { const l = `[${ahora()}] ${msg}`; console.log(l); appendFileSync(LOG, l + '\n'); }

async function vigente(token) {
  try {
    const r = await fetch(new URL('cita/get_afiliados', BASE), {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(180_000),
    });
    if (r.status === 401) return 'vencido';
    return r.ok ? 'vigente' : `error HTTP ${r.status}`;
  } catch (e) { return `error de conexión (${e.cause?.code ?? e.message})`; }
}

let estado = existsSync(ESTADO) ? JSON.parse(readFileSync(ESTADO, 'utf8')) : null;
const guardar = () => writeFileSync(ESTADO, JSON.stringify(estado, null, 2));

if (!estado || !existsSync(TOKEN_MED)) {
  console.log('Para medir necesito una sesión APARTE de la que usa sisal.');
  console.log('Se abrirá Edge: inicia sesión en SISAL (con el CAPTCHA) y se cerrará sola.\n');
  const t = await obtenerTokenConNavegador({ minutos: 10 });
  writeFileSync(TOKEN_MED, t, { mode: 0o600 });
  anotar('Token de medición obtenido.');
  if (existsSync(TOKEN_FILE)) {
    const principal = await vigente(readFileSync(TOKEN_FILE, 'utf8').trim());
    anotar(`Token principal tras el nuevo login: ${principal}` +
      (principal === 'vigente' ? '  → SISAL permite varias sesiones a la vez.' : principal === 'vencido' ? '  → un login nuevo INVALIDA las sesiones anteriores.' : ''));
  }
  estado = { paso: 0, ultimaOk: Date.now(), resultados: [] };
  guardar();
}

const token = readFileSync(TOKEN_MED, 'utf8').trim();
anotar(`Midiendo. Pausas: ${PAUSAS_H.map(fmt).join(', ')}. Registro: ${LOG}`);

while (estado.paso < PAUSAS_H.length) {
  const h = PAUSAS_H[estado.paso];
  const objetivo = estado.ultimaOk + h * 3600_000;
  if (Date.now() < objetivo) {
    anotar(`Próxima consulta tras ${fmt(h)} sin uso: ${new Date(objetivo).toLocaleString('es-PE', { hour12: false })}`);
    // Esperar en tramos cortos: si la PC se suspende, al despertar se recalcula.
    while (Date.now() < objetivo) await sleep(Math.min(60_000, objetivo - Date.now()));
  }
  const inactivo = (Date.now() - estado.ultimaOk) / 3600_000;
  const r = await vigente(token);
  estado.resultados.push({ fecha: new Date().toISOString(), horasSinUso: Number(inactivo.toFixed(3)), resultado: r });
  if (r === 'vigente') {
    anotar(`✅ Vigente tras ${fmt(inactivo)} sin uso.`);
    estado.ultimaOk = Date.now();
    estado.paso++;
    guardar();
  } else if (r === 'vencido') {
    const anterior = estado.paso > 0 ? PAUSAS_H[estado.paso - 1] : 0;
    anotar(`❌ VENCIDO tras ${fmt(inactivo)} sin uso. La sesión tolera entre ${fmt(anterior)} y ${fmt(inactivo)} de inactividad.`);
    estado.paso = PAUSAS_H.length; estado.conclusion = { minH: anterior, maxH: Number(inactivo.toFixed(3)) };
    guardar();
  } else {
    anotar(`⚠️  ${r}. Reintento en 5 min (no cuenta como uso si no llegó al servidor).`);
    await sleep(300_000);
  }
}
if (!estado.conclusion) anotar(`✅ El token siguió vigente con pausas de hasta ${fmt(PAUSAS_H.at(-1))}: aguanta al menos eso sin uso.`);
