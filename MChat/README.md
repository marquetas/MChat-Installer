# MarblockChat

Base real y modular para una plataforma realtime tipo Discord/WhatsApp/Teams con:

- Node.js + Express
- Socket.IO
- WebRTC signalling base
- SQLite con better-sqlite3
- Frontend vanilla JS modular

## Arranque

```bash
npm install
npm start
```

El ZIP incluye un único archivo `.env`. Ábrelo y pega tu `RESEND_API_KEY` real antes de arrancar en producción.

El arranque crea automáticamente `uploads/` y `logs/` si no existen, y el ZIP también los incluye como carpetas vacías para runtime.

Abre `https://TU_IP_LOCAL:3000` si el servidor pudo generar o leer certificados TLS.

Si el arranque no encuentra certificados externos, intenta crear unos auto-firmados en `./certs/` para `localhost`, `127.0.0.1` y la IP privada detectada del equipo.

## Estructura

- `server/` backend, sockets, middleware y servicios
- `client/` frontend sin frameworks
- `db/` schema y migraciones
- `uploads/` archivos subidos y avatares

## Notas

- Usa cookies de sesión HTTP-only.
- Sockets con la misma origin: `io(window.location.origin)`.
- El layout principal es de cuatro columnas.
- El router persiste servidor, canal, DM y estado en `localStorage`.
- Todo lo que sale por `console.*` en el backend se refleja también en `logs/mchat-server.log`.

## SQLite

La base se inicializa sola. Incluye tablas para:

users, sessions, friends, friend_requests, servers, server_members, channels, dms, messages, unread, invites, roles, permissions, voice_sessions, presence.

## Producción

Añade HTTPS con certificados de confianza para producción, TURN real, backups, un `SESSION_SECRET` fuerte y revisa `logs/mchat-server.log` cuando depures incidencias.

## Voz y permisos

Para que WebRTC pueda pedir acceso al micrófono, la app debe ejecutarse en un contexto seguro: `https://` o `http://localhost`. En una IP LAN, usa `https://TU_IP_LOCAL:3000`.

Si no aportas certificados, el servidor intentará generar unos auto-firmados en `./certs/` para el propio equipo.

## Project standards

- One source of truth for each conversation cache.
- Message flow: optimistic write -> server ACK -> socket reconciliation.
- Do not render the same message twice from transport and cache.
- Reply targets must belong to the same conversation.
- Avoid duplicated state containers and manual refreshes/F5 for visible conversations.
- Client payloads are never trusted without server validation.
- Uploads, previews and embeds stay size-limited and protocol-limited.
- Dangerous HTML/scriptable content and private-network previews stay blocked.

## Release oficial v1.1.10

Incluye:

- Reestructuración del dock de llamada con overlay unificado
- Dock centrado y botón de ampliado separado
- Autohide estable en pantalla compartida
- Sincronización automática de DMs al aceptar solicitudes de amistad
- Ajustes de escritorio integrados cuando la app se ejecuta en Electron
- Contador de no leídos y notificaciones nativas
- Notificaciones de mensaje unificadas en frontend con deduplicación por `message.id`
- Toaster y notificación de escritorio con contexto de canal/DM
- Deep links para abrir chats y perfiles
- Documentación de entorno en `.env`
- Recuperación de contraseña desde el login con correo transaccional
- Overlay de llamada con autohide en voz y botón para ampliar la transmisión

### Arranque rápido

```bash
npm install
npm start
```

El ZIP incluye un único archivo `.env`. Ábrelo y pega tu `RESEND_API_KEY` real antes de arrancar en producción.

Si ejecutas la app en escritorio, usa `window.mchatDesktop?.isDesktop` para mostrar la sección de Ajustes → Aplicación. La subsección de Actualizaciones solo aparece cuando está disponible `window.mchatUpdater`.

### Siguiente paso

La base está lista para publicar la v1.1.5. Lo recomendable a partir de aquí es abrir la release oficial, generar el instalador de escritorio y etiquetar el commit con `v1.1.5`.

## Actualizaciones en escritorio

En Electron, la sección Ajustes → Aplicación incluye un bloque de Actualizaciones cuando existe `window.mchatUpdater`. La app consulta automáticamente el estado al arrancar, y desde ese bloque puedes buscar nuevas versiones, descargarlas, ver el progreso y reiniciar para instalarlas.

## Recuperación de contraseña

La pantalla de login incluye un botón de recuperación. El flujo ya viene montado y el ZIP incluye un único archivo `.env` con la configuración preparada para `marblock.es.eu.org`.

Para que el envío de correo sea real en producción, abre ese archivo y pega la `RESEND_API_KEY`.

Cuando hagas pruebas, consulta `logs/mchat-server.log` para ver cada intento, respuesta del proveedor y error del backend.

El enlace expira en 15 minutos y solo se puede usar una vez.

## Runtime

Se incluyen `uploads/.gitkeep` y `logs/.gitkeep` para que las carpetas queden presentes en el ZIP aunque estén vacías.