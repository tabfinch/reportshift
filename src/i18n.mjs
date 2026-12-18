// Words that appear in the PDF and the e-mail, in the report's language. The window itself is in English.
export const LANGUAGES = {
  'en-US': 'English (US)',
  'en-GB': 'English (UK)',
  'de-DE': 'Deutsch',
  'fr-FR': 'Français',
  'es-ES': 'Español',
  'pl-PL': 'Polski',
};

const EN = {
  period: 'Period',
  preparedFor: 'Prepared for',
  dashboard: 'Dashboard',
  filters: 'Filters',
  timeZone: 'Time zone',
  generated: 'Generated',
  contents: 'Contents',
  overview: 'Overview',
  page: 'Page {n} of {total}',
  madeWith: 'Made with ReportShift',
  all: 'All',
  greeting: 'Hello,',
  attached: 'Attached is {report} for {period}.',
  files: 'Files',
  signature: 'This report was sent automatically.',
  tableData: 'Table data',
  continued: 'continued',
  firstRows: 'first {shown} of {total} rows',
};

const STRINGS = {
  'en-US': EN,
  'en-GB': EN,
  'de-DE': {
    period: 'Zeitraum', preparedFor: 'Erstellt für', dashboard: 'Dashboard', filters: 'Filter', timeZone: 'Zeitzone',
    generated: 'Erstellt am', contents: 'Inhalt', overview: 'Übersicht', page: 'Seite {n} von {total}',
    madeWith: 'Erstellt mit ReportShift', all: 'Alle', greeting: 'Guten Tag,', attached: 'im Anhang finden Sie {report} für {period}.',
    files: 'Dateien', signature: 'Dieser Bericht wurde automatisch versendet.',
    tableData: 'Tabellendaten', continued: 'Fortsetzung', firstRows: 'die ersten {shown} von {total} Zeilen',
  },
  'fr-FR': {
    period: 'Période', preparedFor: 'Préparé pour', dashboard: 'Tableau de bord', filters: 'Filtres', timeZone: 'Fuseau horaire',
    generated: 'Généré le', contents: 'Sommaire', overview: 'Vue d’ensemble', page: 'Page {n} sur {total}',
    madeWith: 'Réalisé avec ReportShift', all: 'Tous', greeting: 'Bonjour,', attached: 'veuillez trouver ci-joint {report} pour {period}.',
    files: 'Fichiers', signature: 'Ce rapport a été envoyé automatiquement.',
    tableData: 'Données des tableaux', continued: 'suite', firstRows: '{shown} premières lignes sur {total}',
  },
  'es-ES': {
    period: 'Periodo', preparedFor: 'Preparado para', dashboard: 'Panel', filters: 'Filtros', timeZone: 'Zona horaria',
    generated: 'Generado', contents: 'Contenido', overview: 'Resumen', page: 'Página {n} de {total}',
    madeWith: 'Hecho con ReportShift', all: 'Todos', greeting: 'Hola:', attached: 'adjuntamos {report} del periodo {period}.',
    files: 'Archivos', signature: 'Este informe se envió automáticamente.',
    tableData: 'Datos de las tablas', continued: 'continuación', firstRows: 'primeras {shown} de {total} filas',
  },
  'pl-PL': {
    period: 'Okres', preparedFor: 'Przygotowano dla', dashboard: 'Pulpit', filters: 'Filtry', timeZone: 'Strefa czasowa',
    generated: 'Wygenerowano', contents: 'Spis treści', overview: 'Przegląd', page: 'Strona {n} z {total}',
    madeWith: 'Wykonano w ReportShift', all: 'Wszystkie', greeting: 'Dzień dobry,', attached: 'w załączniku przesyłamy {report} za okres {period}.',
    files: 'Pliki', signature: 'Ten raport został wysłany automatycznie.',
    tableData: 'Dane z tabel', continued: 'ciąg dalszy', firstRows: 'pierwsze {shown} z {total} wierszy',
  },
};

export function strings(lang) {
  return STRINGS[lang] || EN;
}

export function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
}
