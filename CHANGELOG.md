# Changes

## 1.1.0

- **Grafana with a certificate of your own**: a Grafana whose HTTPS certificate no public authority signed could not be
  connected at all. Now **Settings → Grafana** can accept it, as the mail settings could before.
- **See Pro before you buy it**: on the free plan **Send test to me** now sends any report to you the way Pro would, with its
  Excel or CSV files, and for the first three values of a report split by a variable.
- The first PDF comes before the mail settings: **Preview PDF** never needed a mail server, and the first steps now say so.
- Clearer answers when something does not connect: `localhost` inside a container, http and https mixed up, a name that
  is not found, a mail server without STARTTLS. Each says what to change.
- A report that the free plan does not send no longer shows a next run.
- Secrets can come from files: `GRAFANA_TOKEN_FILE`, `SMTP_PASSWORD_FILE`, `ADMIN_PASSWORD_FILE` and
  `REPORTSHIFT_LICENSE_KEY_FILE`.
- The example with made-up data connects itself: choose a password and create a report.

## 1.0.2

- **CSV files**: a text that begins with `=`, `+` or `-`, such as a ticket titled `=HYPERLINK(…)`, could become a formula or
  an error when Excel opened the file. Such texts, and those with `@`, now have an apostrophe in front and stay texts.
  Numbers and Excel workbooks were never affected.

## 1.0.1

Fixed, all found by testing 1.0.0 on more dashboards:

- **Repeated rows on Grafana 12 and 13**: every copy of the row showed the first copy's panels. Please update if your
  dashboards repeat rows.
- **Tabs on Grafana 13**: every tab is in the report, one after another under its title. Before, only the open tab was.
- **Grafana served from a sub-path** (`https://example.com/grafana`): reports failed although the connection test passed.
- Dashboards with very many panels, and dashboards that refresh themselves faster than their queries answer, no longer
  fail with "did not finish loading within 90 seconds".
- **A new dashboard on Grafana 11**: during its first minute Grafana lists it, but refuses to open it for a token. Reports
  on it failed; now they wait.
- The full tables at the end of the PDF show the panel's units, value mappings, column names and order instead of raw
  values. Tables of thousands of rows are laid out in seconds. The first 5,000 rows are printed, and the title then says
  how many there are.
- A report waits for map tiles and images that arrive late.
- Reports are ready sooner: the sample dashboard takes 6 seconds instead of 17 on our test machine. Panels in a grid that
  fills the screen keep their normal height.

## 1.0.0

First public version.
