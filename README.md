# Caffedotto Vini – scanner (prototipo fase 1)

Web app per telefono: fotocamera continua, acquisizione automatica dell'etichetta (cornice verde),
lettura del codice a barre EAN (riquadro verde), salvataggio su Supabase (stato `da_ricercare`).

- Hosting: GitHub Pages (file statici, nessuna build).
- Dati: Supabase, tabelle/bucket con prefisso `vini_`, accesso solo con login + RLS.
- La chiave in `app.js` è la chiave *pubblica* di Supabase: senza login autorizzato non legge né scrive nulla.
