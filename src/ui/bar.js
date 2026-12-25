const q = new URLSearchParams(location.search);
document.getElementById('text').textContent =
  `${q.get('name')} ${q.get('control') ? 'controlla questo PC' : 'vede questo schermo'}`;
document.getElementById('stop').onclick = () => window.devisu.stopFromBar();
