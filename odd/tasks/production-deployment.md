# Despliegue en producción: luson-server (Tailscale + GHCR + Actions)

Vertical de despliegue real para la empresa: el sistema corre en el servidor Debian propio
`luson-server`, alcanzable solo por la red privada Tailscale, con la imagen construida en
GitHub Actions y publicada en GHCR, y el despliegue disparado por SSH desde Actions.
Base `master` = `af371a3`.

## Specs

- **S1. Solo por Tailscale.** «voy a desplegarlo en el servidor debian, pero solamente dentro de una red local virtual de tailscale, solo las computadoras con tailscale podran tener acceso al sistema.» El puerto de la aplicación se publica en la IP de la interfaz `tailscale0`, nunca en `0.0.0.0` ni en la interfaz física.
- **S2. Sin Coolify; la imagen no se construye en el servidor.** Decisión del 2026-12-23: el servidor tiene 1.9 GiB de RAM y un Celeron, así que la imagen completa (web + los cuatro binarios) la construye GitHub Actions y se publica en GHCR; el servidor solo la descarga y la ejecuta con el `compose.yaml` que ya existe.
- **S3. El servidor recibe por tag inmutable.** Cada imagen publicada se etiqueta con el SHA del commit desplegado; nunca `:latest` en producción. El compose toma la imagen de `LUSON_IMAGE` (por omisión `luson-local:latest`, que es el valor de hoy y mantiene intacto el ensayo local).
- **S4. El bind y la imagen son variables del compose.** `LUSON_BIND_ADDRESS` (por omisión `127.0.0.1`) decide en qué dirección se publica el puerto y `LUSON_IMAGE` qué imagen se usa. Los dos valores por omisión reproducen exactamente el comportamiento documentado hoy de `docs/local-deployment.md`.
- **S5. TLS emitido por Tailscale.** El certificado de producción lo emite `tailscale cert luson-server.taildc0df1.ts.net` (ya emitido, vence 2027-03-23) y lo consume `LUSON_TLS_CERT_FILE`/`LUSON_TLS_KEY_FILE`; el origen exacto es `https://luson-server.taildc0df1.ts.net` en el puerto 443. Una tarea programada renueva el certificado antes del vencimiento.
- **S6. Secretos en archivos privados fuera del repo.** Los archivos viven en `/home/luson-server/luson-secrets` (700, archivos 600 del uid 1000) y su ruta entra al compose por `luson.env`; ninguna contraseña, DSN ni clave va en `compose.yaml`, en argumentos de comando ni en el repositorio.
- **S7. Despliegue desde Actions después del CI verde.** `.github/workflows/deploy.yml` corre sobre `master` solo cuando la verificación terminó en verde; construye la imagen, la empuja a GHCR con el tag del SHA, entra al tailnet con un cliente OAuth de Tailscale (sin auth keys de 90 días, tag `tag:ci`), pinea el host key del servidor y ejecuta por SSH un único comando forzado `deploy <sha>`.
- **S8. Unidad systemd que envuelve el compose.** En el servidor, la unidad `luson.service` ejecuta `docker compose` con los archivos de entorno (`luson.env` y `deploy.env`); la reanudación del despliegue es `systemctl restart luson.service`, único privilegio sudo que se concede al usuario de despliegue.
- **S9. Verificación de salud y rollback.** El script de despliegue (`/usr/local/bin/luson-deploy`, comando forzado del `authorized_keys` de CI) valida el SHA recibido, guarda la imagen anterior, escribe `deploy.env`, reinicia la unidad, espera el healthcheck de la app (`/usr/local/bin/server healthcheck` dentro del contenedor) y si no queda sana restituye la imagen anterior y reinicia de nuevo; termina en código distinto de cero si no pudo dejar sana la versión nueva.
- **S10. Clonado del repositorio con deploy key de solo lectura.** El servidor ya clona `/home/luson-server/luson` con la deploy key `~/.ssh/luson_deploy` acotada a `Luis-Lanza/lusonV2`; la clave de CI no se usa para clonar ni para pushear.
- **S11. La documentación describe el despliegue.** `docs/local-deployment.md` suma las dos variables nuevas a su tabla; una página nueva del repo (`docs/deployment-server.md`) documenta el servidor de producción: requisitos, secretos, `luson.env`, certificado y su renovación, unidad systemd, script de despliegue, secrets de GitHub, rollback, respaldo y la instalación inicial.
- **S12. Nada de esto cambia el ensayo local.** Con las variables nuevas sin definir, el compose se comporta como hoy (`127.0.0.1`, `luson-local:latest`) y los checks existentes siguen en verde.

