# ReportShift in Kubernetes

```sh
kubectl -n monitoring apply -f https://raw.githubusercontent.com/tabfinch/reportshift/main/examples/kubernetes/reportshift.yaml
kubectl -n monitoring port-forward service/reportshift 8686
```

Then open http://localhost:8686, choose a password, and paste a Grafana service account token with the Viewer role.

- **Grafana's address** is set to `http://grafana`, the Service of Grafana's Helm chart in the same namespace. Change
  `GRAFANA_URL` in the file if yours has another name, namespace or port, for example `http://kube-prometheus-stack-grafana`.
- **One copy only.** The schedule runs inside the container, so `replicas` stays at 1.
- **Passwords** can come from a Secret named `reportshift` instead of the window; the top of the file shows how.
- **Permissions:** it runs as user 10001 with a read-only file system, no capabilities and no Kubernetes API token.
- **Failures:** a scheduled report that fails is tried again; if it still cannot be sent, the alert address from
  **Settings → Defaults** gets the reason. The pod stays healthy, so an alert on the pod does not show it.
- **Memory:** a report opens the dashboard in Chromium. Our sample of 13 panels peaked at about 500 MB.
- **From outside the cluster:** put it behind your Ingress with HTTPS, or keep using `port-forward`; the reports go out by
  mail either way.

Tested on Kubernetes 1.37 with Grafana 13.4.1 from the
[grafana-community Helm chart](https://github.com/grafana-community/helm-charts).
