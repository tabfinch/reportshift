# Examples

| Folder | What it is |
|---|---|
| [sla-dashboard](sla-dashboard) | A monthly availability (SLA) dashboard for Prometheus, laid out for printing, with 70 days of made-up data. `docker compose up -d` starts it with Grafana, ReportShift and a test mailbox. |
| [kubernetes](kubernetes) | ReportShift in Kubernetes: one file with the volume, the Deployment and the Service. |

For a plain container beside a Grafana you already have, use the [docker-compose.yml](../docker-compose.yml) in the root of this repository.
