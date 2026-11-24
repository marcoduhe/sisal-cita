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

/** Última versión publicada en GitHub (release; si no hay, el tag más reciente). */
export async function ultimaVersion({ usarCache = true } = {}) {
  if (!REPO) throw new Error('package.json no tiene "repository" de GitHub.');
  if (usarCache) {
    try {
      const c = JSON.parse(readFileSync(CACHE, 'utf8'));
      if (Date.now() - c.revisado < UN_DIA) return c.ultima;
    } catch {}
  }
  const h = { Accept: 'application/vnd.github+json', 'User-Agent': 'sisal-cita-updater' };
  const sig = AbortSignal.timeout(15_000);
  let ultima = null;
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: h, signal: sig });
  if (r.ok) ultima = (await r.json()).tag_name;
  else {
    const t = await fetch(`https://api.github.com/repos/${REPO}/tags?per_page=1`, { headers: h, signal: AbortSignal.timeout(15_000) });
    if (t.ok) ultima = (await t.json())[0]?.name ?? null;
  }
  if (!ultima) throw new Error(`No encontré versiones publicadas en github.com/${REPO}`);
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CACHE, JSON.stringify({ revisado: Date.now(), ultima }));
  return ultima;
}

/** Aviso corto si hay versión nueva (nunca lanza error: sin internet simplemente no avisa). */
export async function avisoActualizacion() {
  try {
    const u = await ultimaVersion();
    return esMasNueva(u, VERSION) ? `Hay una versión nueva de sisal-cita (${u}; tienes v${VERSION}). Actualiza con:  sisal actualizar` : null;
  } catch { return null; }
}

/** Reinstala globalmente desde GitHub en el tag indicado. */
export function instalarVersion(tag) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npm, ['install', '-g', `github:${REPO}#${tag}`], { stdio: 'inherit', shell: process.platform === 'win32' });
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
