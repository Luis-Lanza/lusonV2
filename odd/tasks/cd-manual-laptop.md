# CD manual desde la laptop (cd-manual-laptop)

Follow-up y decisión final de `deploy-image-stream.md`: el humano eligió que el
deploy de producción sea **manual desde la laptop** (`docker pull` de la imagen en
GHCR a 5 MB/s + stream por tailnet a 6,6 MB/s con `deploy-stream`), en vez de un
deploy automático desde Actions. La ruta del servidor hacia GitHub/Azure sigue
siendo de ~20 KB/s, así que Actions deja de desplegar: solo construye y publica la
imagen. Supersede S4 de `deploy-image-stream.md`.

## Specs

- **S1. `deploy.yml` deja de desplegar: solo construye y publica la imagen.** `.github/workflows/deploy.yml` conserva `on: workflow_run` de `verify` (completed, `branches: [master]`), el `permissions: contents: read` + `packages: write` y el `if:` que exige `conclusion == 'success'`, `event == 'push'` y `head_branch == 'master'`, con los pasos: check out del commit verificado (`github.event.workflow_run.head_sha`), login en GHCR con `GITHUB_TOKEN`, `docker/setup-buildx-action` y `build and push` con el tag `ghcr.io/luis-lanza/lusonv2:${{ github.event.workflow_run.head_sha }}` (y `timeout-minutes: 30`). Se eliminan los pasos `join the tailnet` y `deploy the verified commit over SSH` junto con cualquier uso de `tailscale/github-action`, de `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_CLIENT_SECRET`, `SERVER_IP`, `SSH_PRIVATE_KEY` y `SSH_KNOWN_HOSTS`, y el grupo `concurrency` (ya no compite por el servicio en ejecución).
- **S2. `deploy-manual.yml` y su test se eliminan.** Se borran `.github/workflows/deploy-manual.yml` y `apps/web/e2e/deploymentManualWorkflow.test.mjs`. `apps/web/e2e/productionDeploymentConfig.test.mjs` deja de exigir ese workflow y pasa a exigir: que `deploy.yml` no nombre tailnet/ssh/`TS_OAUTH_CLIENT_ID`/`TS_OAUTH_CLIENT_SECRET`/`SERVER_IP`/`SSH_PRIVATE_KEY`/`SSH_KNOWN_HOSTS`/`tailscale`, que conserve el gate de `verify` en master, el login GHCR y el build+push con tag del sha del commit verificado. Todo corre con el `node --test apps/web/e2e/*.test.mjs` que `verify.yml` ya invoca, sin tocar `verify.yml`.
- **S3. Script de deploy manual para la laptop: `deploy/deploy-from-laptop.sh`.** POSIX `/bin/sh`, se invoca `sh deploy/deploy-from-laptop.sh <sha>`. `<sha>` debe ser exactamente 40 hex minúsculas; cualquier otra cosa (vacío, corto, con mayúsculas, con argumentos extra) imprime en stderr `usage: deploy-from-laptop.sh <40 lowercase hex sha>` y sale 2 sin ejecutar `docker`, `gzip` ni `ssh`. Con `<sha>` válido: `IMAGE=<LUSON_IMAGE_REPO:-ghcr.io/luis-lanza/lusonv2>:<sha>`; hace `docker pull "$IMAGE"` (si falla imprime `deploy-from-laptop: pull failed` en stderr y sale 1 sin invocar `ssh`); después `docker save "$IMAGE" | gzip -1 | ssh <LUSON_DEPLOY_HOST:-luson-server@100.87.2.50> "env SSH_ORIGINAL_COMMAND='deploy-stream <sha>' /usr/local/bin/luson-deploy"`. Si `ssh` sale distinto de 0, imprime `deploy-from-laptop: deploy on server failed` en stderr y sale 1; si sale 0, sale 0 y reenvía la salida del servidor tal cual (sin imprimir credenciales). Las variables de entorno `LUSON_IMAGE_REPO` y `LUSON_DEPLOY_HOST` permiten probarlo con dobles y apuntar a otro host.
- **S4. Documentación del deploy manual.** `docs/deployment-server.md` describe el camino de producción así: merge a master → `verify` → `deploy.yml` publica la imagen en GHCR → una persona con la laptop corre `sh deploy/deploy-from-laptop.sh <sha>` (prerequisitos: `docker login ghcr.io` en la laptop con un token con `read:packages`, y acceso SSH a `luson-server@100.87.2.50`), con lo que el servidor carga la imagen y hace backup, checkout, `deploy.env` 0600, reinicio y healthcheck con rollback. Documenta también cómo consultar qué está corriendo (`LUSON_IMAGE` en `/home/luson-server/luson-secrets/deploy.env` y `git -C /home/luson-server/luson rev-parse HEAD`) y cómo confirmar salud (`docker ps`, HTTPS 200). Ya no menciona `deploy-manual.yml` como vigente; `deploy <sha>` queda como camino alternativo que baja la imagen en el servidor (lento, ~20 KB/s) y `deploy-stream <sha>` como el subcomando que usa el script.
- **S5. Pruebas del script de laptop.** `apps/web/e2e/deployFromLaptop.test.mjs` (`node:test`) con dobles falsos de `docker`, `gzip` y `ssh` en un `PATH` temporal: sha inválido/extra → salida 2 con el texto de usage y cero invocaciones; feliz → `docker pull` de la imagen correcta y `docker save | gzip -1 | ssh <host> "env SSH_ORIGINAL_COMMAND='deploy-stream <sha>' /usr/local/bin/luson-deploy"`, salida 0; `docker pull` fallido → salida 1 con `deploy-from-laptop: pull failed` sin llamar a `ssh`; `ssh` fallido → salida 1 con `deploy-from-laptop: deploy on server failed`; overrides `LUSON_DEPLOY_HOST` y `LUSON_IMAGE_REPO`; `sh -n deploy/deploy-from-laptop.sh` OK. Corre con el mismo `node --test apps/web/e2e/*.test.mjs` de `verify.yml`.
- **S6. Nada más cambia.** `verify.yml`, `e2e.yml`, `compose.yaml`, `scripts/backup-database.sh` y `deploy/luson-deploy.sh` quedan intactos (el comando forzado del servidor ya soporta `deploy-stream` y `deploy`); el servidor no necesita reinstalación.

