#!/usr/bin/env node
// Servidor MCP (stdio, sin dependencias) para citas SISAL FAP.
// Usa los mismos tokens y la misma configuración que el CLI (`sisal login`, `sisal usar`).
// Cada herramienta acepta `cuenta` (otro usuario de SISAL = otro token); sin ella usa la cuenta en uso.
import readline from 'node:readline';
import {
  ep, contexto, requiereAfiliado, buscarCupos, reservar, loadCfg, saveCfg, log, guardarPdfCita,
  misCitas, historial, anularCita, buscarCitaAnulable, resolverEspecialidad,
  cuentaActual, listarCuentas, conCuenta, validarCuenta, existeCuenta, comandoLogin,
} from './sisal-core.mjs';
import { VERSION, REPO, PAQUETE, ultimaVersion, esMasNueva, avisoActualizacion } from './sisal-update.mjs';
import { programar, listarProgramadas, cancelarProgramada, ANTICIPO_MIN } from './sisal-nube.mjs';

// Se consulta GitHub una vez al arrancar (con caché diaria); el aviso se adjunta a la primera respuesta.
let avisoPendiente = null;
avisoActualizacion().then((a) => { avisoPendiente = a; });

const comun = {
  afiliado: { type: 'string', description: 'Código del paciente (cod_afiliado). Si se omite, usa el fijado por defecto.' },
  hospital: { type: 'string', description: 'Código del hospital (ipress). Por defecto 721 = Hospital Central FAP.' },
};

