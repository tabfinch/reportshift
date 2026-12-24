# Changes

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
