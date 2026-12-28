// What the product is and how it is sold. Polar's ids are the Tabfinch organization and the licence key benefit that
// both Pro plans grant; buyUrl is the checkout link offering the monthly and the yearly plan. With organizationId
// empty the window offers no purchase and every installation runs the free plan.
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const PRODUCT = {
  name: 'ReportShift',
  version: pkg.version,
  site: 'https://tabfinch.com/reportshift.html',
  guide: 'https://tabfinch.com/grafana-oss-pdf-reports.html',
  support: 'support@tabfinch.com',
  buyUrl: 'https://buy.polar.sh/polar_cl_DeC5o5EjiWMFbkbIAvtLlrF6EhT2tdUeJpjYG3a73bQ',
  polar: { organizationId: '7d39c4b7-3943-4e2e-880c-c0fc495b1bcb', benefitId: '499770b7-3c37-4661-ba4b-b91b3db5e8a2' },
  // testValues: how many values of a split report a test on the free plan covers.
  free: { schedules: 1, testValues: 3 },
};
