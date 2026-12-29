# Mi glucosa

A small web app that reads a Bluetooth glucose meter from the phone and saves each reading to a Google Sheet. No backend, no build step, no dependencies: one HTML file, one JS file and a Google Apps Script.

*Una app web pequeña que lee un glucómetro por Bluetooth desde el celular y guarda cada medición en una hoja de Google. Sin servidor propio, sin build y sin dependencias.*

## What it does

- **Sync from the meter** over Web Bluetooth, using the standard Bluetooth Glucose Profile (service `0x1808`: Glucose Measurement `2A18`, Measurement Context `2A34`, Record Access Control Point `2A52`).
- **Log context**: fasting or after a meal, what was eaten, symptoms and free notes. The moment is suggested from the time of day and the previous reading.
- **Home view**: the latest reading, the week at a glance and how many readings stay within the goals (editable).
- **History and report**: a chart, a day-by-day table, a printable PDF and a text summary to share by WhatsApp or email.
- **Offline-friendly**: readings are kept on the phone and uploaded the next time the app is open with a connection.

## Architecture

```
Bluetooth glucose meter --BLE--> web app (app/) --fetch--> Apps Script web app (Code.gs) --> Google Sheet
```

- `app/index.html` and `app/app.js`: the whole app. A `script-src 'self'` policy means no inline scripts or `onclick=` attributes.
- `Code.gs`: turns a Google Sheet into a small JSON API (`doGet` / `doPost`) with a shared key.
- `netlify.toml`: publishes only `app/`.

## Setup

1. Create a Google Sheet, open **Extensions → Apps Script**, paste `Code.gs` and set your own value for `CLAVE`.
2. **Deploy → New deployment → Web app** (execute as you, access: anyone). Copy the `/exec` URL.
3. Host `app/` on any static host over HTTPS (for example Netlify with the included `netlify.toml`).
4. Open the app, go to **Ajustes** (settings) and paste the `/exec` URL and the same key.

The script URL and the key live only in the phone's local storage, never in the code.

## Notes

- **iPhone**: Safari has no Web Bluetooth, so open the app in a browser that supports it, such as Bluefy. On Android, Chrome works.
- **Meters**: built and tested with a meter that follows the standard Glucose Profile and reports in kg/L (converted to mg/dL). Other meters on the same profile should work; the parser lives in `app/app.js`.
- The UI is in Spanish.

## Disclaimer

This is a personal project, not a medical device. It does not give medical advice and does not replace a doctor.
