# MarblockChat v1.1.10

Estado: release de pulido con el flujo rehecho del dock de llamada, overlay unificado y autohide estable.


## Resuelto en esta tanda

- Se añade la sección Ajustes → Aplicación → Actualizaciones solo en desktop cuando existe `window.mchatUpdater`.
- La app consulta automáticamente si hay actualizaciones al arrancar dentro de Electron.
- Se muestran estados, progreso, descarga e instalación desde el panel de ajustes.
- Se corrige el envío de archivos/imagenes/adjuntos para que funcionen aunque el texto del mensaje esté vacío.
- El composer ya no dispara el error "El mensaje no puede estar vacío" cuando solo hay un adjunto.
- El indicador de voz se mantiene alrededor del avatar y el flujo de GIF queda desacoplado de la llamada.
## Pendiente para la siguiente tanda

- Adaptación completa de pantalla compartida a resolución y modo espejo.
- Overlay de pantalla compartida más fino y dependiente del movimiento del ratón.
- Flujo para múltiples pantallas compartidas a la vez.
- Selector de pantalla, calidad y FPS en el cliente de escritorio.

## Notas

La base sigue siendo una release estable de v1.1.x, con foco en pulido, trazas y corrección de comportamiento visible.


## 1.1.10

- Flujo único de notificaciones para `message.created` desde frontend.
- Deduplicación por `message.id`.
- Toast reemplazable para mensajes nuevos con cuerpo real del mensaje.
