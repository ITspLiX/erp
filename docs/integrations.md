# Buchhaltungsschnittstellen

Kontor ist eine lokale ERP-Anwendung im Entwicklungsstand für deutsche IT-Dienstleister mit Geschäftsvorgängen im Inland. Alle Belege sind als Muster gekennzeichnet. Die folgenden Funktionen sind Datenexporte; es werden keine Daten an Finanzamt, DATEV oder andere Dienste übertragen.

## DATEV-EXTF

Unter **Unternehmen** Beraternummer, Mandantennummer, SKR03 oder SKR04 und Erlöskonten hinterlegen. Standardvorschläge sind 8400/8300 bzw. 4400/4300 für 19/7 Prozent. Eine Kontenzuordnung muss mit der Steuerberatung geprüft werden. Für steuerfreie Umsätze wird bewusst kein Konto vorgegeben. Debitorenkonten stehen im Kundenstamm; ohne manuelle Zuordnung wird 10000 + Kunden-ID verwendet.

Unter **Buchhaltung & Export** einen Zeitraum innerhalb eines Kalenderjahres auswählen und Exporte vorbereiten. Der DATEV-Download erzeugt einen EXTF-Buchungsstapel (Version 700, Kategorie 21, Formatversion 13) mit 31 Kopffeldern und 125 Buchungsfeldern, Semikolon, CRLF und Windows-1252. Nicht darstellbare Zeichen werden mit einer verständlichen Fehlermeldung abgelehnt.

Enthalten sind ausschließlich Ausgangsrechnungen und vollständige Stornobelege nach Belegdatum, jeweils aufgeteilt nach Umsatzsteuersatz. Soll/Haben kehrt sich beim Storno um. Die Kontierung setzt passende Automatikkonten voraus. Der Export enthält keine Zahlungsbuchungen, Bankumsätze, Eingangsrechnungen, Vorsteuer, Anlagen oder Lohnbuchungen. Festschreibung steht auf 0. Derselbe Zeitraum kann wiederholt exportiert werden; Dubletten beim Import selbst vermeiden.

Die Struktur wird automatisiert geprüft. **Ein Import in DATEV wurde nicht durchgeführt.** Vor Verwendung mit der Steuerberatung in einem Testbestand prüfen. Keine zertifizierte DATEV-Anbindung und keine DATEV-Cloudverbindung.

Offizielle Spezifikation: [DATEV-Format](https://developer.datev.de/de/file-formats/details/datev-format). Die Feldnamen in `src/datev-fields.json` folgen dieser Spezifikation.

## Finanzamt / ELSTER

Die USt-Übersicht summiert Netto-, Steuer- und Bruttobeträge der Ausgangsbelege nach Belegdatum. Sie ist **keine vollständige Umsatzsteuer-Voranmeldung**. Vorsteuer und Besonderheiten der Ist-Versteuerung werden nicht berücksichtigt. Es gibt keine automatische Zuordnung zu ELSTER-Kennzahlen und keinen Übermittlungsendpunkt.

Eine spätere ERiC-Anbindung benötigt einen eigenen Implementierungs- und Prüfprozess sowie unter anderem Entwicklerregistrierung, passende ERiC-Komponenten und Zertifikate. In dieser Anwendung werden keine ELSTER-Zertifikate oder Passwörter gespeichert.

Offizielle Informationen: [ELSTER für Softwareentwickler](https://www.elster.de/elsterweb/infoseite/entwickler), [Mein ELSTER](https://www.elster.de/eportal/).

## Weitere Exporte und Belege

- Ausgangsbelege CSV: einzelne Steuergruppen pro Beleg mit Netto/USt/Brutto und negativem Storno.
- Umsatzsteuer CSV: Übersicht für den gewählten Zeitraum mit ausdrücklichem Umfangshinweis.
- JSON: vollständiger aktueller Stand einschließlich Rechnungs-Snapshots und Zahlungen, unabhängig vom Datumsfilter. Kein automatischer Import oder Backup-Restore implementiert.
- Druckansichten für Angebot, Rechnung, Storno und Zahlungserinnerung; PDF zusätzlich direkt als Datei. **E-Rechnung:** UN/CEFACT CII nach EN 16931 (Spezifikationskennung `urn:cen.eu:en16931:2017`) als separate XML-Datei. Kein eingebettetes ZUGFeRD/Factur-X-PDF und keine XRechnung-CIUS (z. B. Leitweg-ID). Nicht mit dem KoSIT-Validator geprüft.

Die allgemeinen CSV-Dateien verwenden UTF-8 mit BOM. Führende Formelzeichen werden für Tabellenprogramme neutralisiert. Exporte enthalten personenbezogene Daten und müssen entsprechend geschützt werden.

Rechtliche Orientierung, keine Konformitätszusage: [§ 14 UStG](https://www.gesetze-im-internet.de/ustg_1980/__14.html), [§ 12 UStG](https://www.gesetze-im-internet.de/ustg_1980/__12.html), [§ 19 UStG](https://www.gesetze-im-internet.de/ustg_1980/__19.html), [BMF: E-Rechnung](https://www.bundesfinanzministerium.de/Content/DE/FAQ/e-rechnung.html).
