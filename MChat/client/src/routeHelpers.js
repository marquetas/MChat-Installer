export function updateBrowserTitle(route) {
  if (route.view === 'home') document.title = 'MarblockChat · Inicio';
  if (route.view === 'friends') document.title = 'MarblockChat · Amigos';
  if (route.view === 'server') document.title = 'MarblockChat · Servidor';
  if (route.view === 'dm') document.title = 'MarblockChat · DM';
}
