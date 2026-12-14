<p align="center">
  <img src="docs/assets/banner.svg" alt="Kontor ERP – ERP für Dienstleister und IT-Service-Betriebe: Kunden, Angebote, Zeiten, Aufträge, Rechnungen und DATEV-Export, lokal in Docker" width="100%">
</p>

<p align="center"><a href="#funktionen">Funktionen</a> · <a href="#start-mit-docker">Start mit Docker</a> · <a href="#arbeitsablauf">Arbeitsablauf</a> · <a href="#schnittstellen-und-grenzen">Grenzen</a> · <a href="#entwicklung-und-tests">Entwicklung</a></p>

Ein ERP für deutsche **Dienstleister und IT-Service-Betriebe**. Kunden, Angebote, Leistungszeiten, Aufträge, Rechnungen und Buchhaltungsexporte in einem lokalen Arbeitsbereich. Node.js 24, SQLite und JavaScript – ohne npm-Abhängigkeiten und ohne Build-Schritt.

Die Oberfläche ist deutsch. Die Anwendung läuft lokal, auch mit Docker Compose. Das öffentliche Repository veröffentlicht ausschließlich den Quellcode; es wird kein Dienst deployt.

## Programmablaufplan

![Kontor ERP – Programmablaufplan](docs/diagrams/programmablaufplan.svg)

[SVG öffnen](docs/diagrams/programmablaufplan.svg) · [Mermaid-Quelldatei](docs/diagrams/programmablaufplan.mmd)

Angebote reservieren keinen Bestand; erst ihre Übernahme erzeugt einen Auftrag. Zeiten werden nur einmal gebucht. Exporte sind keine direkte ELSTER-Übermittlung. Rechnungen gibt es zusätzlich als PDF und als strukturierte E-Rechnung (CII-XML nach EN 16931).

Grundlage: [`src/server.mjs`](src/server.mjs), [`src/store.mjs`](src/store.mjs), [`src/schema.mjs`](src/schema.mjs), [`src/exports.mjs`](src/exports.mjs).

## Funktionen

- **Übersicht:** offene Posten, ungebuchte Minuten, offene Angebote und Aufträge.
- **Kundenakte:** Rechnungsanschrift, Kontaktinformationen und Debitorenkonto zusammen mit allen Angeboten, Aufträgen, Rechnungen und ungebuchten Zeiten. Neue Vorgänge übernehmen den Kunden direkt aus seiner Akte.
- **Katalog:** Stundenleistungen, Pauschalen und Lagerartikel; Nettopreise, 19/7 Prozent oder Steuerbefreiungsgrund.
- **Angebote:** Gültigkeit und Preis-Snapshots; Übernahme in einen Auftrag ohne doppelte Lagerbuchung.
- **Zeiten:** konkrete Tätigkeit, Kunde und exakte Minuten. Ausgewählte Zeiten desselben Kunden einmalig in einen Auftrag übernehmen.
- **Aufträge:** Leistungszeitraum, Brutto-/Nettoausweis und transaktionale Lagerbuchung. Storno bucht Waren einmalig zurück.
- **Rechnungen:** jährliche fortlaufende Nummern, vollständige Daten-Snapshots, Zahlungsziel, Teilzahlungen, Zahlungserinnerung und separate Stornobelege. Originalbelege bleiben unverändert.
- **Offene Posten:** kombinierte Kunden-, Status- und Suchfilter, nach Fälligkeit sortierte Rechnungen sowie offene, überfällige und bezahlte Beträge der aktuellen Auswahl. Der Dashboard-Button führt direkt zu überfälligen Rechnungen.
- **Steuerregelung:** Regelbesteuerung oder manuell gewählte Kleinunternehmerregelung mit §-19-Hinweis. Cent-Rundung pro Position und Steuersatzgruppe.
- **Steuerberatung:** DATEV-EXTF-Export für Ausgangsrechnungen/Stornos, Beleg-CSV, Umsatzsteuerübersicht und vollständiger JSON-Export.
- **Druck:** Angebot, Rechnung, Storno und Erinnerung im Browser drucken oder als PDF speichern.
- **E-Rechnung:** jede ausgestellte Rechnung als UN/CEFACT-CII-XML nach EN 16931, erzeugt aus dem unveränderlichen Beleg-Snapshot. Fehlen Pflichtangaben des Unternehmens (Name, Anschrift, Steuernummer oder USt-IdNr.), wird keine E-Rechnung erzeugt und die fehlenden Felder werden genannt.
- **PDF:** Rechnung und Zahlungserinnerung als echtes PDF, ohne Browserdialog und ohne Zusatzbibliothek.
- **Rechnungsversand:** Rechnung per E-Mail mit PDF und E-Rechnung im Anhang. Der Versand läuft über eine Warteschlange und wird bei Störungen bis zu fünfmal mit wachsendem Abstand wiederholt. Jede Rechnung zeigt ihr Versandprotokoll.
- **Zahlungserinnerungen:** automatisch ab Fälligkeit, nur für versendete, offene und nicht stornierte Rechnungen; höchstens drei, frühestens alle 14 Tage. Betreff und Text beider Mails sind Vorlagen mit den Platzhaltern `{nummer}`, `{kunde}`, `{betrag}`, `{faellig}` und `{firma}`.
- **Papierkorb:** gelöschte Kunden, Katalogeinträge und Leistungszeiten bleiben 30 Tage wiederherstellbar und werden danach automatisch entfernt. Belege werden nie gelöscht.
- **Firmendaten-Prüfung:** Übersicht und Unternehmensseite zeigen fehlende Pflichtangaben und Empfehlungen (Steuernummer-Plausibilität, IBAN, E-Mail, Telefon). USt-IdNr., BIC und IBAN werden beim Speichern geprüft.
- **Persistenz:** SQLite, Transaktionen, technisches Änderungsprotokoll und Docker-Volume. Fiktive Beispieldaten werden beim ersten Start einmalig angelegt.

