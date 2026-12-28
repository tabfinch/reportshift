// What the server last said about this installation (settings, plan, reports), shared by every page.
import { api } from './api.js';
import { h, icon } from './dom.js';

export const state = { overview: null };
const listeners = new Set();

export async function loadOverview(opts) {
  state.overview = await api('GET', 'overview', undefined, opts);
  for (const fn of listeners) fn(state.overview);
  return state.overview;
}

export function onOverview(fn) {
  listeners.add(fn);
}

export const isPro = () => !!state.overview?.license?.pro;

// A report the free plan can send: one PDF, not split by a variable, without CSV or Excel files (as planProblem
// on the server). Only these compete for the free plan's place.
export const freeSends = sc => !sc.split?.variable && (sc.attach?.data || 'none') === 'none';

// What a test on the free plan covers of a report that needs Pro (as testDeliveries on the server).
export const freeTestValues = () => state.overview?.product.freeTestValues;

// Said wherever a Pro feature is explained: links to buy and to the prices while keys are on sale, otherwise when they
// will be. The prices are on the website only, because an installation can be older than they are.
export function proOffer() {
  const p = state.overview?.product;
  if (p?.licensing && p.buyUrl) return h('span', {}, externalLink(p.buyUrl, 'Buy ReportShift Pro'), ' · ', externalLink(`${p.site}#pricing`, 'Prices'));
  return h('span', {}, 'Pro keys go on sale soon.');
}

export function externalLink(href, text) {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'external' }, text, icon('external', 'icon icon-inline'), h('span', { class: 'sr-only' }, ' (opens in a new tab)'));
}

export const grafanaConnected = ov => !!(ov.settings.grafana.url && ov.settings.grafana.hasToken);
export const mailReady = ov => !!(ov.settings.smtp.host && ov.settings.smtp.fromAddress);
