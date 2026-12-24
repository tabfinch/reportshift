#!/bin/sh
# Writes 70 days of made-up probe results, in the OpenMetrics format, for trying the availability dashboard: seven web
# addresses of three invented clients, checked every two minutes, with a few outages in each month.
#
#   sh demo-data.sh > demo.om
#   promtool tsdb create-blocks-from --max-block-duration=486h openmetrics demo.om ./data
#
# then start Prometheus on ./data with a retention longer than 70 days. (Without --max-block-duration promtool writes a
# block for every two hours, which takes minutes instead of seconds.)
#
# The metrics and labels are the ones Prometheus stores for the blackbox exporter, plus a "client" label as you would set
# it under static_configs.
now=$(date +%s)
awk -v now="$now" '
function noise(a, b,   x) { x = sin(a * 12.9898 + b * 78.233) * 43758.5453; return x - int(x) < 0 ? x - int(x) + 1 : x - int(x) }
# Day of the outage counted from today, its start in minutes after midnight UTC and its length in minutes.
function outage(t, day, start, minutes) { n[t]++; at[t, n[t]] = today - day * 86400 + start * 60; till[t, n[t]] = at[t, n[t]] + minutes * 60 }
function down(t, s,   i) { for (i = 1; i <= n[t]; i++) if (s >= at[t, i] && s < till[t, i]) return 1; return 0 }
function labels(t) { return "{job=\"blackbox\",client=\"" client[t] "\",instance=\"" url[t] "\"}" }
BEGIN {
  count = split("Halden & Moss|https://www.halden-moss.example|0.21;Halden & Moss|https://shop.halden-moss.example|0.38;Halden & Moss|https://api.halden-moss.example/health|0.09;Oakline Dental|https://www.oakline-dental.example|0.24;Oakline Dental|https://booking.oakline-dental.example|0.46;Brightwater Logistics|https://www.brightwater.example|0.19;Brightwater Logistics|https://track.brightwater.example|0.31", list, ";")
  for (t = 1; t <= count; t++) { split(list[t], part, "|"); client[t] = part[1]; url[t] = part[2]; speed[t] = part[3] }
  today = int(now / 86400) * 86400
  outage(2, 6, 552, 14);  outage(2, 23, 871, 46); outage(2, 41, 130, 22); outage(2, 58, 700, 8)
  outage(3, 12, 1015, 6); outage(3, 47, 340, 10)
  outage(5, 9, 497, 74);  outage(5, 10, 505, 18); outage(5, 34, 610, 96); outage(5, 52, 942, 12)
  outage(1, 30, 200, 4);  outage(4, 27, 66, 12);  outage(7, 17, 1201, 28); outage(7, 44, 415, 16)
  from = today - 70 * 86400
  print "# TYPE probe_success gauge"
  for (t = 1; t <= count; t++) for (s = from; s <= now; s += 120) print "probe_success" labels(t), 1 - down(t, s), s
  print "# TYPE probe_duration_seconds gauge"
  for (t = 1; t <= count; t++) for (s = from; s <= now; s += 240) {
    # Slower in working hours, a little uneven, and the full timeout of five seconds during an outage.
    busy = sin((s % 86400 - 21600) / 86400 * 6.28318)
    v = down(t, s) ? 5 : speed[t] * (1 + 0.22 * (busy > 0 ? busy : 0) + 0.3 * noise(s / 240 % 9973, t))
    printf "probe_duration_seconds%s %.4f %d\n", labels(t), v, s
  }
  print "# TYPE probe_ssl_earliest_cert_expiry gauge"
  # Certificates of 90 days, renewed 30 days before they run out.
  for (t = 1; t <= count; t++) for (s = from; s <= now; s += 240) {
    shift = t * 7 * 86400
    print "probe_ssl_earliest_cert_expiry" labels(t), int((s + shift) / 5184000) * 5184000 - shift + 90 * 86400, s
  }
  print "# EOF"
}'
