# Monthly availability report

A Grafana dashboard that answers "how available were our services last month?" and prints on two A4 pages: availability,
downtime and outages against a target, a line for each service, every day of the month as a coloured square, and response
times. It reads what Prometheus stores for the [blackbox exporter](https://github.com/prometheus/blackbox_exporter)
(`probe_success`), or the `up` metric of any job.

[See it as a PDF](https://tabfinch.com/files/prometheus-sla-report/sample-report.pdf), made by ReportShift from this folder's
made-up data. How the numbers are computed, and what to watch for with real data:
https://tabfinch.com/prometheus-sla-report.html

Tested on Grafana OSS 11.6.16, 12.4.17 and 13.4.0 with Prometheus 3.17.0 and blackbox exporter 0.30.0.

## Use it with your own Prometheus

In Grafana, **Dashboards → New → Import**, and upload `availability-report.json`. Choose the data source at the top.

- Give each target a `client` label under `static_configs` to have a report for each client. Every query of the dashboard
  filters by it, so a client's report shows only their services. Without the label everything still works and the Client
  column stays empty.
- Prometheus keeps 15 days unless told otherwise. Start it with `--storage.tsdb.retention.time=400d`, or the report of last
  month has no data for its first half.

## Try it with made-up data

```sh
docker compose up -d
```

Grafana is at http://localhost:3000 (admin / admin) with the dashboard in the folder list, ReportShift at
http://localhost:8686, and a mailbox that catches every mail at http://localhost:8025. ReportShift is already connected to
both, with a token that can only view dashboards. For a first report:

1. Open ReportShift, choose a password and press **Create a report**.
2. Choose the dashboard **Monthly availability report** and the period *previous month*, and press **Preview PDF**.
3. Enter any address under **To** and press **Send test to me**. The e-mail is in the mailbox within seconds.

To see one report per client, choose **One report per value of a variable** under Recipients. On the free plan a test sends
you the first three.

For real reports, set an alert address in **Settings → Defaults**. A scheduled report that fails is tried again; if it still
cannot be sent, that address gets the reason.

`docker compose down -v` removes everything again. The three clients and their addresses are invented.
