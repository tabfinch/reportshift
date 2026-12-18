// Dashboards that the fixture leaves out, made through Grafana's API: what dashboards of servers look like, and the
// layouts of Grafana 13 (tabs, rows inside tabs, auto grids). Every table and title names its region, so a report that
// mixes up the copies of a row or a tab shows it.
const COLOURS = { Frankfurt: [170, 60, 200], Dublin: [20, 130, 200], Virginia: [230, 120, 20] };
const REGIONS = Object.keys(COLOURS);
const TESTDATA = { type: 'grafana-testdata-datasource', uid: 'testdata' };
const ALL = { text: ['All'], value: ['$__all'] };

const walk = alias => ({ refId: 'A', datasource: TESTDATA, scenarioId: 'random_walk', seriesCount: 1, alias, min: 5, max: 95, startValue: 40, spread: 6, noise: 4 });
const TABLE = { refId: 'A', datasource: TESTDATA, scenarioId: 'csv_content' };
const table = (header, prefix) => ({
  ...TABLE,
  csvContent: [header, ...Array.from({ length: 12 }, (_, i) => `$region-${prefix}-${String(i + 1).padStart(2, '0')},$region,${31 + i}`)].join('\n'),
});

async function call(grafana, path, body) {
  const r = await fetch(grafana.url + path, { method: 'POST', headers: { Authorization: grafana.basic, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 400)}`);
}

// A panel in each region's colour, a row for each region, six collapsed rows that make the page longer than ReportShift's largest window, a text panel with
// a picture from the given address, and a dashboard that refreshes itself faster than its slowest query answers. The
// tables have what a saved table panel has: units, mapped values and an order.
export async function saveServers(grafana, { picture }) {
  let id = 0;
  const panel = (type, title, gridPos, target, more = {}) => ({ id: ++id, type, title, gridPos, datasource: TESTDATA, targets: target ? [target] : [], ...more });
  const collapsed = ['Storage', 'Network', 'Memory', 'Services', 'Backups', 'Power'];
  const panels = [
    panel('text', '', { x: 0, y: 0, w: 12, h: 4 }, null, { options: { mode: 'markdown', content: `All servers, **every region**.\n\n![Logo](${picture})` } }),
    panel('timeseries', 'A slow query', { x: 12, y: 0, w: 12, h: 4 }, { refId: 'A', datasource: TESTDATA, scenarioId: 'slow_query', stringInput: '6s' }),
    panel('stat', 'State of $region', { x: 0, y: 4, w: 8, h: 3 }, { ...TABLE, csvContent: 'State\n$region' }, {
      repeat: 'region', repeatDirection: 'h', maxPerRow: 3,
      options: { colorMode: 'background_solid', graphMode: 'none', reduceOptions: { calcs: ['lastNotNull'], fields: '/.*/', values: false } },
      fieldConfig: { defaults: { mappings: [{ type: 'value', options: Object.fromEntries(REGIONS.map((r, index) => [r, { color: `rgb(${COLOURS[r].join(', ')})`, index }])) }] }, overrides: [] },
    }),
    { id: ++id, type: 'row', title: 'Region $region', repeat: 'region', collapsed: false, gridPos: { x: 0, y: 7, w: 24, h: 1 }, panels: [] },
    panel('table', 'Hosts', { x: 0, y: 8, w: 12, h: 5 }, { ...TABLE, csvContent: ['Host,Region,CPU,State', ...Array.from({ length: 12 }, (_, i) => `$region-host-${String(i + 1).padStart(2, '0')},$region,${31 + i},${i % 4 ? 1 : 0}`)].join('\n') }, {
      options: { sortBy: [{ displayName: 'CPU', desc: true }] },
      fieldConfig: { defaults: {}, overrides: [
        { matcher: { id: 'byName', options: 'CPU' }, properties: [{ id: 'unit', value: 'percent' }, { id: 'decimals', value: 1 }] },
        { matcher: { id: 'byName', options: 'State' }, properties: [{ id: 'mappings', value: [{ type: 'value', options: { 0: { text: 'Down', index: 0 }, 1: { text: 'Up', index: 1 } } }] }] },
      ] },
    }),
    panel('timeseries', 'Load in $region', { x: 12, y: 8, w: 12, h: 5 }, walk('Load')),
    ...collapsed.map((title, r) => ({
      id: ++id, type: 'row', title, collapsed: true, gridPos: { x: 0, y: 13 + r, w: 24, h: 1 },
      panels: [0, 1, 2, 3].map(i => panel('timeseries', `${title} ${i + 1}`, { x: (i % 2) * 12, y: 14 + r + Math.floor(i / 2) * 10, w: 12, h: 10 }, walk(title))),
    })),
  ];
  await call(grafana, '/api/dashboards/db', {
    overwrite: true,
    dashboard: {
      uid: 'servers', title: 'Servers by region', schemaVersion: 39, refresh: '5s', time: { from: 'now-7d', to: 'now' }, panels,
      templating: { list: [{ name: 'region', label: 'Region', type: 'custom', query: REGIONS.join(','), multi: true, includeAll: true, current: ALL, options: [] }] },
    },
  });
  return { uid: 'servers', title: 'Servers by region', pictures: 2 + 3 * REGIONS.length + 4 * collapsed.length, colours: Object.values(COLOURS), sections: [...REGIONS.map(r => `Region ${r}`), ...collapsed], tables: REGIONS.map(r => [`Region ${r} · Hosts`, `${r}-host-12 ${r} 42.0% Up ${r}-host-11`, `${r}-host-01 ${r} 31.0% Down`]) };
}

// Grafana 13: a tab repeated for each region, a tab with a repeated row and with tabs of its own, a tab that a rule
// hides and an empty one.
export async function saveTabs(grafana) {
  const elements = {};
  const element = (name, title, group, query, options = {}) => {
    elements[name] = {
      kind: 'Panel',
      spec: {
        id: Object.keys(elements).length + 1, title, description: '', links: [],
        data: { kind: 'QueryGroup', spec: { queries: [{ kind: 'PanelQuery', spec: { refId: 'A', hidden: false, query: { kind: 'DataQuery', group: TESTDATA.type, version: 'v0', datasource: { name: TESTDATA.uid }, spec: query } } }], transformations: [], queryOptions: {} } },
        vizConfig: { kind: 'VizConfig', group, version: '', spec: { options, fieldConfig: { defaults: {}, overrides: [] } } },
      },
    };
    return name;
  };
  const query = ({ refId, datasource, ...spec }) => spec;
  const ref = name => ({ kind: 'ElementReference', name });
  const grid = list => ({ kind: 'GridLayout', spec: { items: list.map((name, i) => ({ kind: 'GridLayoutItem', spec: { x: (i % 2) * 12, y: Math.floor(i / 2) * 7, width: 12, height: 7, element: ref(name) } })) } });
  const auto = list => ({ kind: 'AutoGridLayout', spec: { maxColumnCount: 2, columnWidthMode: 'standard', rowHeightMode: 'short', fillScreen: false, items: list.map(name => ({ kind: 'AutoGridLayoutItem', spec: { element: ref(name) } })) } });
  const tabs = list => ({ kind: 'TabsLayout', spec: { tabs: list.map(([title, layout, more]) => ({ kind: 'TabsLayoutTab', spec: { title, layout, ...more } })) } });
  const rows = list => ({ kind: 'RowsLayout', spec: { rows: list.map(([title, layout, more]) => ({ kind: 'RowsLayoutRow', spec: { title, collapse: false, layout, ...more } })) } });
  const eachRegion = { repeat: { mode: 'variable', value: 'region' } };
  const onlyStaff = { conditionalRendering: { kind: 'ConditionalRenderingGroup', spec: { visibility: 'show', condition: 'and', items: [{ kind: 'ConditionalRenderingVariable', spec: { variable: 'audience', operator: 'equals', value: 'staff' } }] } } };
  const walking = (name, title) => element(name, title, 'timeseries', query(walk(title)));
  const variable = (name, options, current, more) => ({ kind: 'CustomVariable', spec: { name, query: options.join(','), current, options: [], multi: false, includeAll: false, hide: 'dontHide', skipUrlSync: false, allowCustomValue: false, ...more } });
  const layout = tabs([
    ['Overview', grid([walking('requests', 'Requests'), walking('errors', 'Errors')])],
    ['Region $region', auto([element('hosts', 'Hosts', 'table', query(table('Host,Region,CPU %', 'host'))), walking('load', 'Load in $region')]), eachRegion],
    ['Details', rows([
      ['Services in $region', auto([element('services', 'Services', 'table', query(table('Service,Region,Memory %', 'service'))), walking('memory', 'Memory in $region')]), eachRegion],
      ['More', tabs([['Storage', grid([walking('disks', 'Disks')])], ['Network', grid([walking('traffic', 'Traffic')])]])],
    ])],
    ['Staff only', grid([walking('costs', 'Costs')]), onlyStaff],
    ['Empty', grid([])],
  ]);
  await call(grafana, '/apis/dashboard.grafana.app/v2/namespaces/default/dashboards', {
    apiVersion: 'dashboard.grafana.app/v2', kind: 'Dashboard', metadata: { name: 'tabs', annotations: { 'grafana.app/grant-permissions': 'default' } },
    spec: {
      title: 'Servers in tabs', description: '', tags: [], links: [], annotations: [], cursorSync: 'Off', editable: true, liveNow: false, preload: false, elements, layout,
      timeSettings: { timezone: 'browser', from: 'now-7d', to: 'now', autoRefresh: '', autoRefreshIntervals: [], hideTimepicker: false, fiscalYearStartMonth: 0 },
      variables: [variable('region', REGIONS, ALL, { multi: true, includeAll: true }), variable('audience', ['clients', 'staff'], { text: 'clients', value: 'clients' })],
    },
  });
  return {
    uid: 'tabs', title: 'Servers in tabs', pictures: 2 + 4 * REGIONS.length + 2,
    sections: ['Overview', ...REGIONS.map(r => `Region ${r}`), 'Details', ...REGIONS.map(r => `Services in ${r}`), 'More', 'Storage', 'Network'],
    absent: ['Staff only', 'Empty'],
    tables: REGIONS.flatMap(r => [[`Region ${r} · Hosts`, `${r}-host-12`], [`Services in ${r} · Services`, `${r}-service-12`]]),
  };
}
