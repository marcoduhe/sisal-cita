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
npm install -g sisal-cita
```

O directo desde el código en GitHub: `npm install -g github:marcoduhe/sisal-cita`.

### Si PowerShell dice «la ejecución de scripts está deshabilitada»

Windows bloquea por defecto los scripts de PowerShell, y npm instala `sisal` como uno de
ellos. Tienes dos opciones:

- Usar la versión `.cmd`, que no está bloqueada: `sisal.cmd`, `sisal.cmd login`, etc.
- O permitir los scripts locales solo para tu usuario (también arregla `npm`, `npx`…):
  ```powershell
  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
  ```
  Se deshace con `Set-ExecutionPolicy -Scope CurrentUser Undefined`.

En `cmd.exe` y en Git Bash `sisal` funciona sin hacer nada.

## Actualizar

```powershell
sisal version       # muestra tu versión y si hay una nueva
sisal actualizar    # instala la última versión publicada
```

El CLI y el MCP revisan una vez al día si hay versión nueva y lo avisan. Buscan primero en
npm y, si el paquete no está ahí, en las *releases* de GitHub. `sisal actualizar` instala
desde el mismo lugar donde la encontró.

## Primer uso

1. **Token de sesión.** El login de la web tiene reCAPTCHA, así que el CLI no inicia sesión
   por ti: reutiliza la sesión que abres tú. La forma más cómoda es:
   ```powershell
   sisal login
   ```
   Abre Microsoft Edge (o Chrome) con un **perfil propio de sisal**, separado del tuyo.
   Inicias sesión y resuelves el CAPTCHA; el CLI detecta que entraste, lee el token de esa
   pestaña, lo guarda y cierra la ventana. Para leer la pestaña usa el protocolo de
   depuración del navegador, que solo escucha en `127.0.0.1` y se cierra con la ventana.
   El perfil está en `~/.sisal-cita/navegador` y puede recordar tu usuario.

   **Alternativa con marcador** (sin abrir otra ventana):
   1. Una sola vez: corre `sisal marcador` y arrastra el botón «Copiar token SISAL» a la
      barra de favoritos.
   2. Inicia sesión en https://sisal.fap.mil.pe y haz clic en el marcador.
   3. Corre `sisal token`: toma el token del portapapeles, lo guarda y vacía el portapapeles.

   Sin marcador también se puede: en la consola del navegador (F12) ejecuta
   `copy(sessionStorage.getItem("token"))` y luego `sisal token`.

   El marcador solo funciona dentro de `sisal.fap.mil.pe` y no envía el token a ningún sitio.
   El token se guarda en `~/.sisal-cita/token`, fuera del proyecto. Cuando vence, el CLI
   te avisa y repites los pasos 2 y 3.
2. **Paciente por defecto**:
   ```powershell
   sisal afiliados                               # lista titular y familiares
   sisal usar --afiliado <código> --hospital 721
   ```

## Menú interactivo

Escribe solo `sisal` y te guía paso a paso, sin códigos que memorizar:

```
███████╗██╗███████╗ █████╗ ██╗
██╔════╝██║██╔════╝██╔══██╗██║
███████╗██║███████╗███████║██║
╚════██║██║╚════██║██╔══██║██║
███████║██║███████║██║  ██║███████╗
╚══════╝╚═╝╚══════╝╚═╝  ╚═╝╚══════╝

╭────────────────────────────────────────╮
│     sisal · citas del Hospital FAP     │
│                                        │
│        Hola, GARCIA LOPEZ JUAN         │
│            sesión vigente ✓            │
│                                        │
│      v1.0.0 · Elige una opción ↓       │
╰────────────────────────────────────────╯

