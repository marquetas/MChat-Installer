export function createSocket() {
  return window.io(window.location.origin, { transports: ['websocket', 'polling'], withCredentials: true });
}
