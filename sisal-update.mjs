// Versión instalada, búsqueda de versiones nuevas en GitHub y actualización.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { DIR } from './sisal-core.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(AQUI, 'package.json'), 'utf8'));
export const VERSION = pkg.version;
export const REPO = (pkg.repository?.url ?? pkg.repository ?? '').replace(/^.*github\.com[/:]/, '').replace(/\.git$/, '');
const CACHE = join(DIR, 'update.json');
const UN_DIA = 24 * 60 * 60 * 1000;

const partes = (v) => String(v).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
export function esMasNueva(a, b) { // ¿a > b?
  const [x, y] = [partes(a), partes(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export const PAQUETE = pkg.name;
const UA = { 'User-Agent': 'sisal-cita-updater' };
let ultimaFuente = null; // 'npm' | 'github': de dónde salió la última versión consultada

/** Última versión en el registro de npm (null si el paquete no está publicado ahí). */
async function desdeNpm() {
  const nombre = PAQUETE.replace('/', '%2f'); // @scope/nombre → @scope%2fnombre
  const r = await fetch(`https://registry.npmjs.org/${nombre}/latest`, { headers: { Accept: 'application/json', ...UA }, signal: AbortSignal.timeout(15_000) });
  return r.ok ? (await r.json()).version ?? null : null;
}

/** Última versión en GitHub: release; si no hay, el tag más reciente. */
async function desdeGithub() {
  if (!REPO) return null;
  const h = { Accept: 'application/vnd.github+json', ...UA };
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: h, signal: AbortSignal.timeout(15_000) });
  if (r.ok) return (await r.json()).tag_name ?? null;
  const t = await fetch(`https://api.github.com/repos/${REPO}/tags?per_page=1`, { headers: h, signal: AbortSignal.timeout(15_000) });
  return t.ok ? (await t.json())[0]?.name ?? null : null;
}

/** Última versión publicada: primero npm; si no está ahí, GitHub. Caché de un día. */
export async function ultimaVersion({ usarCache = true } = {}) {
  if (usarCache) {
    try {
      const c = JSON.parse(readFileSync(CACHE, 'utf8'));
      if (Date.now() - c.revisado < UN_DIA && c.ultima) { ultimaFuente = c.fuente ?? 'github'; return c.ultima; }
    } catch {}
  }
  let ultima = await desdeNpm().catch(() => null);
  let fuente = 'npm';
  if (!ultima) { ultima = await desdeGithub().catch(() => null); fuente = 'github'; }
  if (!ultima) throw new Error(`No encontré versiones publicadas de ${PAQUETE} en npm${REPO ? ` ni en github.com/${REPO}` : ''}.`);
  ultimaFuente = fuente;
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CACHE, JSON.stringify({ revisado: Date.now(), ultima, fuente }));
  return ultima;
}

export const fuenteUltimaVersion = () => (ultimaFuente === 'npm' ? 'npm' : `github.com/${REPO}`);

/** Aviso corto si hay versión nueva (nunca lanza error: sin internet simplemente no avisa). */
export async function avisoActualizacion() {
  try {
    const u = await ultimaVersion();
    return esMasNueva(u, VERSION) ? `Hay una versión nueva de sisal-cita (${u}; tienes v${VERSION}). Actualiza con:  sisal actualizar` : null;
  } catch { return null; }
}

/** Reinstala globalmente la versión indicada, desde donde se encontró (npm o GitHub). */
export function instalarVersion(version) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const destino = ultimaFuente === 'npm' ? `${PAQUETE}@${String(version).replace(/^v/, '')}` : `github:${REPO}#${version}`;
  const r = spawnSync(npm, ['install', '-g', destino], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) throw new Error(`npm install terminó con código ${r.status}`);
}

/** Registra (o actualiza) el MCP en Claude Code apuntando a este mcp.mjs. Guarda copia del archivo. */
export function registrarMcp() {
  const f = join(homedir(), '.claude.json');
  if (!existsSync(f)) throw new Error(`No encontré ${f}. ¿Está instalado Claude Code?`);
  copyFileSync(f, `${f}.bak-sisal`);
  const j = JSON.parse(readFileSync(f, 'utf8'));
  j.mcpServers ??= {};
  j.mcpServers['sisal-cita'] = { type: 'stdio', command: 'node', args: [join(AQUI, 'mcp.mjs')], env: {} };
  writeFileSync(f, JSON.stringify(j, null, 2));
  return { archivo: f, mcp: join(AQUI, 'mcp.mjs') };
}
