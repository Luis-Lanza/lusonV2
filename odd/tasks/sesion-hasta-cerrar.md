# Sesión hasta que se cierre: logout o cerrar el navegador

Feature: `feat/sesion-hasta-cerrar` · Base: `master` (`ec57d61`) · **Estado: en curso** · Risk: item 2 (seguridad: vigencia de sesión y cookie)

Hoy la sesión vence por inactividad y por tope absoluto (`AbsoluteTTL = 8h`, `IdleTTL = 30m` en `apps/api/internal/auth/service.go:18-19`); el humano pidió que se mantenga conectada hasta que se cierre. Decidió que «cerrarla» incluye cerrar el navegador (cookie de sesión), no sólo «Cerrar sesión».

## Specs

S1. Pedido del humano, verbatim: «quiero que la sesion se mantega conectada a menos que se cierre, porque actualmente luego de un tiempo se cierra, no es cierto?»

S2. Decisión del humano sobre qué cuenta como cerrar la sesión (opción elegida, verbatim): «Cerrar sesión o el navegador» — «Sin vencimiento por tiempo mientras el navegador esté abierto, pero cookie de sesión: al cerrar el navegador hay que volver a entrar. Más seguro para PCs compartidas.»

S3. Consecuencia de S1–S2, sin agregar requisitos: la sesión no vence por inactividad ni por tope absoluto; la cookie `luson_session` es de sesión del navegador (sin `Max-Age` ni `Expires`). Siguen cerrando la sesión, como hoy y sin cambios: «Cerrar sesión», el cambio de contraseña/credenciales (`authority_version`), la cuenta deshabilitada o dada de baja, y la sesión revocada por administración.

## Tasks

- T1 · S1–S3 · API: quitar el vencimiento por inactividad y el tope absoluto del servicio `auth` (`Current`, `Peek`, `lifecycle`, `administration`, retención), cookie de sesión sin `Max-Age`/`Expires` en `httpapi/auth.go`, ajuste de esquema/migración necesario, tests unitarios/integración/e2e afectados y docs vivas (`apps/api/docs/`, `README.md`, `docs/`) — pending · route: gentle-ai-worker — Risk: item 2 (seguridad: vigencia de sesión)
- T2 · S1–S3 · Verificación independiente (`gentle-ai-verify`) — pending · route: gentle-ai-verify — Risk: item 2
- T3 · S1–S3 · Cierre ODD (documento, evidencia, reporte) — pending · route: parent

## Log

L1. User: «quiero que la sesion se mantega conectada a menos que se cierre, porque actualmente luego de un tiempo se cierra, no es cierto?»

L2. Decisión del humano (`ask_user_choice`, opción 2): «Cerrar sesión o el navegador».

L3 (exploración registrada): `apps/api/internal/auth/service.go:18-19` `AbsoluteTTL = 8 * time.Hour`, `IdleTTL = 30 * time.Minute`, `TouchInterval = time.Minute`. Login `service.go:185-191` inserta `absolute_deadline = now + 8h`, `idle_deadline = now + 30m` y devuelve `ExpiresAt = now + 8h`; `Current` (`:199-212`) renueva `idle_deadline = LEAST(absolute_deadline, now + 30m)` si `last_seen_at` es más viejo que 60 s y exige `absolute_deadline > now AND idle_deadline > now`; `Peek` (`:219-250`) exige los mismos predicados y devuelve `LEAST(idle_deadline, absolute_deadline)`; retención en login (`:182`) borra hasta 100 filas con `absolute_deadline < now - 24h`. `lifecycle.go:64` y `administration.go:113` también exigen `absolute_deadline > now AND idle_deadline > now`. Esquema: `apps/api/migrations/002_authentication.sql:20-29` — `auth_sessions.absolute_deadline` e `idle_deadline` son `NOT NULL`, con `CHECK (absolute_deadline > created_at)` y `CHECK (idle_deadline <= absolute_deadline)` (ALTERs posteriores en `014` y `017`). Cookie: `apps/api/internal/httpapi/auth.go:104` escribe `MaxAge` y `Expires`; `:260` emite `luson_session` con `MaxAge = int(auth.AbsoluteTTL.Seconds())` y `Expires = session.ExpiresAt`; `:162` y `:262` responden `expires_at` en la sesión; `:250` limpia con `MaxAge = -1`. Frontend: los mensajes 401 existentes («La sesión venció / no está activa», p. ej. `apps/web/src/features/ledger/api.ts:153`) siguen siendo válidos para sesiones revocadas. Tests que fijan la regla actual: `apps/api/internal/auth/passive_test.go` (semántica `IdleTTL`/`AbsoluteTTL`), `lifecycle_test.go`, `t7_independent_test.go`; `apps/api/internal/httpapi/auth_test.go` (cookie y caducidad); e2e `apps/web/e2e/real.spec.mjs:229,249` y `apps/web/e2e/l05-compose.spec.mjs:288` caducan sesiones por SQL (`UPDATE auth_sessions SET idle_deadline = now() - interval '1 second'`). Doc: `apps/api/docs/realtime.md:154` describe `min(idle_deadline, absolute_deadline)`.