## Start mit Docker

```bash
git clone https://github.com/ITspLiX/erp.git
cd erp
docker compose up --build
```

Öffnen: **http://localhost:8080**. Der Container läuft als Benutzer `node`; der veröffentlichte Port ist an `127.0.0.1` gebunden. `docker compose down` stoppt die Umgebung, das benannte Volume `erp-data` bleibt erhalten. Kein `down -v` verwenden, wenn Daten erhalten bleiben sollen.

## Start ohne Docker

Voraussetzung: Node.js **24.15 oder neuer innerhalb der 24.x-Reihe** mit integriertem `node:sqlite`.

```bash
npm start
```

Keine Installation von Abhängigkeiten nötig. Den E-Mail-Versand richtest du über Umgebungsvariablen ein (siehe [Rechnungsversand einrichten](#rechnungsversand-einrichten)). Datenbank: `data/erp.sqlite`, aus Git ausgeschlossen. Für einen leeren Arbeitsbereich beim ersten Start `DEMO_DATA=0` in der Prozessumgebung setzen. Es gibt keine automatische Datenrücksetzung.

## Rechnungsversand einrichten

Kontor speichert keine Zugangsdaten. Der Versand wird ausschließlich über Umgebungsvariablen eingerichtet:

| Variable | Bedeutung |
|---|---|
| `SMTP_HOST` | Mailserver, z. B. der SMTP-Server deines Postfachs |
| `SMTP_PORT` | `587` (STARTTLS, Standard) oder `465` (TLS) |
| `SMTP_USER`, `SMTP_PASS` | Anmeldedaten des Postfachs |
| `SMTP_FROM` | Absenderadresse |
| `SMTP_FROM_NAME` | optionaler Absendername |

Die Verbindung ist immer verschlüsselt. Bietet der Server kein TLS an, bricht Kontor ab. Unverschlüsselt geht es nur gegen einen lokalen Testserver (`SMTP_HOST=localhost` und `SMTP_ALLOW_PLAIN=1`). Ohne `SMTP_HOST` und `SMTP_FROM` bleibt der Versand aus; PDF und E-Rechnung lassen sich trotzdem herunterladen. Mit Docker Compose die Variablen über eine nicht eingecheckte `.env`-Datei oder die Shell setzen, nie in `compose.yaml`.

Der Hintergrunddienst läuft jede Minute: Er sendet die Warteschlange, reiht fällige Erinnerungen ein und leert abgelaufene Einträge im Papierkorb.

## Arbeitsablauf

1. Unter **Unternehmen** die fiktiven Firmendaten ansehen und bei Bedarf anpassen.
2. Unter **Kunden** eine **Kundenakte** öffnen. Von dort ein Angebot oder einen Auftrag erstellen oder eine Tätigkeit erfassen; der Kunde ist vorausgewählt.
3. Ungebuchte Zeiten eines Kunden auswählen und in einen Auftrag übernehmen.
4. Im Auftrag **Rechnung erstellen** wählen, Leistungszeitraum prüfen und den Musterbeleg ausstellen.
5. In der Rechnung **Per E-Mail senden** wählen oder PDF und E-Rechnung herunterladen.
6. Zahlung erfassen oder eine fehlerhafte Zahlung durch Gegenbuchung korrigieren. Storno ist nur ohne verbleibende Zahlungsbuchung möglich; echte Erstattungen werden nicht unterstützt.
7. Unter **Buchhaltung & Export** einen Zeitraum wählen und die Übergabe vorbereiten. DATEV benötigt Berater-/Mandantennummer sowie abgestimmte Konten.

Unter **Rechnungen** Kunden- und Zahlungsstatusfilter kombinieren. Die Summen beziehen sich auf die angezeigte Auswahl; stornierte Belege zählen nicht mit. „Überfällig“ bedeutet hier ausschließlich: ein Restbetrag ist offen und das gespeicherte Fälligkeitsdatum liegt vor dem heutigen Berliner Datum. Das ersetzt keine rechtliche Verzugsprüfung. Über die Kundenakte lassen sich ungebuchte Zeiten desselben Kunden direkt auswählen und in einen Auftrag übernehmen.

Eine Rechnungsstornierung storniert den Beleg, nicht den Auftrag oder das Lager. Ein offener Auftrag kann anschließend separat storniert werden. Abgeschlossene Aufträge werden nicht wieder geöffnet. Angebote reservieren keinen Bestand. Historische Preise bleiben bei Katalogänderungen erhalten.

Die Art eines Katalogeintrags mit vorhandenem Bestand oder Verwendung in Angeboten, Aufträgen oder Zeiten ist gegen nachträglichen Wechsel zwischen Ware und Dienstleistung geschützt. Dafür einen neuen Eintrag anlegen; Preisänderungen bleiben weiterhin möglich.

## Schnittstellen und Grenzen

Kontor ist eine **lokal betriebene ERP-Anwendung im Entwicklungsstand**. Die mitgelieferten Beispieldaten sind fiktiv. Keine Authentifizierung oder Mehrbenutzerverwaltung; nicht öffentlich betreiben. Keine Zusage zu GoBD- oder steuerrechtlicher Konformität. Die technische Unveränderlichkeit von Belegen ersetzt kein vollständiges Archivierungs- und Berechtigungskonzept.

DATEV ist ein implementierter Dateiexport, kein getesteter DATEV-Import und keine zertifizierte Cloudanbindung. Nur Ausgangsbelege und Stornos; keine Zahlungs-, Eingangs- oder Vorsteuerbuchungen. Die USt-Übersicht nach Belegdatum ist keine vollständige USt-Voranmeldung. **Keine direkte ELSTER-/ERiC-Übermittlung.** Druck/PDF ist **keine strukturierte E-Rechnung nach EN 16931**; XRechnung/ZUGFeRD fehlen. Geschäftsvorgänge mit Auslandsbezug, Reverse Charge und automatische Kleinunternehmer-Prüfung sind nicht enthalten.

Details, Konfiguration und offizielle Quellen: [Buchhaltungsschnittstellen](docs/integrations.md). Technische Endpunkte: [API](docs/API.md).

## Bestehende Daten aktualisieren

Vor dem Upgrade die App stoppen und die SQLite-Datenbank beziehungsweise das Docker-Volume vollständig sichern. Eine Kopie separat auf Wiederherstellbarkeit prüfen. Beim Start migriert Version 2 eine V1-Datenbank in einer Transaktion. Bestände und historische Auftragssummen bleiben erhalten. Für alte Aufträge werden keine Steuerdaten erfunden; diese sind deshalb nicht fakturierbar. Ein Downgrade auf V1 ist nur mit dem vorherigen Backup sinnvoll. Version 3 ergänzt beim Start Papierkorb-Spalten und die Versandwarteschlange; vorhandene Daten bleiben unverändert. Eine Datenbank aus Version 3 lässt sich von Version 2 nicht mehr öffnen.

Für ein Backup die Anwendung sauber stoppen und den vollständigen Datenordner sichern. Einen laufenden SQLite-Stand nicht durch Kopieren einer einzelnen Datei sichern. Der JSON-Export ist eine Datenausgabe und besitzt derzeit keinen Wiederherstellungsimport.

## Entwicklung und Tests

```bash
npm test
```

35 automatisierte Tests prüfen HTTP-Routen, Eingabegrenzen und Origin-Schutz, persistente Speicherung, Transaktions-Rollback, Lagerkonkurrenz, historische Preise, USt-Rundung, exakte Minuten, Angebotsübernahme, Rechnungs-Snapshots, Zahlungen/Korrekturen, Stornos, HTML-Escaping, EXTF-Feldstruktur/Zeichensatz und V1-Migration. Zusätzliche Prüfungen decken kombinierte Rechnungsfilter, Kundenakten trotz umbenannter Kunden, ungebuchte Zeitensummen und den Schutz verwendeter Artikelarten ab. Für Version 3 kommen Firmendaten-Prüfung, E-Rechnung (Struktur, Beträge, Escaping, Steuerbefreiung), PDF-Aufbau mit Byte-genauer xref-Tabelle, SMTP-Versand gegen einen lokalen Testserver, Warteschlange mit Wiederholungen, Erinnerungsregeln, Papierkorb und die Migration von Version 2 dazu.

Geprüft mit Node.js 24.21.0. Docker-Ausführung und visuelle Browserprüfung wurden in dieser Umgebung nicht durchgeführt. Ein echter DATEV-Import oder eine ELSTER-Übermittlung ist nicht Bestandteil der Tests. Die E-Rechnung wurde nicht mit dem offiziellen KoSIT-Validator geprüft, und STARTTLS wurde nicht gegen einen echten Mailserver getestet.

```text
public/             Oberfläche und gemeinsame Cent-Berechnung
src/server.mjs      HTTP-Routen und Sicherheitsgrenzen
src/store.mjs       Geschäftsregeln und Transaktionen
src/schema.mjs      Schema und V1-Migration
src/exports.mjs     DATEV-, CSV- und Steuerübersicht
src/documents.mjs   Druckansichten aus Beleg-Snapshots
src/einvoice.mjs    E-Rechnung (CII-XML nach EN 16931)
src/pdf.mjs         PDF-Writer für Rechnung und Erinnerung
src/smtp.mjs        SMTP-Client mit TLS/STARTTLS
src/dispatch.mjs    Versandwarteschlange und Zahlungserinnerungen
src/company.mjs     Firmendaten-Prüfung
docs/               API und Schnittstellenumfang
test/               HTTP- und Fachlogiktests
Dockerfile          Node-Container ohne Root-Benutzer
compose.yaml        Lokale Portbindung und persistentes Volume
```

Beträge werden in ganzen Cent gespeichert, Zeiten als rationale Minuten statt gerundeter Dezimalstunden. SQL-Eingaben verwenden gebundene Parameter. Rechnungen, Stornos, Zahlungen und Protokolleinträge sind gegen UPDATE/DELETE abgesichert. Große Datenmengen würden Pagination benötigen.

## Lizenz

MIT © 2026 Christian Scherer. Siehe [LICENSE](LICENSE).