## Tasks

- [ ] **T1 — Workflows sin deploy + tests de contrato + docs.** S1, S2, S4. Route: worker. Surfaces: `.github/workflows/deploy.yml`, `.github/workflows/deploy-manual.yml` (borrar), `apps/web/e2e/deploymentManualWorkflow.test.mjs` (borrar), `apps/web/e2e/productionDeploymentConfig.test.mjs`, `docs/deployment-server.md`.
- [ ] **T2 — Script de laptop `deploy/deploy-from-laptop.sh` + pruebas.** S3, S5. Route: worker. Surfaces: `deploy/deploy-from-laptop.sh`, `apps/web/e2e/deployFromLaptop.test.mjs`.
- [ ] **T3 — Verificador independiente.** Risk: item 5 (cambia el deploy de producción y los workflows).
- [ ] **T4 — Probar el script desde la laptop contra `luson-server` (no-op con `60bfa1f`).** S3, S4. Route: parent.

## Risk

Risk: item 5 (delivery/deploy: cambian los workflows de CI/CD y se agrega el script que despliega producción).

## Log

- **L1 (humano, literal, 2026-12-27).** «okey mira, y si hago el CD manual, cada que quiera actualizar la app en el servidor?»
- **L2 (humano, literal, 2026-12-27).** «SI» (respuesta a «¿Vamos con CD manual?»).
- **L3 (humano, literal, 2026-12-27).** «el tema de precio, no tengo que pagar si lo hago privado?» y «si lo creo publico no pasa nada con la base de datos no? solo la logica se publicaria no? estoy pensando hacerlo publico».
- **L4 (hecho, 2026-12-27).** Se verificó en `apps/api/fixtures/staff.json` y `catalog.json` que la imagen embebe datos reales (nombres del personal, usuarios, catálogo de 76 entradas de baterías con `suggested_price`/`wholesale_price`, 7 depósitos) y las migraciones: se recomendó repositorio privado. Docker Hub (pull `redis:7` 29 s, `postgres:17-alpine` 43 s, ~2–3 MB/s desde el servidor) quedó como alternativa descartada al elegir CD manual.
