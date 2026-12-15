# Änderungen

## 3.0.1

- DATEV-Export: Leistungsdatum und Fälligkeit stehen im Buchungsteil jetzt als TTMMJJJJ, wie es das DATEV-Format verlangt. Bisher wurde JJJJMMTT geschrieben, und DATEV hätte die Werte beim Import abgelehnt oder falsch gelesen. Die Datumsangaben im Kopf bleiben JJJJMMTT.

## 3.0.0

- E-Rechnung nach EN 16931 (UN/CEFACT CII) für jede ausgestellte Rechnung, erzeugt aus dem unveränderlichen Beleg-Snapshot. Ohne Firmenname, Anschrift und Steuernummer oder USt-IdNr. wird keine E-Rechnung erzeugt.
- Rechnung und Zahlungserinnerung als PDF-Datei über einen eigenen PDF-Writer.
- Rechnungsversand per E-Mail mit PDF und XML im Anhang: Warteschlange, bis zu fünf Versuche mit wachsendem Abstand, Versandprotokoll je Rechnung. SMTP nur verschlüsselt, Zugangsdaten nur über Umgebungsvariablen.
- Automatische Zahlungserinnerungen ab Fälligkeit, höchstens drei und frühestens alle 14 Tage. Mailvorlagen mit Platzhaltern.
- Papierkorb für Kunden, Katalogeinträge und Leistungszeiten: 30 Tage wiederherstellbar, danach automatische Bereinigung.
- Firmendaten-Prüfung mit fehlenden Pflichtangaben und Empfehlungen in Übersicht und Unternehmensseite.
- Schema-Version 3 mit automatischer Migration. 35 bestandene Tests. Weiterhin keine Abhängigkeiten.

## 2.1.0

- Kundenakte mit Stammdaten, Angeboten, Aufträgen, Rechnungen und ungebuchten Zeiten.
- Neue Angebote, Aufträge und Leistungszeiten aus der Akte mit vorausgewähltem Kunden.
- Ausgewählte Zeiten direkt aus der Kundenakte einmalig in einen Auftrag übernehmen.
- Rechnungen nach Kunde, Zahlungsstatus und Suchtext filtern; Summen der aktuellen Auswahl, sortiert nach Fälligkeit.
- Direkter Einstieg vom Dashboard in überfällige Rechnungen.
- Schutz vor Änderung der Artikelart bei Bestand oder vorhandener Verwendung, damit Lager-Rückbuchungen konsistent bleiben.
- 24 bestandene Tests. Keine Schemaänderung gegenüber Version 2.0 und keine neue Abhängigkeit.

## 2.0.0

- Deutsche IT-Service-Abläufe mit Angeboten, exakten Leistungsminuten, Rechnungen und Zahlungsbuchungen.
- Cent-basierte Umsatzsteuer, Kleinunternehmerregelung, Preis- und Rechnungs-Snapshots.
- DATEV-/CSV-Ausgaben, Umsatzsteuerübersicht und Druckansichten.
- Transaktionale Migration aus Version 1 ohne nachträglich geschätzte historische Steuerdaten.
