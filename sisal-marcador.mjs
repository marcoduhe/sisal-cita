// Marcador "Copiar token SISAL" y lectura del token desde el portapapeles.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DIR } from './sisal-core.mjs';

export const PATRON_TOKEN = /^\d+\|[A-Za-z0-9]{20,}$/;

// Código del marcador. Solo funciona dentro de sisal.fap.mil.pe y solo lee el token de la
// pestaña actual; no envía nada a ningún sitio.
const CODIGO = `(()=>{
if(location.hostname!=='sisal.fap.mil.pe'){alert('Abre este marcador estando dentro de sisal.fap.mil.pe');return}
const t=sessionStorage.getItem('token');
if(!t){alert('No hay sesión en esta pestaña. Inicia sesión en SISAL y vuelve a hacer clic.');return}
const ok=()=>alert('Token de SISAL copiado. Ahora corre en la terminal:  sisal token');
const manual=()=>prompt('Copia el token con Ctrl+C:',t);
if(navigator.clipboard&&window.isSecureContext){navigator.clipboard.writeText(t).then(ok,manual)}else{manual()}
})()`;

export const MARCADOR = 'javascript:' + encodeURIComponent(CODIGO.replace(/\n/g, ''));
export const CODIGO_MARCADOR = CODIGO; // para pruebas

/** Crea una página local con el marcador para arrastrarlo a la barra de favoritos. */
export function crearPaginaMarcador() {
  mkdirSync(DIR, { recursive: true });
  const ruta = join(DIR, 'marcador.html');
  writeFileSync(ruta, `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Marcador SISAL</title>
<style>
 body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#1b1b1b}
 a.btn{display:inline-block;padding:10px 18px;background:#0b5cad;color:#fff;border-radius:8px;text-decoration:none;font-weight:600;cursor:grab}
 ol li{margin:8px 0} code{background:#f1f1f1;padding:1px 5px;border-radius:4px}
 .nota{color:#555;font-size:14px;margin-top:32px}
</style></head><body>
<h1>Marcador «Copiar token SISAL»</h1>
<p><strong>1.</strong> Muestra la barra de favoritos con <code>Ctrl+Shift+B</code>.</p>
<p><strong>2.</strong> Arrastra este botón a la barra de favoritos:</p>
<p><a class="btn" href="${MARCADOR.replace(/"/g, '&quot;')}" onclick="alert('Arrástralo a la barra de favoritos; aquí no hace nada.');return false">Copiar token SISAL</a></p>
<p><strong>Cada vez que necesites renovar la sesión:</strong></p>
<ol>
 <li>Inicia sesión en <a href="https://sisal.fap.mil.pe">sisal.fap.mil.pe</a> (resuelve el CAPTCHA).</li>
 <li>Haz clic en el marcador <em>Copiar token SISAL</em>.</li>
 <li>En la terminal corre <code>sisal token</code>, o elige «Renovar token» en el menú: lo toma solo del portapapeles.</li>
</ol>
<p class="nota">El marcador solo funciona dentro de sisal.fap.mil.pe, solo copia el token de esa
pestaña al portapapeles y no lo envía a ningún sitio. Tras guardarlo, <code>sisal token</code> vacía el portapapeles.</p>
</body></html>
`);
  return ruta;
}

export function abrirArchivo(ruta) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', ruta]]
    : process.platform === 'darwin' ? ['open', [ruta]] : ['xdg-open', [ruta]];
  spawnSync(cmd, args, { stdio: 'ignore' });
}

function ejecutar(cmd, args, input) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input, timeout: 5000, windowsHide: true });
  return r.status === 0 ? (r.stdout ?? '') : null;
}

/** Texto del portapapeles, o null si no se puede leer. */
export function leerPortapapeles() {
  if (process.platform === 'win32') return ejecutar('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw']);
  if (process.platform === 'darwin') return ejecutar('pbpaste', []);
  return ejecutar('xclip', ['-selection', 'clipboard', '-o']) ?? ejecutar('wl-paste', []);
}

export function vaciarPortapapeles() {
  if (process.platform === 'win32') return ejecutar('powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Set-Clipboard -Value $null']) !== null;
  if (process.platform === 'darwin') return ejecutar('pbcopy', [], '') !== null;
  return (ejecutar('xclip', ['-selection', 'clipboard'], '') ?? ejecutar('wl-copy', ['--clear'])) !== null;
}

/** Token de SISAL encontrado en el portapapeles (tolera comillas y espacios), o null. */
export function tokenEnPortapapeles() {
  const t = leerPortapapeles();
  if (!t) return null;
  return t.replace(/Bearer\s+/gi, '').split(/["'\s]+/).find((s) => PATRON_TOKEN.test(s)) ?? null;
}