const tools = [
  {
    name: 'sisal_cuentas',
    description: 'Lista las CUENTAS de SISAL guardadas en esta PC. Una cuenta es un usuario de SISAL con su propio inicio de sesión (un token); dentro de cada cuenta hay varios PACIENTES (titular y familiares, ver sisal_afiliados). Para usar otra cuenta pasa `cuenta` a cualquier herramienta. Para agregar una, el usuario corre `sisal login --cuenta <nombre>` en una terminal.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => {
      const enUso = cuentaActual();
      return {
        enUso,
        cuentas: listarCuentas().map((c) => ({ cuenta: c.nombre, titular: c.titular, pacientePorDefecto: c.afiliado, token: c.tieneToken ? 'guardado' : `falta: ${comandoLogin(c.nombre)}` })),
        agregar: 'sisal login --cuenta <nombre>  (en una terminal; se inicia sesión con el usuario de esa persona)',
      };
    },
  },
  {
    name: 'sisal_version',
    description: 'Versión instalada de sisal-cita y si hay una más nueva en GitHub. Para actualizar, el usuario corre `sisal actualizar` en una terminal.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => {
      const ultima = await ultimaVersion({ usarCache: false }).catch(() => null);
      return { instalada: `v${VERSION}`, ultima, hayNueva: ultima ? esMasNueva(ultima, VERSION) : null, paquete: `npm: ${PAQUETE}`, codigo: `github.com/${REPO}`, comoActualizar: 'sisal actualizar' };
    },
  },
  {
    name: 'sisal_afiliados',
    description: 'Lista los pacientes de la cuenta (titular y familiares) con su cod_afiliado. Sirve también para comprobar si el token sigue vigente. Muestra la configuración por defecto.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => ({
      porDefecto: loadCfg(),
      afiliados: (await ep.afiliados()).map((a) => ({ afiliado: a.cod_afiliado, nombre: a.nombres, parentesco: a.cod_paren })),
    }),
  },
  {
    name: 'sisal_usar',
    description: 'Fija el paciente y/o hospital por defecto para las demás herramientas.',
    inputSchema: { type: 'object', properties: comun },
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (a) => {
      const cfg = loadCfg();
      if (a.afiliado) cfg.afiliado = a.afiliado;
      if (a.hospital) cfg.unidad = a.hospital;
      saveCfg(cfg);
      return cfg;
    },
  },
  {
    name: 'sisal_hospitales',
    description: 'Lista los hospitales (IPRESS) con programación.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => (await ep.hospitales(contexto().act_med)).map((h) => ({ hospital: h.ipress, nombre: h.nombre_ipress })),
  },
  {
    name: 'sisal_especialidades',
    description: 'Lista las especialidades (consultorios) disponibles para el paciente en el hospital, con su código (p. ej. 024 = Endocrinología).',
    inputSchema: { type: 'object', properties: comun },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const c = contexto(a); requiereAfiliado(c);
      return (await ep.especialidades(c)).map((e) => ({ esp: e.codigo, nombre: e.consultorio }));
    },
  },
  {
    name: 'sisal_medicos',
    description: 'Lista los médicos de una especialidad, con su código (cod_psaco).',
    inputSchema: { type: 'object', properties: { esp: { type: 'string', description: 'Código de especialidad, p. ej. 024' }, ...comun }, required: ['esp'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const c = contexto(a); requiereAfiliado(c);
      return (await ep.medicos(c, await resolverEspecialidad(c, a.esp))).map((m) => ({ medico: m.cod_psaco, nombre: m.medico }));
    },
  },
  {
    name: 'sisal_buscar_cupos',
    description: 'Busca fechas y horas LIBRES de una especialidad, en todos sus médicos o en uno. Devuelve, por programación (numprogramacion), las horas libres. Puede tardar varios minutos si el servidor está saturado.',
    inputSchema: {
      type: 'object',
      properties: {
        esp: { type: 'string', description: 'Código de especialidad, p. ej. 024' },
        medico: { type: 'string', description: 'Opcional: cod_psaco o parte del apellido del médico' },
        desde: { type: 'string', description: 'Opcional: fecha mínima AAAA-MM-DD' },
        hasta: { type: 'string', description: 'Opcional: fecha máxima AAAA-MM-DD' },
        turno: { type: 'string', description: 'Opcional: "mañana" o "tarde"' },
        ...comun,
      },
      required: ['esp'],
    },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const r = await buscarCupos(contexto(a), a);
      return {
        medicosRevisados: r.medicosRevisados,
        programacionesRevisadas: r.totalProgramaciones,
        cupos: r.cupos.map((p) => ({ fecha: p.fecha.slice(0, 10), turno: p.turno, medico: p.medico, cod_psaco: p.cod_psaco, prog: p.numprogramacion, libres: p.libres })),
      };
    },
  },
  {
    name: 'sisal_mis_citas',
    description: 'Lista las próximas citas RESERVADAS de todos los pacientes de la cuenta (las que se pueden anular), con su código de cita.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => misCitas(),
  },
  {
    name: 'sisal_historial',
    description: 'Historial de citas de la cuenta (reservadas, atendidas, anuladas…), de la más reciente a la más antigua.',
    inputSchema: {
      type: 'object',
      properties: {
        esp: { type: 'string', description: 'Opcional: código de especialidad para filtrar' },
        paginas: { type: 'number', description: 'Páginas de 10 citas a traer (por defecto 1, máximo 20)' },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a) => historial({ especialidad: a.esp ?? '', paginas: Math.min(20, Number(a.paginas ?? 1)) }),
  },
  {
    name: 'sisal_anular',
    description: 'ANULA una cita reservada (DELETE cita/anular_mi_cita). Es irreversible: para recuperarla habría que volver a reservar y el cupo puede perderse. Antes de llamarla, muestra al usuario la cita (fecha, especialidad, médico, paciente) y obtén su confirmación explícita en el chat.',
    inputSchema: {
      type: 'object',
      properties: {
        cita: { type: 'string', description: 'Código de cita (codcita) de sisal_mis_citas' },
        confirmado_por_usuario: { type: 'boolean', description: 'true solo si el usuario confirmó anular esta cita concreta en el chat' },
      },
      required: ['cita', 'confirmado_por_usuario'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    run: async (a) => {
      if (a.confirmado_por_usuario !== true) throw new Error('Falta la confirmación del usuario. Pregúntale antes de anular.');
      const r = await anularCita(a.cita);
      return { anulada: true, ...r };
    },
  },
  {
    name: 'sisal_pdf_cita',
    description: 'Descarga el comprobante PDF de una cita y devuelve la ruta del archivo.',
    inputSchema: { type: 'object', properties: { cita: { type: 'string', description: 'Código de cita' } }, required: ['cita'] },
    annotations: { readOnlyHint: true },
    run: async (a) => {
      const cita = await buscarCitaAnulable(a.cita);
      const c = { ...contexto(), ...(cita ? { afiliado: cita.afiliado } : {}) };
      const ruta = await guardarPdfCita(c, String(a.cita));
      if (!ruta) throw new Error('No se pudo descargar el PDF de esa cita.');
      return { pdf: ruta };
    },
  },
  {
    name: 'sisal_programar',
    description: 'Programa una reserva AUTOMÁTICA que corre en la nube (GitHub Actions privado del usuario), con la PC apagada: a la fecha y hora indicadas (hora de Perú) busca cupos con los filtros y reserva la PRIMERA hora libre sin volver a preguntar. Acepta nombres ("cardiología", "Pérez", "García López") y los valida con SISAL. Úsala en dos pasos: primero con confirmado_por_usuario=false para obtener la vista previa (paciente, especialidad, médico y hora resueltos) y mostrársela al usuario; solo si la aprueba, llámala otra vez igual pero con confirmado_por_usuario=true.',
    inputSchema: {
      type: 'object',
      properties: {
        cuando: { type: 'string', description: 'Fecha y hora de inicio en hora de Perú, formato "AAAA-MM-DD HH:mm"' },
        especialidad: { type: 'string', description: 'Nombre o código de la especialidad. Varias separadas por comas ("cardiología, otorrino") crean una programación por especialidad a la misma hora, que buscan en paralelo y reservan una cita cada una. Útil cuando SISAL anuncia que a cierta hora libera los cupos de un grupo de especialidades sin decir qué días serán las citas.' },
        paciente: { type: 'string', description: 'Nombre o código de afiliado; si se omite, el paciente por defecto' },
        medico: { type: 'string', description: 'Opcional, solo con UNA especialidad: apellido o código del médico' },
        turno: { type: 'string', description: 'Opcional: "mañana" o "tarde"' },
        desde: { type: 'string', description: 'Opcional: fecha mínima de la cita AAAA-MM-DD' },
        hasta: { type: 'string', description: 'Opcional: fecha máxima de la cita AAAA-MM-DD' },
        hora_desde: { type: 'string', description: 'Opcional: hora mínima de la cita HH:mm' },
        hora_hasta: { type: 'string', description: 'Opcional: hora máxima de la cita HH:mm' },
        durante: { type: 'number', description: 'Minutos que sigue buscando desde la hora de inicio (por defecto 60, máx. 300)' },
        rangos: { type: 'array', items: { type: 'string' }, description: 'Opcional: rangos en ORDEN DE PREFERENCIA. Cada uno combina turno (mañana/tarde/cualquiera), días (2027-01-01..2027-01-10) y/u horas (08:00-10:30), p. ej. ["mañana 2027-01-01..2027-01-10", "tarde 2027-01-01..2027-01-10", "cualquiera"]. Siempre reserva en el rango más preferido disponible; las horas que no cumplen ningún rango se descartan.' },
        esperar: { type: 'number', description: 'Con rangos: minutos que espera por cada rango preferido antes de aceptar el siguiente (por defecto 5): el 2.º se acepta desde el minuto 5, el 3.º desde el 10, etc. 0 = aceptar cualquier rango de inmediato.' },
        confirmado_por_usuario: { type: 'boolean', description: 'false = solo vista previa; true = programar (solo si el usuario aprobó la vista previa)' },
      },
      required: ['cuando', 'especialidad', 'confirmado_por_usuario'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    run: async (a) => {
      let vista = null;
      const r = await programar({
        cuando: a.cuando, especialidad: a.especialidad, paciente: a.paciente, medico: a.medico, turno: a.turno,
        desde: a.desde, hasta: a.hasta, horaDesde: a.hora_desde, horaHasta: a.hora_hasta, durante: a.durante, rangos: a.rangos, esperar: a.esperar,
        confirmar: async (specs, avisos) => { vista = { ...specs[0], especialidades: specs.map((s) => s.nombreEspecialidad), avisos }; return a.confirmado_por_usuario === true; },
      });
      if (!r) {
        return {
          programada: false,
          vistaPrevia: {
            cuenta: vista.cuenta, paciente: `${vista.nombrePaciente} (${vista.afiliado})`,
            ...(vista.especialidades.length > 1
              ? { especialidades: vista.especialidades, nota: 'Una programación por especialidad; cada una reserva su primera hora libre.' }
              : { especialidad: vista.nombreEspecialidad }),
            medico: vista.nombreMedico ?? 'cualquiera', empieza: vista.cuandoLocal, buscaDurante: `${vista.durante} min`,
            filtros: { turno: vista.turno, desde: vista.desde, hasta: vista.hasta, horaDesde: vista.horaDesde, horaHasta: vista.horaHasta },
            ...(vista.rangos?.length ? { preferencias: vista.rangos.map((x, i) => `${i + 1}. ${x.texto}${i && vista.esperar ? ` (se acepta desde el minuto ${i * vista.esperar})` : ''}`) } : {}),
            avisos: vista.avisos,
          },
          siguientePaso: 'Muestra esta vista previa al usuario. Si la aprueba, vuelve a llamar con confirmado_por_usuario=true.',
        };
      }
      return {
        programada: true, id: r.id, ...(r.grupo ? { grupo: r.grupo, programaciones: r.specs.map((s) => ({ id: s.id, especialidad: s.nombreEspecialidad })) } : {}), cuenta: r.cuenta, resumen: r.resumen, arranca: r.arranque, seguimiento: r.url, avisos: r.avisos,
        aviso: 'El resultado llegará como issue en el repositorio (GitHub avisa por correo).',
        importante: `La sesión de SISAL vence tras 45–60 min sin uso: dile al usuario que ese día haga \`${comandoLogin(r.cuenta)}\` entre 15 y 45 min antes de la hora programada. Si venció, la tarea avisa por correo ${ANTICIPO_MIN} min antes; hacer el login después también sirve, porque relanza la tarea hasta que empiece la búsqueda.`,
      };
    },
  },
  {
    name: 'sisal_programadas',
    description: 'Lista las reservas programadas en la nube y su resultado (reservada / sin reserva / pendiente).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => {
      const { repo, programadas } = listarProgramadas();
      return {
        repo: `https://github.com/${repo}`,
        programadas: programadas.map((p) => ({ id: p.id, grupo: p.grupo ?? undefined, cuenta: p.cuenta, resumen: p.resumen, estado: p.estado, resultado: p.resultado })),
      };
    },
  },
  {
    name: 'sisal_cancelar_programada',
    description: 'Cancela una reserva programada en la nube (también detiene la tarea si ya está esperando). Con el `grupo` cancela todas las especialidades programadas juntas. Confirma con el usuario antes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'id o grupo de sisal_programadas' },
        confirmado_por_usuario: { type: 'boolean' },
      },
      required: ['id', 'confirmado_por_usuario'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (a) => {
      if (a.confirmado_por_usuario !== true) throw new Error('Falta la confirmación del usuario.');
      const r = cancelarProgramada(a.id);
      return { cancelada: true, cuenta: r.spec.cuenta ?? 'principal', canceladas: r.specs.map((s) => s.resumen), tareasDetenidas: r.tareasCanceladas };
    },
  },
  {
    name: 'sisal_reservar',
    description: 'RESERVA una cita real (POST cita/store_cita). Antes de llamarla, muestra al usuario paciente, fecha, médico y hora, y obtén su confirmación explícita en el chat. Usa prog y hora tal como los devolvió sisal_buscar_cupos. Si responde "ya esta reservado", otra persona ganó esa hora: ofrece la siguiente hora libre. Guarda el PDF de la cita en %USERPROFILE%\\.sisal-cita\\citas.',
    inputSchema: {
      type: 'object',
      properties: {
        prog: { type: 'string', description: 'numprogramacion devuelto por sisal_buscar_cupos' },
        hora: { type: 'string', description: 'Hora libre en formato HH:mm' },
        confirmado_por_usuario: { type: 'boolean', description: 'true solo si el usuario confirmó esta reserva concreta en el chat' },
        afiliado: comun.afiliado,
      },
      required: ['prog', 'hora', 'confirmado_por_usuario'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    run: async (a) => {
      if (a.confirmado_por_usuario !== true) throw new Error('Falta la confirmación del usuario. Pregúntale antes de reservar.');
      const c = contexto(a);
      const d = await reservar(c, a.prog, a.hora);
      const pdf = d?.sec_cita ? await guardarPdfCita(c, d.sec_cita) : null;
      return { reservado: true, afiliado: c.afiliado, prog: a.prog, hora: a.hora, sec_cita: d?.sec_cita ?? null, pdf };
    },
  },
];

// Herramientas que no dependen de una cuenta (las programadas guardan su propia cuenta).
const SIN_CUENTA = new Set(['sisal_cuentas', 'sisal_version', 'sisal_programadas', 'sisal_cancelar_programada']);
for (const t of tools) {
  if (SIN_CUENTA.has(t.name)) continue;
  t.inputSchema.properties.cuenta = {
    type: 'string',
    description: 'Opcional: cuenta de SISAL (otro usuario con su propio token) según sisal_cuentas. Si se omite, la cuenta en uso. No es el paciente: los familiares de una cuenta se eligen con afiliado/paciente.',
  };
}

// ---------- JSON-RPC sobre stdio ----------
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notificaciones (initialized, cancelled…)
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'sisal-cita', version: VERSION },
        instructions: 'Citas del Hospital FAP (SISAL). Una CUENTA es un usuario de SISAL (un token); dentro de cada cuenta hay varios PACIENTES (titular y familiares). Si hay varias cuentas (sisal_cuentas), pasa `cuenta` a cada herramienta para trabajar con la que corresponda; las operaciones de cuentas distintas pueden ir en paralelo. Flujo: sisal_afiliados → sisal_especialidades → sisal_buscar_cupos → (confirmar con el usuario) → sisal_reservar. Para ver o anular citas: sisal_mis_citas → (confirmar con el usuario) → sisal_anular. sisal_historial muestra citas pasadas. Para reservar a una hora futura con la PC apagada: sisal_programar (primero vista previa con confirmado_por_usuario=false, luego true si el usuario aprueba); requiere haber corrido una vez `sisal nube preparar` en una terminal. El servidor de la FAP es lento: cada llamada puede tardar 30-90 s. Si responde que la sesión expiró, pide al usuario que corra en una terminal el comando que indica el error (`sisal login`, o `sisal login --cuenta <nombre>` para otra cuenta).',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: tools.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const t = tools.find((x) => x.name === params?.name);
      if (!t) return fail(id, -32602, `Herramienta desconocida: ${params?.name}`);
      try {
        const a = params.arguments ?? {};
        let cuenta = null;
        if (a.cuenta && !SIN_CUENTA.has(t.name)) {
          cuenta = validarCuenta(a.cuenta);
          if (!existeCuenta(cuenta)) throw new Error(`No existe la cuenta "${cuenta}". Cuentas: ${listarCuentas().map((c) => c.nombre).join(', ')}. Para agregarla, el usuario corre:  sisal login --cuenta ${cuenta}`);
        }
        const out = await conCuenta(cuenta, () => t.run(a));
        const content = [{ type: 'text', text: JSON.stringify(out, null, 1) }];
        if (avisoPendiente) { content.push({ type: 'text', text: `Nota para el usuario: ${avisoPendiente}` }); avisoPendiente = null; }
        return reply(id, { content });
      } catch (e) {
        log(`${t.name}: ${e.message}`);
        return reply(id, { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Método no soportado: ${method}`);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  line = line.replace(/^﻿/, '');
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON inválido' } }); }
  handle(msg).catch((e) => msg.id !== undefined && fail(msg.id, -32603, e.message));
});
log('sisal-cita MCP listo');
