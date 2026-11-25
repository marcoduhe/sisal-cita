// `sisal login`: abre Edge (o Chrome) con un perfil propio de sisal, el usuario inicia sesión
// y resuelve el CAPTCHA, y se lee el token de la pestaña de SISAL. No se salta el CAPTCHA ni
// se escribe nada en la página: solo se lee sessionStorage.token cuando ya existe.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { log, sleep, perfilNavegador } from './sisal-core.mjs';
import { PATRON_TOKEN } from './sisal-marcador.mjs';

const LOGIN_URL = 'https://sisal.fap.mil.pe/auth/login';

function buscarNavegador() {
  const env = process.env;
  const candidatos = process.platform === 'win32'
    ? [
      join(env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      join(env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
      join(env.ProgramFiles ?? 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      join(env.LOCALAPPDATA ?? '', 'Google\\Chrome\\Application\\chrome.exe'),
    ]
    : process.platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  if (env.SISAL_NAVEGADOR) candidatos.unshift(env.SISAL_NAVEGADOR);
  return candidatos.find((c) => c && existsSync(c)) ?? null;
}

/** Evalúa una expresión en una pestaña por el protocolo DevTools (WebSocket nativo de Node). */
function evaluar(wsUrl, expresion, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const t = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('timeout')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expresion, returnByValue: true } }));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== 1) return;
      clearTimeout(t); ws.close();
      resolve(m.result?.result?.value ?? null);
    };
    ws.onerror = () => { clearTimeout(t); reject(new Error('no se pudo conectar con la pestaña')); };
  });
}

function enviar(wsUrl, method) {
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const t = setTimeout(() => { try { ws.close(); } catch {} resolve(); }, 3000);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method }));
    ws.onmessage = () => { clearTimeout(t); try { ws.close(); } catch {} resolve(); };
    ws.onerror = () => { clearTimeout(t); resolve(); };
  });
}

/**
 * Abre el navegador, espera a que el usuario inicie sesión y devuelve el token.
 * @param {{minutos?: number, alAbrir?: (nav: string) => void}} op
 */
export async function obtenerTokenConNavegador({ minutos = 10, alAbrir } = {}) {
  const nav = buscarNavegador();
  if (!nav) throw new Error('No encontré Microsoft Edge ni Google Chrome. Usa el marcador:  sisal marcador');
  // Perfil propio por cuenta, separado de tu Edge/Chrome normal: una cuenta no ve la sesión de otra.
  const PERFIL = perfilNavegador();
  mkdirSync(PERFIL, { recursive: true });
  const archivoPuerto = join(PERFIL, 'DevToolsActivePort');
  rmSync(archivoPuerto, { force: true });

  // Puerto 0 = el navegador elige uno libre y lo escribe en DevToolsActivePort.
  // Solo escucha en 127.0.0.1 (esta PC).
  const proc = spawn(nav, [
    `--user-data-dir=${PERFIL}`,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--no-first-run', '--no-default-browser-check', '--disable-sync',
    '--new-window', LOGIN_URL,
  ], { stdio: 'ignore', detached: false });
  let salio = false;
  proc.on('exit', () => { salio = true; });
  alAbrir?.(nav);

  let puerto = null;
  for (let i = 0; i < 60 && !puerto; i++) {
    if (existsSync(archivoPuerto)) puerto = Number(readFileSync(archivoPuerto, 'utf8').split('\n')[0]) || null;
    if (!puerto) await sleep(250);
  }
  if (!puerto) {
    try { proc.kill(); } catch {}
    throw new Error('El navegador no abrió el canal de control. ¿Ya había una ventana de sisal abierta? Ciérrala e intenta de nuevo.');
  }
  const base = `http://127.0.0.1:${puerto}`;

  const cerrar = async () => {
    try {
      const v = await (await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(2000) })).json();
      await enviar(v.webSocketDebuggerUrl, 'Browser.close');
    } catch {}
    await sleep(500);
    if (!salio) try { proc.kill(); } catch {}
  };

  const limite = Date.now() + minutos * 60_000;
  try {
    while (Date.now() < limite) {
      if (salio) throw new Error('Cerraste el navegador antes de iniciar sesión.');
      let pestañas = [];
      try { pestañas = await (await fetch(`${base}/json/list`, { signal: AbortSignal.timeout(2000) })).json(); } catch {}
      for (const p of pestañas) {
        if (p.type !== 'page' || !/^https:\/\/sisal\.fap\.mil\.pe\//.test(p.url) || /\/auth\//.test(p.url)) continue;
        try {
          const t = await evaluar(p.webSocketDebuggerUrl, "sessionStorage.getItem('token')");
          if (t && PATRON_TOKEN.test(t)) return t;
        } catch {}
      }
      await sleep(1500);
    }
    throw new Error(`No detecté el inicio de sesión en ${minutos} minutos.`);
  } finally {
    await cerrar();
  }
}
