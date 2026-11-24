# sisal-cita

CLI y servidor MCP **no oficiales** para buscar cupos, reservar, ver y anular citas en
**SISAL / SIGHO WEB FAP** (https://sisal.fap.mil.pe), el sistema de citas del Sistema
de Salud de la Fuerza Aérea del Perú.

Llama directo a la misma API que usa la web, sin cargar fotos de médicos ni pantallas.
En horas pico es lo que más tarda: la web puede demorar minutos, el CLI segundos.

> ⚠️ **Aviso.** Proyecto personal, sin relación con la FAP ni con sus sistemas.
> Solo hace lo que tu cuenta ya puede hacer en la web y usa tu propia sesión.
> No guarda ni envía tus datos a terceros. Úsalo con moderación: el servidor de la FAP
> se satura y lo compartes con otros pacientes. Por eso `cazar` no consulta más de una vez
> cada 30 s. La API puede cambiar sin aviso y romper la herramienta.

## Requisitos

- Node.js 22.19 o superior
- Una cuenta de afiliado en SISAL

## Instalación

```powershell
npm install -g github:marcoduhe/sisal-cita
```

## Actualizar

```powershell
sisal version       # muestra tu versión y si hay una nueva
sisal actualizar    # instala la última versión publicada en GitHub
```

El CLI y el MCP revisan GitHub una vez al día y avisan cuando sale una versión nueva.

## Primer uso

1. **Token de sesión.** El login de la web tiene reCAPTCHA, así que el CLI no inicia sesión.
   Reutiliza la sesión que abres en tu navegador:
   1. Inicia sesión en https://sisal.fap.mil.pe.
   2. Abre la consola del navegador (F12 → Console) y ejecuta `copy(sessionStorage.getItem("token"))`.
   3. Corre `sisal token` y pega el token (no se muestra en pantalla).

   El token se guarda en `~/.sisal-cita/token`, fuera del proyecto. Cuando vence, el CLI
   te avisa y repites este paso.
2. **Paciente por defecto**:
   ```powershell
   sisal afiliados                               # lista titular y familiares
   sisal usar --afiliado <código> --hospital 721
   ```

## Comandos

```powershell
sisal especialidades                          # códigos de especialidad (p. ej. 024)
sisal medicos --esp 024
sisal cupos --esp 024 --turno mañana --desde 2026-12-01
sisal reservar --prog <numprogramacion> --hora 10:45
sisal cazar --esp 024 --cada 60               # vigila y pregunta antes de reservar
sisal cazar --esp 024 --medico <apellido> --auto   # reserva sin preguntar
sisal citas                                   # próximas citas reservadas
sisal historial --todas                       # atendidas, anuladas, reservadas…
sisal anular --cita <código>                  # pide confirmación
sisal pdf --cita <código>                     # comprobante en PDF
```

Filtros de `cupos` y `cazar`: `--medico <código o parte del apellido>`, `--desde`, `--hasta`
(AAAA-MM-DD) y `--turno mañana|tarde`.

En `cazar`, si otra persona toma la hora segundos antes, se prueba al instante la siguiente libre.

## MCP para Claude

`mcp.mjs` es un servidor MCP por stdio, sin dependencias. Usa el mismo token y la misma
configuración que el CLI. Para registrarlo en Claude Code:

```powershell
sisal instalar-mcp
```

Agrega `sisal-cita` a `mcpServers` en `~/.claude.json` y guarda antes una copia
`.claude.json.bak-sisal`. Después abre una sesión nueva y pídele, por ejemplo:
*"busca cupos de cardiología en la mañana"*.

Herramientas: `sisal_afiliados`, `sisal_usar`, `sisal_hospitales`, `sisal_especialidades`,
`sisal_medicos`, `sisal_buscar_cupos`, `sisal_reservar`, `sisal_mis_citas`, `sisal_historial`,
`sisal_anular`, `sisal_pdf_cita` y `sisal_version`. `sisal_reservar` y `sisal_anular` exigen
`confirmado_por_usuario: true`, así que Claude te pregunta antes de hacerlo. Para vigilar
cupos durante horas, usa `sisal cazar` en una terminal.

## Certificado TLS

`sisalback.fap.mil.pe` no envía el certificado intermedio de Sectigo
(*Public Server Authentication CA OV R36*). Los navegadores lo completan solos; Node no, y
falla con `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. El intermedio público viene en `certs/` y se
suma a las CA de confianza al iniciar, sin desactivar la verificación TLS. Origen:
`http://crt.sectigo.com/SectigoPublicServerAuthenticationCAOVR36.crt`, firmado por
*Sectigo Public Server Authentication Root R46*. Vence en 2036.

## API (referencia)

Base `https://sisalback.fap.mil.pe/api/v1/`, con `Authorization: Bearer <token>`.

| Paso | Método y ruta |
|---|---|
| Pacientes | `GET cita/get_afiliados` |
| Hospitales | `GET ipress/list_ipress_programadas?cod_actmed=01` |
| Especialidades | `GET consultorio/list_consultorio_by_afiliado?cod_afiliado&act_med&unidad` |
| Médicos | `GET doctor/list_doctor_by_afiliado?cod_consultorio&cod_afiliado&act_med&unidad` |
| Turnos | `GET programacion_doctores/list_programacion_by_doctor_for_afiliado?…&cod_psaco` |
| Horas ocupadas | `GET cita/list_horarios_by_programacion_ocupados?act_med&cod_psaco&sec_prog` |
| **Reservar** | `POST cita/store_cita` `{cod_afiliado, sec_prog, hora_cita:"HH:mm"}` → `data.sec_cita` |
| PDF de la cita | `GET pdf/mi_cita_by_correo?sec_cita&cod_afiliado` (binario) |
| Citas anulables | `GET cita/citas_by_anular?url=/citas/anulacion_citas&page&per_page=10` |
| Historial | `GET cita/historial_citas?url=/citas/historial_citas&page&per_page=10&consultorio&actividad_medica` |
| **Anular** | `DELETE cita/anular_mi_cita` `{sec_cita, cod_afiliado}` |

- Horas libres = `h_inicio + i·intervalo` (i < cupos) menos las ocupadas, igual que la web.
- Los errores de negocio llegan como **HTTP 500** con `{status:false, message}`, por ejemplo
  *"El horario de la cita ya esta reservado"*. No se reintentan.
- `per_page` solo acepta ciertos valores (10 funciona; 20, 25, 30 y 50 dan 422).
- `url` es obligatorio en el historial y en las citas anulables.
- La anulación se armó con el código de la web y no se ha probado contra el servidor.

## Publicar una versión nueva (mantenedores)

1. Sube `version` en `package.json`, por ejemplo a `1.1.0`.
2. Haz commit y corre `git tag v1.1.0`, luego `git push --follow-tags`.
3. Crea la release: `gh release create v1.1.0 --generate-notes`.

`sisal actualizar` instala la última *release* (o el tag más reciente si no hay releases).

## Licencia

MIT
