#!/usr/bin/env node
// Corre en GitHub Actions (repositorio privado de programaciones).
// Uso:  node nube/ejecutar.mjs <id>
//
// Lee programadas/<id>.json, espera hasta la hora indicada, busca cupos con esos filtros y
// reserva la primera hora libre. Guarda el resultado en programadas/<id>.resultado.json,
// lo sube al repositorio y abre un issue (GitHub avisa por correo al dueño).
// El token llega por la variable de entorno SISAL_TOKEN, tomada del secret de la cuenta de la
// programación (SISAL_TOKEN para la principal, SISAL_TOKEN_<CUENTA> para las demás).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buscarCupos, reservar, SesionExpirada, sleep, ep, CUENTA_PRINCIPAL, opcionesPorPreferencia } from '../sisal-core.mjs';

const id = process.argv[2];
if (!id || !/^[\w-]+$/.test(id)) { console.error('Falta el id de la programación.'); process.exit(2); }
const ARCH = `programadas/${id}.json`;
const RES = `programadas/${id}.resultado.json`;
const hora = () => new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', hour12: false });
const log = (...a) => console.log(`[${hora()}]`, ...a);

function git(...args) { return execFileSync('git', args, { encoding: 'utf8' }).trim(); }

function publicar(resultado, spec) {
  writeFileSync(RES, JSON.stringify(resultado, null, 2));
  spec.estado = resultado.ok ? 'reservada' : 'sin-reserva';
  writeFileSync(ARCH, JSON.stringify(spec, null, 2));
  try {
    git('config', 'user.name', 'sisal-programadas');
    git('config', 'user.email', 'actions@users.noreply.github.com');
    git('add', RES, ARCH);
    git('commit', '-m', `Resultado ${id}: ${resultado.ok ? 'reservada' : 'sin reserva'}`);
    for (let i = 0; i < 3; i++) {
      try { git('pull', '--rebase', '-q'); git('push', '-q'); break; } catch (e) { if (i === 2) throw e; }
    }
  } catch (e) { log('No pude subir el resultado al repositorio:', e.message); }

  // Issue = aviso por correo (GitHub notifica al dueño del repositorio).
  const titulo = resultado.ok
    ? `✅ Cita reservada: ${spec.resumen}`
    : `❌ Sin reserva: ${spec.resumen}`;
  const cuerpo = resultado.ok
    ? [`**Cita reservada** (código \`${resultado.sec_cita ?? '?'}\`)`, '',
      `- Cuenta: ${cuenta}`, `- Paciente: ${spec.nombrePaciente}`, `- Especialidad: ${spec.nombreEspecialidad}`,
      `- Médico: ${resultado.medico}`, `- Fecha y hora: ${resultado.fecha} ${resultado.hora} (${resultado.turno})`,
      ...(resultado.rango ? [`- Rango de preferencia: ${resultado.rango}`] : []), '',
      'Revisa y descarga el comprobante con `sisal citas` / `sisal pdf`, o en la web de SISAL.'].join('\n')
    : [`No se consiguió reservar.`, '', `Motivo: ${resultado.motivo}`, '',
      `Intentos: ${resultado.intentos ?? 0} · desde ${spec.cuandoLocal} durante ${spec.durante} min.`].join('\n');
  try {
    execFileSync('gh', ['issue', 'create', '--title', titulo, '--body', cuerpo], { stdio: 'inherit' });
  } catch (e) { log('No pude crear el issue de aviso:', e.message); }
}

if (!existsSync(ARCH)) { log(`La programación ${id} ya no existe (¿cancelada?). Nada que hacer.`); process.exit(0); }
const spec = JSON.parse(readFileSync(ARCH, 'utf8'));
const cuenta = spec.cuenta ?? CUENTA_PRINCIPAL;
const login = cuenta === CUENTA_PRINCIPAL ? '`sisal login`' : `\`sisal login --cuenta ${cuenta}\``;
const deCuenta = cuenta === CUENTA_PRINCIPAL ? '' : ` (cuenta «${cuenta}»)`;
if (spec.estado !== 'pendiente' || existsSync(RES)) { log(`La programación ${id} ya se ejecutó (${spec.estado}).`); process.exit(0); }

const inicio = Date.parse(spec.cuando);
const fin = inicio + spec.durante * 60_000;
if (Date.now() > fin) {
  publicar({ ok: false, motivo: 'GitHub arrancó la tarea después de que terminó la ventana de búsqueda.', intentos: 0 }, spec);
  process.exit(1);
}
if (!process.env.SISAL_TOKEN) {
  publicar({ ok: false, motivo: `El repositorio no tiene el token de la cuenta «${cuenta}». Corre ${login} en tu PC.`, intentos: 0 }, spec);
  process.exit(1);
}

