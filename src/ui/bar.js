const q = new URLSearchParams(location.search);
document.getElementById('text').textContent = q.get('live')
  ? `${q.get('name')} ${q.get('control') ? 'controlla questo PC' : 'vede questo schermo'}`
  : `Collegamento con ${q.get('name')} in corso…`;
document.getElementById('stop').onclick = () => window.devisu.stopFromBar();
