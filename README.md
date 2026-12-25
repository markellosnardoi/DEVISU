# Devisu

Desktop remoto essenziale per Windows: due PC, la stessa app, un numero di 9 cifre.

## Uso

1. Apri `Devisu.exe` su entrambi i PC (non serve installazione).
2. Chi deve farsi vedere detta il proprio numero.
3. L'altro lo scrive e preme **Collegati**.
4. Sui due PC compare un codice di conferma: se è uguale, chi condivide preme **Accetta**.

Chi condivide può lasciare solo la visione e vede sempre una barra ambra con **Interrompi**.
A schermo intero anche Alt+Tab, Esc e il tasto Windows vanno all'altro PC; per uscire tieni premuto Esc.

## Come funziona

- **Incontro**: i PC si trovano tramite due broker MQTT pubblici (EMQX e HiveMQ), usati insieme.
  Sono servizi gratuiti e senza garanzie, e vedono i numeri a 9 cifre in uso.
- **Cifratura dell'incontro**: chiavi ECDH P-256 effimere e AES-GCM. Il codice di conferma deriva dalle chiavi:
  se qualcuno si mette in mezzo, i due codici non coincidono. Per questo va confrontato a voce.
- **Schermo e comandi**: WebRTC, cifrato, direttamente da PC a PC.
- Gli indirizzi IP vengono scambiati solo dopo **Accetta**.

## Limiti

- Solo Windows.
- Non c'è un relay incluso: con alcune reti (hotspot mobili, reti aziendali, CGNAT) il collegamento diretto può non riuscire.
- Le finestre avviate come amministratore non accettano i comandi, a meno di avviare come amministratore anche Devisu.
  Le richieste UAC e Ctrl+Alt+Canc restano comunque solo sul PC locale.
- Viene inviato il tasto fisico: con layout di tastiera diversi il carattere lo decide il PC controllato.
- Niente audio, appunti condivisi o trasferimento file.
- L'eseguibile non è firmato: SmartScreen può mostrare un avviso.

## Configurazione facoltativa

`%APPDATA%\Devisu\config.json` contiene il numero del PC. Si possono aggiungere un relay TURN
(basta su uno dei due PC) e altri broker (almeno uno deve essere in comune):

```json
{
  "id": "123456789",
  "iceServers": [
    { "urls": "stun:stun.l.google.com:19302" },
    { "urls": "turn:turn.example.com:3478", "username": "utente", "credential": "password" }
  ],
  "brokers": ["wss://mqtt.example.com:8084/mqtt"]
}
```

## Sviluppo

```
npm install
npm start
npm test        # due istanze vere più una prova di mouse e tastiera: non usare il PC per circa un minuto
npm run dist    # crea dist/Devisu.exe
```