// La sesión de SISAL vence tras 45–60 min sin uso (medido el 24/11/2026). Se revisa al arrancar (20 min antes) para
// avisar a tiempo: la programación queda PENDIENTE y la tarea de respaldo (10 min antes)
// usará el token nuevo si el usuario hace `sisal login` mientras tanto.
try {
  await ep.afiliados();
  log('Sesión de SISAL vigente.');
} catch (e) {
  if (!(e instanceof SesionExpirada)) throw e;
  const quedaMin = Math.round((inicio - Date.now()) / 60_000);
  if (quedaMin > 2) {
    const titulo = `⚠️ Sesión vencida${deCuenta}: haz ${login.replaceAll('`', '')} antes de las ${new Date(inicio).toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', hour12: false })}`;
    const cuerpo = `La reserva programada **${spec.resumen}** empieza en ${quedaMin} min, pero la sesión de SISAL${deCuenta} venció.\n\n` +
      `En tu PC corre ${login}: actualiza el token en la nube y la tarea de respaldo lo usará. La programación sigue pendiente.`;
    try { execFileSync('gh', ['issue', 'create', '--title', titulo, '--body', cuerpo], { stdio: 'inherit' }); } catch {}
    log('Sesión vencida: avisé y dejo la programación pendiente para la tarea de respaldo.');
    process.exit(1);
  }
  publicar({ ok: false, motivo: `La sesión de SISAL${deCuenta} venció y no hubo tiempo de renovarla. Haz ${login} en tu PC y vuelve a programar.`, intentos: 0 }, spec);
  process.exit(1);
}

if (Date.now() < inicio) {
  log(`Esperando hasta ${spec.cuandoLocal} (hora de Lima)…`);
  while (Date.now() < inicio) await sleep(Math.min(15_000, inicio - Date.now()));
}

const c = { afiliado: spec.afiliado, unidad: spec.unidad, act_med: spec.act_med };
const filtros = { esp: spec.esp, medico: spec.medico, turno: spec.turno, desde: spec.desde, hasta: spec.hasta, horaDesde: spec.horaDesde, horaHasta: spec.horaHasta };
const rangos = spec.rangos ?? []; // en orden de preferencia; vacío = cualquier hora que cumpla los filtros
let intentos = 0;
let ultimoError = null;
log(`Buscando: ${spec.resumen}`);

while (Date.now() < fin) {
  intentos++;
  try {
    const { totalProgramaciones, cupos } = await buscarCupos(c, filtros);
    const libres = cupos.reduce((n, p) => n + p.libres.length, 0);
    const opciones = opcionesPorPreferencia(cupos, rangos, { inicio, esperarMin: spec.esperar ?? 0 });
    if (rangos.length) {
      const hab = (spec.esperar ?? 0) > 0 ? Math.min(rangos.length, 1 + Math.floor(Math.max(0, Date.now() - inicio) / (spec.esperar * 60_000))) : rangos.length;
      log(`Intento ${intentos}: ${totalProgramaciones} turnos, ${libres} horas libres, ${opciones.length} dentro de los rangos aceptados ahora (${hab} de ${rangos.length}).`);
    } else log(`Intento ${intentos}: ${totalProgramaciones} turnos, ${libres} horas libres.`);
    for (const { p, h, rango } of opciones) {
      try {
        const d = await reservar(c, p.numprogramacion, h);
        const rangoTxt = rango === null ? null : `${rango + 1}.º (${rangos[rango].texto})`;
        log(`✅ Reservada ${p.fecha.slice(0, 10)} ${h} con ${p.medico}${rangoTxt ? ` · rango ${rangoTxt}` : ''}`);
        publicar({ ok: true, sec_cita: d?.sec_cita ?? null, fecha: p.fecha.slice(0, 10), hora: h, turno: p.turno, medico: p.medico, prog: p.numprogramacion, rango: rangoTxt, intentos, reservadaEn: new Date().toISOString() }, spec);
        process.exit(0);
      } catch (e) {
        if (e instanceof SesionExpirada) throw e;
        log(`  ${p.fecha.slice(0, 10)} ${h}: ${e.message}${e.negocio ? ' → pruebo la siguiente' : ''}`);
        ultimoError = e.message;
        if (!e.negocio) break;
      }
    }
  } catch (e) {
    if (e instanceof SesionExpirada) {
      publicar({ ok: false, motivo: `La sesión de SISAL${deCuenta} venció. Haz ${login} en tu PC (actualiza el token en la nube) y vuelve a programar.`, intentos }, spec);
      process.exit(1);
    }
    ultimoError = e.message;
    log(`Intento ${intentos} falló: ${e.message}`);
  }
  if (Date.now() + spec.cada * 1000 >= fin) break;
  await sleep(spec.cada * 1000);
}

publicar({ ok: false, motivo: `No apareció ninguna hora libre que cumpla los filtros${rangos.length ? ' y alguno de los rangos' : ''} en ${spec.durante} min.${ultimoError ? ` Último error: ${ultimoError}` : ''}`, intentos }, spec);
process.exit(1);
