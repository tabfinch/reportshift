# ReportShift: scheduled PDF reports from Grafana OSS

Grafana's own scheduled reports are part of Grafana Enterprise and Grafana Cloud. ReportShift adds them to the open-source
edition: it e-mails a dashboard as a PDF every day, week or month, through your own mail server.

- **One container next to your Grafana.** No Grafana plugin, no image renderer, no cloud service. It needs a read-only token.
- **One PDF per client, site or team** from a single dashboard whose queries all use the variable for it: one report for each
  value, each to its own recipients.
- **The whole dashboard**: a cover, every panel in its own layout with collapsed rows, repeated panels and Grafana 13's tabs,
  and the tables that do not fit in their panels in full, up to 5,000 rows each. Tables also as an Excel workbook or CSV
  files.
- **Free for one scheduled PDF report**, with no time limit. [Pro](#free-and-pro) sends as many as you need.

Works with Grafana OSS 11.3 and newer, tested on 11.6, 12.4 and 13.4. The image runs on amd64 and arm64.

![The second page of a monthly report: availability, requests, response time and open incidents on top, a graph of requests per minute, response times by service, and the month's incidents](docs/report.webp)

One page of a client's monthly report, from a sample with invented companies.
[See the whole report (PDF)](https://tabfinch.com/files/reportshift/sample-report.pdf).

## Start

```sh
docker run -d --name reportshift --restart unless-stopped \
  -p 8686:8686 -e TZ=Europe/London -v reportshift-data:/data \
  --add-host=host.docker.internal:host-gateway \
  ghcr.io/tabfinch/reportshift:1
```

or `docker compose up -d` with the [docker-compose.yml](docker-compose.yml) in this repository. Then:

1. Open `http://<host>:8686` and choose the administrator password.
2. In Grafana, go to **Administration → Users and access → Service accounts**, add a service account with the
   **Viewer** role and create a token for it. In ReportShift's **Settings → Grafana**, paste the token and enter
   Grafana's address as the container sees it:

   | Where Grafana runs | Address |
   |---|---|
   | in the same Compose project or Docker network | its service name, `http://grafana:3000` |
   | on the same machine, outside Docker | `http://host.docker.internal:3000` |
   | anywhere else | the address you open it at |

   `localhost` does not work: inside a container it is the container itself. If Grafana's certificate comes from your own
   company, tick **Accept a self-signed certificate**.
3. Create a report: choose the dashboard and press **Preview PDF**, which shows exactly what will be sent and needs no mail
   server. Then set the dashboard's variables, the period (for example *previous month*), the recipients and when it goes out.
4. In **Settings → Mail**, enter your SMTP server and the address reports come from, and send a test.

### Ready examples

- [examples/sla-dashboard](examples/sla-dashboard): try everything on your computer with made-up data. One
  `docker compose up -d` starts Prometheus, Grafana with a printable monthly availability dashboard, ReportShift and a mailbox
  that catches every e-mail. The dashboard also works with your own Prometheus.
- [examples/kubernetes](examples/kubernetes): a manifest with the volume, the Deployment and the Service, without root and
  with a read-only file system.

## Compared with other ways to get a Grafana PDF report

| | ReportShift | Image renderer, curl and cron | Dashboard Reporter plugin | Grafana Enterprise or Cloud |
|---|---|---|---|---|
| E-mail on a schedule | yes, set up in a window | your script | your script; the plugin only makes the PDF | yes |
| One PDF per client | from a variable, each to its own recipients (Pro) | a loop over a list you keep | one request per client | one report per client |
| Table rows beyond the panel | up to 5,000 per table in the PDF; all in Excel or CSV (Pro) | no | the data of chosen tables | CSV attachment; in the PDF in public preview |
| Panels cut by page breaks | no | yes | no | not tested |
| When a report fails | tries again, then e-mails the alert address you set | cron mails the error, if the server can send mail | cron mails the error, if the server can send mail | not tested |
| You run | one container | the renderer and two scripts | the renderer, Chromium, an unsigned plugin and a script | an Enterprise licence, or Cloud |
| Price | 1 report free; Pro $49 a month | free | free | Enterprise: custom, from $25,000 a year; Cloud Pro: from $19 a month plus usage |

The first three ran on Grafana OSS 11.6.16, 12.4.17 and 13.4.0 on 24 December 2026; the last column is from Grafana's
[documentation](https://grafana.com/docs/grafana/latest/visualizations/dashboards/create-reports/) and
[pricing page](https://grafana.com/pricing/) that day. The pricing page does not mention reports; Grafana's blog has counted
them among the features of Cloud Pro. If you like scripts and need one report, take the free way:
[Email a Grafana dashboard as a PDF on a schedule](https://tabfinch.com/grafana-email-dashboard-pdf-schedule.html) has the
complete script.

**Coming from grafana-reporter?** Its last release is from 2019. It still runs on Grafana 11, 12 and 13, with a separate image
renderer, but leaves out collapsed rows, all but one copy of a repeated panel and the table rows that do not fit.
[What we found when we ran it](https://tabfinch.com/grafana-reporter-alternative.html).

## Questions

**Does Grafana OSS need a plugin or the image renderer for this?** No. ReportShift opens your dashboards in its own Chromium,
the way a person does.

**Where does our data go?** Nowhere but your mail server. No telemetry, no account, no cloud service in between. Only a Pro
key is checked, once a day, with Polar, which sells it.

**Is it open source?** No. It is commercial software with a free plan, and its source is here for you to read before you let it
into your network. What you may do with it is in [LICENSE.md](LICENSE.md).

**Can we see Pro before paying?** Yes. On the free plan you can set up a report split by client and open each client's PDF with
**Preview PDF**. **Send test to me** sends such a report to you as Pro would, Excel and CSV files included, for the first three
clients. Pro is needed to send it to your clients and on a schedule.

**Can a client see another client's numbers?** Not through the variable: each PDF is printed with only that client's value. But
a panel whose query ignores the variable shows everybody the same, as in Grafana, and ReportShift does not read your queries.
[A short script finds such panels](https://tabfinch.com/grafana-reports-per-client.html#check).

**Which data sources work?** Whatever your dashboards show. ReportShift prints the finished panels and never talks to a data
source itself. Our tests use Prometheus and Grafana's built-in test data.

**A monthly SLA or availability report from Prometheus?** There is a
[ready dashboard](examples/sla-dashboard) for it.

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
| `GRAFANA_ALLOW_INVALID_CERT`, `SMTP_ALLOW_INVALID_CERT` | `true` accepts a certificate that no public authority signed |
| `ADMIN_PASSWORD` | The window's password, instead of choosing one in the window |
| `REPORTSHIFT_LICENSE_KEY` | Pro licence key |
| `TZ` | The time zone new reports start in |
| `GRAFANA_TOKEN_FILE`, `SMTP_PASSWORD_FILE`, `ADMIN_PASSWORD_FILE`, `REPORTSHIFT_LICENSE_KEY_FILE` | A file that holds the secret, such as a Docker secret in `/run/secrets` |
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
CSV or Excel files does not take its place. A test goes only to the person testing, so it works for every report on the free
plan: with its CSV or Excel files, and for the first three values of a split.

Pro is a monthly or yearly subscription from https://tabfinch.com/reportshift.html, sold by Polar, which handles
the payment, the invoice for your company and the tax. Cancel any time in Polar; the key then stops at the end of the paid period.
One key is for one installation, that is one running container with its data folder, plus one test installation.
Enter it in **Settings → Licence**. The key is
checked with Polar once a day; if Polar cannot be reached, Pro keeps working for 14 days, and from the third day the
alert address gets a daily e-mail about it.

## Troubleshooting

- **"Cannot reach Grafana"**: the address must work from inside the container, see [Start](#start). Include the sub-path if
  Grafana is served under one (`root_url`). A Grafana on the same machine must also listen on more than `127.0.0.1`, and the
  machine's firewall must let Docker's networks reach its port.
- **Panels show "No data" in the PDF but not in the browser**: the service account may lack permission on that
  folder or data source. Open the dashboard while signed in as a Viewer to compare.
- **Mail is not delivered**: use **Send a test** in Settings → Mail; the error from the server is shown there.
  Self-signed certificates on internal mail servers can be allowed there.
- **A run failed**: the History page shows each delivery and its error. Set an alert address in Settings →
  Defaults to be told by e-mail. That e-mail goes through the same mail server, so if the server itself is down, only the
  History page shows it.

## Support

support@tabfinch.com · Guides: [PDF reports in Grafana OSS](https://tabfinch.com/grafana-oss-pdf-reports.html),
[one report per client](https://tabfinch.com/grafana-reports-per-client.html),
[tables to CSV or Excel](https://tabfinch.com/grafana-table-export-csv-excel.html),
[Kubernetes](https://tabfinch.com/grafana-reports-kubernetes.html)

ReportShift is not affiliated with or endorsed by Grafana Labs. Grafana is a trademark of Grafana Labs.
