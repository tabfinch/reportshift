# ReportShift

Scheduled PDF, CSV and Excel reports from Grafana OSS dashboards, sent through your own mail server.

ReportShift runs as one container next to your Grafana. It opens a dashboard the way a person sees it, with a
read-only service account token, and e-mails it on a schedule: a PDF with a cover, every panel in the dashboard's
own layout (repeated panels, collapsed rows and Grafana 13's tabs included) and the full data of tables that do not
fit in their panels, plus the table panels as CSV files or one Excel workbook.

One schedule can send **a separate report for each value of a dashboard variable**, each to its own recipients:
one PDF per client, site or team from a single dashboard.

Nothing leaves your network except a daily check of the licence key with Polar (Pro only). No telemetry, no
account, no cloud service in between.

Works with Grafana OSS 11.3 and newer, tested on 11.6, 12.4 and 13.4. The image runs on amd64 and arm64.

![The second page of a monthly report: availability, requests, response time and open incidents on top, a graph of requests per minute, response times by service, and the month's incidents](docs/report.webp)

One page of a client's monthly report, from a sample with invented companies.
[See the whole report (PDF)](https://tabfinch.com/files/reportshift/sample-report.pdf).

## Start

```sh
docker run -d --name reportshift --restart unless-stopped \
  -p 8686:8686 -e TZ=Europe/London -v reportshift-data:/data \
  ghcr.io/tabfinch/reportshift:1
```

or `docker compose up -d` with the [docker-compose.yml](docker-compose.yml) in this repository. Then:

1. Open `http://<host>:8686` and choose the administrator password.
2. In Grafana, go to **Administration → Users and access → Service accounts**, add a service account with the
   **Viewer** role and create a token for it. In ReportShift's **Settings → Grafana**, enter Grafana's address
   as the container sees it (for example `http://grafana:3000` when both run in the same Compose project, not
   `localhost`) and paste the token.
3. In **Settings → Mail**, enter your SMTP server and the address reports come from, and send a test.
4. Create a report: choose the dashboard, its variables, the period (for example *previous month*), the
   recipients and when it goes out. **Preview PDF** shows exactly what will be sent.

## What is in the PDF

- Every panel as Grafana draws it, under the titles of its row and tab. Collapsed rows are opened. The tabs of a
  Grafana 13 dashboard follow one another; a tab that is empty or hidden by the dashboard's own rules is left out.
- The full rows of a table that its panel cuts off, at the end, with the units, texts and order the panel shows. The
  first 5,000 rows of a table are printed. CSV and Excel files hold all rows, with plain numbers to calculate with.
- A report waits until every panel has its data and its pictures, such as map tiles. A panel that shows an error is
  printed as it is, and the History page names it. If the data is not there after 90 seconds, ReportShift tries once
  more before the run counts as failed.

## Settings in the environment

Everything can be set in the window. Values given as environment variables win and are shown there as locked,
which suits configuration management and secrets stores.

| Variable | Meaning |
|---|---|
| `GRAFANA_URL`, `GRAFANA_TOKEN` | Grafana's address as the container sees it, and a Viewer service account token |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY` | Mail server; security is `starttls` (port 587), `tls` (465) or `none` |
| `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Login, if the server needs one, and the sender address |
| `ADMIN_PASSWORD` | The window's password, instead of choosing one in the window |
| `REPORTSHIFT_LICENSE_KEY` | Pro licence key |
| `TZ` | The time zone new reports start in |
| `PORT` | The port inside the container, 8686 by default |
| `HTTPS_PROXY`, `NO_PROXY` | A proxy for the licence check, if the container cannot reach https://api.polar.sh directly; list Grafana and the mail server in `NO_PROXY` |

## Updates

`docker compose pull && docker compose up -d`, or pull `ghcr.io/tabfinch/reportshift:1` and create the container again.
Settings and reports stay in `/data`. What changed is in [CHANGELOG.md](CHANGELOG.md).

## Data and backups

Settings, reports, the run history and your logo are in `/data` (two small JSON files and the logo). Back up that
volume. The files hold the Grafana token and the SMTP password, readable only by the container's user.

## Security

- The window has one administrator password. Put ReportShift behind your reverse proxy with HTTPS if it is
  reachable from outside a trusted network; the session cookie is marked `Secure` when the proxy sends
  `X-Forwarded-Proto: https`.
- The token only needs the Viewer role. ReportShift warns when a token can do more.
- Chromium opens only your Grafana's dashboards, and the token is attached only to requests to Grafana's own address.
  A panel that loads pictures or map tiles from another address loads them as your own browser would, without the token.

## Free and Pro

| | Free | Pro |
|---|---|---|
| Price | free | $49 a month or $490 a year, per installation |
| Scheduled reports | 1 active | as many as you need |
| PDF with cover, contents, logo and colour | ✓ | ✓ |
| CSV files and Excel workbook from table panels | | ✓ |
| A separate report for each value of a variable | | ✓ |
| "Made with ReportShift" in the footer | yes | no |

With more than one report on, the free plan sends the oldest one it can send: a report split by a variable or with
CSV or Excel files does not take its place.

Pro is a monthly or yearly subscription from https://tabfinch.com/reportshift.html, sold by Polar, which handles
the payment, the invoice and the tax. Cancel any time in Polar; the key then stops at the end of the paid period.
One key is for one installation, that is one running container with its data folder, plus one test installation.
Enter it in **Settings → Licence**. The key is
checked with Polar once a day; if Polar cannot be reached, Pro keeps working for 14 days, and from the third day the
alert address gets a daily e-mail about it.

## Troubleshooting

- **"Cannot reach Grafana"**: the address must work from inside the container. Use the Compose service name or
  the host's address, and include the sub-path if Grafana is served under one (`root_url`).
- **Panels show "No data" in the PDF but not in the browser**: the service account may lack permission on that
  folder or data source. Open the dashboard while signed in as a Viewer to compare.
- **Mail is not delivered**: use **Send a test** in Settings → Mail; the error from the server is shown there.
  Self-signed certificates on internal mail servers can be allowed there.
- **A run failed**: the History page shows each delivery and its error. Set an alert address in Settings →
  Defaults to be told by e-mail.

## Support

support@tabfinch.com · Guide: https://tabfinch.com/grafana-oss-pdf-reports.html

ReportShift is not affiliated with or endorsed by Grafana Labs. Grafana is a trademark of Grafana Labs.
