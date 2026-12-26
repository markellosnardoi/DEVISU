const $ = (id) => document.getElementById(id);

window.devisu.onBar(({ name, control, live, voice }) => {
  $('text').textContent = live
    ? `${name} ${control ? 'controlla questo PC' : 'vede questo schermo'}`
    : `Collegamento con ${name} in corso…`;
  $('mic').hidden = !voice?.available;
  if (!voice) return;
  $('mic').disabled = voice.busy;
  $('mic').textContent = voice.label;
  $('mic').classList.toggle('on', voice.on);
  $('voice').textContent = $('voice').title = voice.note;
});
$('mic').onclick = (e) => {
  if (e.detail) $('mic').blur(); // dopo un clic, uno Spazio scritto altrove non deve premerlo di nuovo
  window.devisu.micFromBar();
};
$('stop').onclick = () => window.devisu.stopFromBar();
