# Lokale HTTP-API

Basis: `http://localhost:8080`. JSON-Anfragen benötigen `Content-Type: application/json`, maximal 64 KiB. Schreibzugriffe mit fremdem Origin werden abgelehnt. Keine Authentifizierung: ausschließlich lokal und mit fiktiven Daten verwenden.

| Methode | Pfad | Inhalt / Funktion |
|---|---|---|
| GET | `/health` | Zustand |
| GET | `/api/state` | Vollständiger Arbeitsbereich, einschließlich Firmenkonfiguration, Belegen, Zahlungen und aktuellem Berliner Datum |
| POST | `/api/customers` | `name`, optional `contact,email,phone,street,postal_code,city,country,debtor_account` |
| PUT / DELETE | `/api/customers/:id` | Ändern / unreferenzierte Kunden in den Papierkorb |
| POST | `/api/products` | `sku,name,category,price_cents,kind,unit,vat_rate`, optional `stock,min_stock,tax_reason` |
| PUT / DELETE | `/api/products/:id` | Ändern / unreferenzierte Katalogeinträge in den Papierkorb |
| POST | `/api/orders` | `customer_id,items:[{product_id,quantity,description?}],service_from?,service_to?,notes?` |
| PATCH | `/api/orders/:id` | `status`: `completed` oder `cancelled` |
| POST | `/api/quotes` | Wie Auftrag, zusätzlich `valid_until`, ohne Leistungszeitraum |
| POST | `/api/quotes/:id/convert` | `{}`; einmalige Übernahme mit Preis-Snapshots, wiederholte Anfrage liefert denselben Auftrag |
| POST | `/api/quotes/:id/reject` | `{}`; offenes Angebot ablehnen |
| POST | `/api/time-entries` | `customer_id,product_id,performed_on,minutes,description`; nur Stundenleistungen |
| DELETE | `/api/time-entries/:id` | Nur ungebuchte Zeiten, in den Papierkorb |
| POST | `/api/trash/:resource/:id/restore` | `resource`: `customers`, `products`, `time-entries`; Wiederherstellen |
| DELETE | `/api/trash/:resource/:id` | Endgültig löschen (nur Einträge im Papierkorb) |
| POST | `/api/invoices/:id/send` | `recipient?`; reiht den Versand ein (202). 409 ohne Mailserver, bei Storno oder fehlenden Pflichtangaben |
| POST | `/api/time-entries/bill` | `ids`: 1–50 verschiedene ungebuchte Zeiten desselben Kunden |
| POST | `/api/orders/:id/invoice` | `service_from?,service_to?,due_on?`; wiederholt liefert dieselbe Rechnung |
| POST | `/api/invoices/:id/payments` | `paid_on,amount_cents,reference?` |
| POST | `/api/payments/:id/reverse` | `reason`; negative Korrekturbuchung, Original bleibt erhalten |
| POST | `/api/invoices/:id/cancel` | `reason`; vollständiges Storno nur bei bezahltem Betrag 0 |
| PUT | `/api/settings` | Validierte Teiländerung der Firmenkonfiguration |
| GET | `/api/tax-summary?from=YYYY-MM-DD&to=YYYY-MM-DD` | Ausgangsbeleg-Übersicht |
| GET | `/api/exports/datev` | EXTF-Download; `from`/`to` wie oben |
| GET | `/api/exports/ledger` | Ausgangsbelege CSV |
| GET | `/api/exports/tax` | USt-Übersicht CSV |
| GET | `/api/exports/data` | Vollständiger JSON-Stand; Zeitraum schränkt Inhalt nicht ein |
| GET | `/documents/quotes/:id` | Angebot drucken |
| GET | `/documents/invoices/:id` | Rechnung; optional `?reminder=1` bei offenem Betrag |
| GET | `/documents/cancellations/:id` | Stornobeleg anhand seiner eigenen ID |
| GET | `/documents/invoices/:id/pdf` | Rechnung als PDF; optional `?reminder=1` |
| GET | `/documents/invoices/:id/einvoice` | E-Rechnung als CII-XML nach EN 16931; 409 bei fehlenden Pflichtangaben |

Geldbeträge: ganze Cent. `kind`: `goods`/`service`. `unit`: `Stk.`/`Std.`/`Pausch.`. Lagerartikel nur in ganzen Stückzahlen. Dienstleistungen bis drei Nachkommastellen; Zeiten werden als exakte Minuten mit Nenner 60 gespeichert. Umsatzsteuersätze: 0, 7 oder 19; bei 0 ist ein Befreiungsgrund erforderlich. Kleinunternehmerregelung überschreibt neue Positionen mit 0 und §-19-Hinweis.

Firmenkonfiguration: `name,street,postal_code,city,country,email,phone,tax_number,vat_id,iban,bic,vat_mode,payment_days,advisor_number,client_number,chart,account_19,account_7,account_0,mail_subject,mail_body,reminder_subject,reminder_body`. Mailvorlagen nutzen `{nummer}`, `{kunde}`, `{betrag}`, `{faellig}`, `{firma}`. `vat_mode`: `standard`/`small_business`; `chart`: `03`/`04`. Keine Zugangsdatenfelder. Die einzige externe Verbindung ist der optionale SMTP-Versand, eingerichtet über Umgebungsvariablen.

`/api/state` enthält zusätzlich `company_check` (`complete`, `missing`, `warnings`), `trash`, `mail` (`configured`, `from`) und je Rechnung `dispatches`.

`orders.total_cents` bleibt zur V1-Kompatibilität ein **Nettobetrag**. Neue Clients verwenden `net_cents`, `vat_cents`, `gross_cents` und `tax_groups`. Rechnungen enthalten diese Werte im unveränderlichen `snapshot`. UI und Server nutzen dieselbe Cent-Berechnung; der Server entscheidet verbindlich.

Fehler sind JSON `{ "error": "..." }` mit HTTP 400, 403, 404, 409, 413 oder 415. Ein Fehler während einer mehrteiligen Buchung rollt die gesamte SQLite-Transaktion zurück. Keine automatische Wiederholung nicht-idempotenter POST-Anfragen durch Clients.