## Tasks

- [x] **T1 — Variables del compose y guía.** `compose.yaml`: `LUSON_BIND_ADDRESS` y `LUSON_IMAGE` con los defaults de hoy; `docs/local-deployment.md`: la tabla de variables suma las dos. Specs: S3, S4, S12. Route: worker. Commit: `38afe81`.
- [x] **T2 — Workflow de despliegue y página del servidor.** `.github/workflows/deploy.yml` (build a GHCR con tag por SHA, Tailscale OAuth `tag:ci`, known_hosts pineado, comando forzado `deploy <sha>`) y `docs/deployment-server.md`. Specs: S5, S6, S7, S9, S11. Route: worker. Commit: `38afe81`; correcciones y test de contrato: ver `38afe81` + commit siguiente. Verificador independiente: PASS en S3, S4, S5, S6, S7, S9, S11, S12 con tres avisos, corregidos en el commit siguiente.
- [ ] **T3 — Servidor: unidad, script y key de CI.** `luson.service`, `/usr/local/bin/luson-deploy`, sudoers acotado, `authorized_keys` con el comando forzado y `deploy.env`. Specs: S8, S9. Route: inline.
- [ ] **T4 — Secrets de GitHub.** `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_CLIENT_SECRET`, `SSH_PRIVATE_KEY`, `SSH_KNOWN_HOSTS`, `SERVER_IP` cargados con `gh secret set`. Specs: S7. Route: inline.
- [ ] **T5 — Instalación inicial.** Importer del mismo image con `LUSON_ADMIN_USERNAME=admin`. Specs: S5, S6. Route: inline.
- [ ] **T6 — Verificación.** Deploy real de un commit y comprobación de salud y acceso por el nombre del tailnet. Specs: S1, S7, S8, S9. Route: verifier.

## Log

- **L1 (humano, literal).** «mi idea es la siguiente! este es un sistema hecho a medida para una empresa, voy a desplegarlo en el servidor debian, pero solamente dentro de una red local virtual de tailscale, solo las computadoras con tailscale podran tener acceso al sistema. crees que sea buena idea configurar el servidor debian con coolify para desplegar y tener un entorno CI CD»
- **L2 (humano, literal).** «okey! de momento guardemos esto en engram como tentativa de CI CD»
- **L3 (humano, literal).** «como puedo hacer que el repo de github este en el servidor sin dar acceso a toda mi cuenta/repositorio de github en el servidor»
- **L4 (humano, literal).** «quiero darte acceso al servidor para que entres a configurarlo!»
- **L5 (humano, decisión).** «no, correcto era en arielsonco93@gmail.com ese sera =la tailnet»
- **L6 (humano, respuestas del formulario del 2026-12-23).** Primer administrador: `admin`. Clave SSH de CI: «Te autorizo a tocar authorized_keys del servidor». Secrets de GitHub: «Los cargo con el gh CLI desde acá».
- **L7 (hecho en el servidor, 2026-12-23).** Docker 29.10.2 + Compose v5.8.1; Tailscale 1.106.6 en `taildc0df1.ts.net` (servidor `100.87.2.50`, laptop `100.121.78.18`); certificado de `luson-server.taildc0df1.ts.net` válido hasta 2027-03-23; secretos y `luson.env` en `/home/luson-server/luson-secrets`; Postgres 17.9 healthy y rol `luson_app` creado (CONNECT, USAGE, CREATE; sin superuser).