◆  ¿Qué quieres hacer?
│  ● Buscar cupos y reservar (especialidad, día y hora)
│  ○ Vigilar una especialidad hasta que se libere un cupo
│  ○ Programar una reserva en la nube (para la hora en que SISAL libera cupos)
│  ○ Ver o cancelar reservas programadas
│  ○ Ver mis próximas citas
│  ○ Ver historial de citas
│  ○ Anular una cita
│  ○ Descargar comprobante PDF
│  ○ Cambiar paciente por defecto
│  ○ Cambiar de cuenta / agregar otra cuenta de SISAL
│  ○ Iniciar sesión / renovar token
│  ○ Instalar el marcador «Copiar token SISAL»
│  ○ Salir
└  ↑/↓ moverse · Enter elegir · Esc salir
```

- **↑/↓ y Enter** para elegir. En las listas largas (especialidades, médicos, horas libres)
  basta con **escribir** parte del nombre para filtrar: `endo` → Endocrinología.
- **Esc** abandona lo que estás haciendo y vuelve al menú.
- Mientras el servidor de la FAP responde se ve un indicador de espera con los segundos
  que lleva. Las respuestas lentas son normales.
- Reservar, anular y programar siempre piden confirmación (Sí / No con ←/→ o s/n).
- En **Programar una reserva en la nube** se marcan una o varias especialidades con
  **Espacio**: las del mismo anuncio de SISAL. Luego se escribe la hora de liberación y,
  si quieres, uno o varios rangos en orden de preferencia. Requiere haber corrido una vez
  `sisal nube preparar`.

El recuadro muestra el estado de la sesión: *vigente ✓*, *vencida* o *sin sesión
guardada*. En estos dos últimos casos, el cursor empieza en «Iniciar sesión». Si el
servidor tarda más de 20 s, la sesión aparece como *sin verificar* y se comprueba al
usarla. Si tienes más de una cuenta guardada, también se ve con cuál estás trabajando.

La interfaz no usa librerías externas. Si la entrada no es una terminal (por ejemplo, con
una tubería), o si defines `SISAL_SIMPLE=1`, el menú usa preguntas numeradas en texto plano.

## Varias cuentas

Hay que distinguir dos cosas:

- **Cuenta**: un usuario de SISAL con su propio inicio de sesión. Cada cuenta tiene su
  propio **token**.
- **Paciente**: cada persona que aparece *dentro* de una cuenta (titular, cónyuge, hijos,
  padres). Se elige con `sisal usar --afiliado` o con `--paciente`, y **no** necesita
  cuenta aparte.

Solo necesitas otra cuenta cuando otra persona entra a SISAL con **su** usuario. Por
ejemplo, otro titular de la FAP.

```powershell
sisal login --cuenta esposa       # agrega una cuenta: inicias sesión con SU usuario
sisal cuentas                     # lista las cuentas (★ = la que está en uso)
sisal cuenta esposa               # cambia la cuenta en uso ("principal" = la primera)
sisal citas --cuenta esposa       # usa otra cuenta solo en este comando
sisal cuenta borrar esposa        # la borra de esta PC (sus citas en SISAL no se tocan)
```

- **Qué tiene cada cuenta:** su token, su paciente por defecto y su propio perfil de
  navegador para `sisal login`. Así la sesión de una cuenta nunca se cuela en otra.
- **Dónde se guarda:** la cuenta principal sigue en `~/.sisal-cita/token`; las demás, en
  `~/.sisal-cita/cuentas/<nombre>/`.
- **Aviso de usuario repetido:** al iniciar sesión, si el titular ya tiene otra cuenta
  guardada, sisal te avisa. Normalmente significa que entraste con el usuario equivocado.
- **Varias a la vez:** SISAL acepta varias sesiones abiertas al mismo tiempo, así que puedes
  vigilar o programar reservas de dos cuentas en paralelo.

## Comandos

Para usarlo directo o desde scripts (`sisal ayuda` muestra la lista):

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

### Comandos en inglés

Todos los comandos y opciones tienen un alias en inglés y funcionan los dos idiomas.
Ninguno requiere acentos ni "ñ": `--turno manana` también vale.

| Español | English |
|---|---|
| `afiliados`, `usar`, `hospitales`, `especialidades`, `medicos` | `patients`, `use`, `hospitals`, `specialties`, `doctors` |
| `cupos`, `reservar`, `cazar` | `slots`, `book`, `watch` |
| `citas`, `historial`, `anular`, `pdf` | `appointments`, `history`, `cancel`, `pdf` |
| `programar`, `programadas`, `cancelar-programada`, `nube preparar` | `schedule`, `scheduled`, `unschedule`, `cloud setup` |
| `marcador`, `actualizar`, `instalar-mcp`, `ayuda` | `bookmark`, `update`, `install-mcp`, `help` |
| `cuentas`, `cuenta <nombre>`, `cuenta borrar`, `--cuenta` | `accounts`, `account <name>`, `account remove`, `--account` |
| `--esp`, `--medico`, `--paciente`, `--afiliado`, `--cita` | `--specialty`, `--doctor`, `--patient`, `--affiliate`, `--appointment` |
| `--turno mañana\|tarde` | `--shift morning\|afternoon` |
| `--desde`, `--hasta`, `--hora-desde`, `--hora-hasta` | `--from`, `--to`, `--time-from`, `--time-to` |
| `--cuando`, `--durante`, `--cada`, `--hora`, `--si`, `--todas` | `--when`, `--duration`, `--every`, `--time`, `--yes`, `--all` |

Ejemplo: `sisal slots --specialty cardiologia --shift morning`

## Reservas programadas en la nube (con la PC apagada)

Para reservar a una hora futura (por ejemplo, cuando salen los horarios nuevos) sin dejar
la PC encendida. Corre en **GitHub Actions** de un repositorio **privado** tuyo. Requiere
[git](https://git-scm.com) y [GitHub CLI](https://cli.github.com) con `gh auth login`.

```powershell
sisal nube preparar     # una vez: crea tu repo privado sisal-programadas y sube el token
sisal programar --cuando "2026-11-27 08:59" --esp cardiologia --medico perez --paciente "garcia lopez"
sisal programadas       # ver programaciones y resultados
sisal cancelar-programada --id <id>
```

### Cuando SISAL anuncia la liberación de cupos

SISAL suele publicar un cuadro con la fecha y hora en que cargará los cupos del mes siguiente
para un grupo de especialidades. Por ejemplo: «el 19 de diciembre a las 3 pm, cupos de enero
para cardiología y otorrinolaringología». El anuncio no dice qué días serán las citas. Para
ese caso, pon varias especialidades separadas por comas y no pongas fechas:

```powershell
sisal programar --cuando "2026-12-19 15:00" --esp "cardiologia, otorrino" --paciente garcia
```

- **Cómo se programa:** se crea **una programación por especialidad**, todas a la misma hora y
  agrupadas. Cada una corre en su propia tarea, busca en paralelo y reserva **su** primera hora
  libre, el día que sea.
- **Limitar al mes anunciado:** agrega `--desde 2027-01-01 --hasta 2027-01-31`.
- **Médico:** `--medico` solo se puede usar con una especialidad.
- **Cancelar:** `sisal cancelar-programada --id <grupo>` cancela todas las del grupo, y con el
  id de una sola cancelas solo esa. `sisal programadas` muestra el grupo.

### Varios rangos en orden de preferencia

Con `--rango` (se puede repetir) indicas qué citas prefieres, de la más deseada a la menos:

```powershell
sisal programar --cuando "2026-12-19 15:00" --esp cardiologia `
  --rango "mañana 2027-01-01..2027-01-10" `
  --rango "tarde 2027-01-01..2027-01-10" `
  --rango "cualquiera 2027-01-01..2027-01-31" `
  --esperar 5
```

- **Qué combina cada rango:** turno (`mañana`, `tarde` o `cualquiera`), días
  (`2027-01-01..2027-01-10`, un solo día `2027-01-05`, `..2027-01-10` o `2027-01-20..`)
  y/u horas (`08:00-10:30`).
- **Cuándo se acepta cada rango:** el 1.º desde la hora de inicio; el 2.º desde `--esperar`
  minutos después (5 por defecto); el 3.º desde el doble, y así. Mientras tanto la tarea sigue
  buscando cada 30 s y, apenas aparece algo en un rango ya aceptado, reserva siempre el **más
  preferido** disponible.
- **Fuera de los rangos:** las horas que no cumplen ningún rango no se reservan. Si quieres un
  respaldo amplio, pon un último rango `cualquiera`.
- **Aceptar todo de una vez:** con `--esperar 0` se aceptan todos los rangos desde el inicio,
  pero igual se elige el más preferido disponible.
- **Duración:** `--durante` debe alcanzar para llegar al último rango (por ejemplo, 3 rangos con
  `--esperar 5` necesitan más de 10 min). Si no alcanza, sisal te avisa.

Cómo funciona:
- Los nombres de paciente, especialidad y médico se validan con SISAL al programar. Si el
  médico aún no aparece porque sus horarios no salieron, se busca por nombre a la hora indicada.
- GitHub puede atrasar las tareas programadas, así que la tarea arranca **8 y 4 min antes**
  y dentro de ella espera hasta la hora exacta (hora de Perú). Luego busca cada 30 s durante
  `--durante` minutos (60 por defecto) y reserva la **primera hora libre** que cumpla los filtros.
  Filtros: `--turno`, `--desde`/`--hasta` (fecha) y `--hora-desde`/`--hora-hasta`.
- El resultado llega como **issue** en el repositorio, y GitHub te avisa por correo.
- **Con varias cuentas:** cada programación guarda su cuenta y usa el token de esa cuenta.
  En la nube, la principal usa el secret `SISAL_TOKEN` y cada cuenta adicional usa
  `SISAL_TOKEN_<CUENTA>` (por ejemplo `SISAL_TOKEN_ESPOSA`). Para programar con otra cuenta:
  `sisal programar --cuenta esposa …`.

> ⚠️ **La sesión de SISAL vence tras 45–60 min sin uso**. Medido el 24/11/2026: vigente tras
> 15, 30 y 45 min, vencida tras 60 min; cada consulta reinicia el contador. El día de la
> reserva haz `sisal login` **entre 15 y 45 min antes**: actualiza el token en la nube y relanza
> las programaciones que empiezan pronto. Con varias cuentas, hazlo **con cada una**
> (`sisal login --cuenta esposa`), porque cada sesión vence por su lado. Si la sesión venció, la tarea te avisa por correo
> 8 min antes; la de respaldo (4 min antes), o la que relanza tu `sisal login`, usa el token nuevo. sisal-cita **no** mantiene
> viva la sesión con consultas automáticas: eso evadiría el límite de inactividad de la FAP.

Desde Claude (MCP): *"prográmame para el viernes 27 a las 8:59 una cita de cardiología con
el Dr. Pérez para García López"*. `sisal_programar` primero muestra una vista previa y solo
programa cuando confirmas.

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
`sisal_anular`, `sisal_pdf_cita`, `sisal_programar`, `sisal_programadas`,
`sisal_cancelar_programada`, `sisal_cuentas` y `sisal_version`. `sisal_reservar` y `sisal_anular` exigen
`confirmado_por_usuario: true`, así que Claude te pregunta antes de hacerlo. Para vigilar
cupos durante horas, usa `sisal cazar` en una terminal.

Con varias cuentas, `sisal_cuentas` las lista. Las demás herramientas aceptan `cuenta`
(por ejemplo *"mira las citas de la cuenta esposa"*), y las llamadas de cuentas distintas
pueden ir en paralelo sin mezclar tokens. Las cuentas nuevas se agregan en una terminal con
`sisal login --cuenta <nombre>`.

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
- Reservar y anular están verificados contra el servidor real (24/11/2026). Tras anular, la cita
  sale de `citas_by_anular` y en el historial queda como `ANULADA`.

## Publicar una versión nueva (mantenedores)

Primera vez: crea una cuenta en npmjs.com con verificación en dos pasos, corre `npm login`
y quita `"private": true` de `package.json` (está ahí para que no se publique por accidente).

Cada versión:

1. `npm version minor` (o `patch`): sube la versión, hace commit y crea el tag `v1.x.y`.
2. `npm publish --dry-run`: revisa qué archivos se subirán (deben ser solo los de `files`).
3. `npm publish`: publica en npm.
4. `git push --follow-tags` y `gh release create v1.x.y --generate-notes` para GitHub.

`sisal actualizar` instala desde npm; si el paquete aún no está en npm, usa la última
*release* de GitHub. Un paquete de npm con descargas **no se puede despublicar pasadas 72 h**.

## Licencia

MIT
