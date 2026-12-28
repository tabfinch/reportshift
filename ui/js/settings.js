// The Settings page: Grafana, mail, branding, defaults, licence and about, each saved on its own. Values set by
// the container's environment are shown read-only with the variable that sets them.
import { h, put } from './dom.js';
import { api } from './api.js';
import { state, loadOverview, proOffer, externalLink, freeSends } from './state.js';
import { dateTime, day, plural, mailError, looksLikeEmail } from './format.js';
import { field, input, select, choiceGroup, passwordInput, button, once, notice, progress, statusText, announce, pageHeader, confirmDialog } from './ui.js';
import { rememberedTestAddress, rememberTestAddress } from './sending.js';

const SECTIONS = [['grafana', 'Grafana'], ['mail', 'Mail'], ['branding', 'Branding'], ['defaults', 'Defaults'], ['licence', 'Licence'], ['about', 'About']];
const PORTS = { starttls: 587, tls: 465, none: 25 };
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const LICENCE_STATUS = { granted: 'Active', revoked: 'Revoked', expired: 'Expired', invalid: 'Not recognised by Polar' };

function section(key, title, intro, ...content) {
  return h('section', { class: 'panel settings-section', id: `settings-${key}`, 'aria-labelledby': `settings-${key}-title` },
    h('div', { class: 'panel-head' }, h('h2', { id: `settings-${key}-title`, tabindex: '-1' }, title), intro ? h('p', { class: 'muted' }, intro) : null),
    h('div', { class: 'panel-body' }, ...content));
}

const actions = (...items) => h('div', { class: 'form-actions' }, ...items);

export async function renderSettings(main, ctx, initial) {
  const ov = await loadOverview({ signal: ctx.signal });
  const locked = ov.settings.locked;

  // A field the container's environment sets: read-only, and the help says which variable sets it.
  function lock(key, control) {
    const env = locked[key];
    if (!env) return null;
    if (control.matches('select, input[type=checkbox]')) control.disabled = true; else control.readOnly = true;
    return `Set by ${env} in the container.`;
  }

  // ---- Grafana --------------------------------------------------------------------------------------------------
  function grafana() {
    const g = ov.settings.grafana;
    const url = input({ type: 'url', value: g.url, spellcheck: 'false', autocomplete: 'off', placeholder: 'http://grafana:3000' });
    const urlField = field({ label: 'Address', control: url, help: lock('grafana.url', url) || 'As the container sees it: http://grafana:3000 in the same Docker network, http://host.docker.internal:3000 for a Grafana on the same machine. Not localhost, which is the container itself.' });
    const token = passwordInput({ autocomplete: 'off', placeholder: g.hasToken ? 'Saved. Paste a new token only to replace it.' : '' });
    const tokenField = field({
      label: 'Service account token', control: token.wrap,
      help: lock('grafana.token', token.input) || 'In Grafana: Administration › Users and access › Service accounts. Add a service account with the Viewer role, then add a token to it.',
    });
    // Asked only about an https address, where it can matter.
    const allowBox = h('input', { type: 'checkbox', checked: g.allowInvalidCert });
    const allow = h('div', { class: 'field' }, h('label', { class: 'choice' }, allowBox, h('span', {}, 'Accept a self-signed certificate')),
      h('p', { class: 'help' }, lock('grafana.allowInvalidCert', allowBox) || 'Only for your own Grafana inside your network, whose certificate is not signed by a public authority.'));
    const showAllow = () => { allow.hidden = !/^\s*https:/i.test(url.value); };
    url.addEventListener('input', showAllow);
    showAllow();
    const result = h('div', { class: 'section-result', 'aria-live': 'polite' },
      g.version ? h('p', {}, statusText('Connected', 'ok'), ` to Grafana ${g.version}, organization ${g.orgId}.`) : null);
    const save = button('Test and save', { kind: 'primary', type: 'submit' });
    const form = h('form', { class: 'stack', novalidate: true }, urlField.el, allow, tokenField.el, actions(save), result);
    form.addEventListener('submit', e => {
      e.preventDefault();
      once(save, async () => {
        const p = progress('Testing the connection to Grafana');
        put(result, p.el);
        try {
          const info = await api('POST', 'grafana/test', { url: url.value.trim(), token: token.input.value.trim(), allowInvalidCert: allowBox.checked && !allow.hidden, save: true });
          token.input.value = '';
          token.input.placeholder = 'Saved. Paste a new token only to replace it.';
          put(result, 
            h('p', {}, statusText('Connected', 'ok'), ` to Grafana ${info.version}${info.edition ? ` (${info.edition})` : ''}, organization “${info.orgName}”, ${plural(info.dashboards, 'dashboard')} this token can see. Saved.`),
            info.admin ? notice('warn', h('p', {}, 'This token can do more than view dashboards. ReportShift needs only the Viewer role; a token from a Viewer service account limits what a leaked token could do.')) : null,
            info.supported ? null : notice('error', h('p', {}, `ReportShift needs Grafana 11.3 or newer, and this is ${info.version}. Reports cannot be made until Grafana is updated.`)),
            // The way on for somebody setting this up, who came here from the first step.
            info.supported && info.dashboards && !state.overview.schedules.length ? h('p', {}, h('a', { class: 'btn btn-secondary', href: '#/reports/new' }, 'Create the first report')) : null,
            info.dashboards ? null : notice('warn', h('p', {}, 'This token sees no dashboards. In Grafana, check that the service account has the Viewer role and may view the folders of your dashboards.')));
          announce(`Connected to Grafana ${info.version}. Saved.`);
          await loadOverview();
        } catch (err) {
          put(result, notice('error', h('p', {}, err.message)));
          announce(err.message);
        } finally {
          p.stop();
        }
      }, 'Testing…');
    });
    return section('grafana', 'Grafana', 'ReportShift opens dashboards with a service account token, the way a person with the Viewer role would see them.', form);
  }

  // ---- Mail -----------------------------------------------------------------------------------------------------
  function mail() {
    const s = ov.settings.smtp;
    const host = input({ value: s.host, spellcheck: 'false', autocomplete: 'off', placeholder: 'smtp.example.com' });
    const port = input({ type: 'number', min: '1', max: '65535', value: String(s.port || ''), class: 'input input-port' });
    const security = select([['starttls', 'STARTTLS, usually port 587'], ['tls', 'TLS, usually port 465'], ['none', 'None, usually port 25 inside your network']], s.security);
    let lastSecurity = security.value;
    security.addEventListener('change', () => {
      // Moving between the usual ports follows the security setting; a port set by hand stays.
      if (Number(port.value) === PORTS[lastSecurity] && !port.readOnly) port.value = String(PORTS[security.value]);
      lastSecurity = security.value;
    });
    const user = input({ value: s.user, spellcheck: 'false', autocomplete: 'off' });
    const password = passwordInput({ autocomplete: 'new-password', placeholder: s.hasPassword ? 'Saved. Leave empty to keep it.' : '' });
    const clearBox = h('input', { type: 'checkbox' });
    const clear = h('label', { class: 'choice', hidden: !s.hasPassword }, clearBox, h('span', {}, 'Remove the saved password'));
    const fromName = input({ value: s.fromName, autocomplete: 'off' });
    const fromAddress = input({ type: 'email', value: s.fromAddress, spellcheck: 'false', autocomplete: 'off', placeholder: 'reports@example.com' });
    const allowBox = h('input', { type: 'checkbox', checked: s.allowInvalidCert });
    const fields = {
      host: field({ label: 'Server', control: host, help: lock('smtp.host', host) }),
      port: field({ label: 'Port', control: port, help: lock('smtp.port', port) }),
      security: field({ label: 'Security', control: security, help: lock('smtp.security', security) }),
      user: field({ label: 'User name', control: user, optional: true, help: lock('smtp.user', user) }),
      password: field({ label: 'Password', control: password.wrap, optional: true, help: lock('smtp.password', password.input) }),
      fromName: field({ label: 'From name', control: fromName, help: 'Shown as the sender, for example your company’s name.' }),
      fromAddress: field({ label: 'From address', control: fromAddress, help: lock('smtp.fromAddress', fromAddress) || 'Your mail server must allow sending as this address.' }),
    };
    if (locked['smtp.password']) clear.hidden = true;
    const allow = h('div', { class: 'field' }, h('label', { class: 'choice' }, allowBox, h('span', {}, 'Accept a self-signed certificate')),
      h('p', { class: 'help' }, lock('smtp.allowInvalidCert', allowBox) || 'Only for your own mail server inside your network, whose certificate is not signed by a public authority.'));
    const saveBtn = button('Save mail settings', { kind: 'primary', type: 'submit' });
    const result = h('div', { class: 'section-result', 'aria-live': 'polite' });
    const testTo = input({ type: 'email', value: rememberedTestAddress(), spellcheck: 'false', autocomplete: 'email' });
    const testField = field({ label: 'Send a test message to', control: testTo });
    const testBtn = button('Save and send test');
    const testResult = h('div', { class: 'section-result', 'aria-live': 'polite' });

    async function saveMail() {
      const body = {
        host: host.value.trim(), port: Number(port.value), security: security.value, user: user.value.trim(),
        password: password.input.value, fromName: fromName.value.trim(), fromAddress: fromAddress.value.trim(),
        allowInvalidCert: allowBox.checked, clearPassword: clearBox.checked,
      };
      await api('PUT', 'settings/mail', body);
      const o = await loadOverview();
      password.input.value = '';
      clearBox.checked = false;
      clear.hidden = !o.settings.smtp.hasPassword || !!locked['smtp.password'];
      password.input.placeholder = o.settings.smtp.hasPassword ? 'Saved. Leave empty to keep it.' : '';
    }

    const form = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'row-fields' }, fields.host.el, fields.port.el), fields.security.el,
      h('div', { class: 'row-fields' }, fields.user.el, h('div', { class: 'field-stack' }, fields.password.el, clear)),
      h('div', { class: 'row-fields' }, fields.fromName.el, fields.fromAddress.el), allow,
      actions(saveBtn), result,
      h('div', { class: 'subsection' }, h('h3', {}, 'Test'), h('div', { class: 'row-fields row-fields-action' }, testField.el, testBtn), testResult));
    form.addEventListener('submit', e => {
      e.preventDefault();
      once(saveBtn, async () => {
        try {
          await saveMail();
          put(result, h('p', {}, statusText('Saved.', 'ok'), ' Send a test message below to check them.'));
          announce('Mail settings saved.');
        } catch (err) {
          put(result, notice('error', h('p', {}, err.message)));
        }
      }, 'Saving…');
    });
    testBtn.addEventListener('click', () => once(testBtn, async () => {
      testField.setError('');
      const to = testTo.value.trim();
      if (!looksLikeEmail(to)) { testField.setError('Enter one e-mail address.'); return testField.focus(); }
      const p = progress('Connecting to the mail server');
      put(testResult, p.el);
      try {
        await saveMail();
        await api('POST', 'settings/mail/test', { to });
        rememberTestAddress(to);
        put(testResult, h('p', {}, statusText('Sent.', 'ok'), ` The mail server accepted a test message to ${to}. If it does not arrive within a few minutes, look in the spam folder.`));
        announce(`Test message sent to ${to}.`);
      } catch (err) {
        const m = mailError(err.message);
        put(testResult, notice('error', h('p', {}, m.text), m.detail ? h('p', { class: 'detail' }, `The server said: ${m.detail}`) : null));
        announce(`The test message was not sent. ${m.text}`);
      } finally {
        p.stop();
      }
    }));
    return section('mail', 'Mail', 'Reports go out through your own SMTP server.', form);
  }

  // ---- Branding -------------------------------------------------------------------------------------------------
  function branding() {
    const b = ov.settings.branding;
    const company = input({ value: b.company, maxlength: '120', autocomplete: 'organization' });
    const colour = h('input', { type: 'color', class: 'colour', value: b.accent, 'aria-label': 'Pick the accent colour' });
    const hex = input({ value: b.accent, maxlength: '7', spellcheck: 'false', autocomplete: 'off', class: 'input input-hex' });
    colour.addEventListener('input', () => { hex.value = colour.value.toUpperCase(); });
    hex.addEventListener('input', () => { if (/^#[0-9a-f]{6}$/i.test(hex.value.trim())) colour.value = hex.value.trim(); });
    const footer = input({ value: b.footer, maxlength: '200', autocomplete: 'off' });
    const fields = {
      company: field({ label: 'Company name', control: company, help: 'On the cover of every PDF.' }),
      accent: field({ label: 'Accent colour', control: h('div', { class: 'colour-row' }, hex, colour), help: 'The bar on the PDF’s cover, the period under its title and the bar above the e-mail text. A colour too light to read as text leaves the period in black.' }),
      footer: field({ label: 'Footer text', control: footer, optional: true, help: 'Printed at the bottom of every page, for example “Confidential: for the recipient only”.' }),
    };

    // The logo is sent with the rest of the section; undefined means unchanged, '' means removed.
    let logo;
    let hasLogo = b.hasLogo;
    const preview = h('div', { class: 'logo-preview' });
    const fileInput = h('input', { type: 'file', accept: LOGO_TYPES.join(','), class: 'file-input', id: 'logo-file' });
    const choose = h('label', { class: 'btn btn-secondary', for: 'logo-file' }, 'Choose image…');
    const remove = button('Remove logo', { kind: 'quiet' });
    const logoError = h('p', { class: 'field-error', hidden: true });
    function paintLogo() {
      const src = logo || (logo === undefined && hasLogo ? `api/settings/branding/logo?v=${Date.now()}` : null);
      put(preview, src ? h('img', { src, alt: 'Current logo' }) : h('span', { class: 'muted' }, 'No logo'));
      remove.hidden = !src;
    }
    fileInput.addEventListener('change', () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      logoError.hidden = true;
      if (!file) return;
      if (!LOGO_TYPES.includes(file.type)) { logoError.textContent = 'Choose a PNG, JPEG, WebP or SVG image.'; logoError.hidden = false; return; }
      if (file.size > 1024 * 1024) { logoError.textContent = `This image is ${(file.size / 1048576).toFixed(1)} MB; the limit is 1 MB.`; logoError.hidden = false; return; }
      const reader = new FileReader();
      reader.onload = () => { logo = reader.result; paintLogo(); announce('Logo chosen. Save branding to use it.'); };
      reader.readAsDataURL(file);
    });
    remove.addEventListener('click', () => { logo = ''; paintLogo(); announce('Logo removed. Save branding to confirm.'); choose.focus(); });
    paintLogo();
    const logoField = h('div', { class: 'field' }, h('p', { class: 'label', id: 'logo-label' }, 'Logo'), logoError,
      h('div', { class: 'logo-row', role: 'group', 'aria-labelledby': 'logo-label' }, preview, fileInput, choose, remove),
      h('p', { class: 'help' }, 'PNG, JPEG, WebP or SVG, up to 1 MB. Shown on the cover, beside the company name.'));

    const saveBtn = button('Save branding', { kind: 'primary', type: 'submit' });
    const result = h('div', { class: 'section-result', 'aria-live': 'polite' });
    const form = h('form', { class: 'stack', novalidate: true }, fields.company.el, fields.accent.el, fields.footer.el, logoField, actions(saveBtn), result);
    form.addEventListener('submit', e => {
      e.preventDefault();
      once(saveBtn, async () => {
        fields.accent.setError('');
        const accent = hex.value.trim();
        if (!/^#[0-9a-f]{6}$/i.test(accent)) { fields.accent.setError('Write the colour as # and six hexadecimal digits, for example #2B4C6F.'); return fields.accent.focus(); }
        try {
          const body = { company: company.value, accent, footer: footer.value };
          if (logo !== undefined) body.logo = logo;
          const view = await api('PUT', 'settings/branding', body);
          hasLogo = view.branding.hasLogo;
          logo = undefined;
          paintLogo();
          put(result, h('p', {}, statusText('Saved.', 'ok'), ' The next PDF uses it. Preview a report to see it.'));
          announce('Branding saved.');
          await loadOverview();
        } catch (err) {
          put(result, notice('error', h('p', {}, err.message)));
        }
      }, 'Saving…');
    });
    return section('branding', 'Branding', 'Your name, colour and logo on the PDF.', form);
  }

  // ---- Defaults -------------------------------------------------------------------------------------------------
  function defaults() {
    const d = ov.settings.defaults;
    const tz = select(['UTC', ...ov.timeZones.filter(z => z !== 'UTC')].map(z => [z, z]), d.tz);
    const lang = select(Object.entries(ov.languages), d.lang);
    const week = choiceGroup({ legend: 'Weeks start on', name: 'week-start', options: [['1', 'Monday'], ['6', 'Saturday'], ['7', 'Sunday']], value: String(d.weekStart), help: 'For the periods “this week” and “previous week”.' });
    const sep = choiceGroup({ legend: 'CSV separator', name: 'csv-separator', options: [[',', 'Comma'], [';', 'Semicolon']], value: d.csvSeparator, help: 'Semicolon suits Excel in languages that write decimals with a comma.' });
    const alerts = input({ value: d.alertsTo, spellcheck: 'false', autocomplete: 'off' });
    const fields = {
      tz: field({ label: 'Time zone', control: tz, help: 'For new reports. Each report keeps its own time zone.' }),
      lang: field({ label: 'Report language', control: lang, help: 'Of the PDF and the e-mail, unless a report sets its own.' }),
      alerts: field({ label: 'Failure alerts to', control: alerts, optional: true, help: 'When a scheduled report cannot be sent, ReportShift writes to this address. Leave empty for no alerts.' }),
    };
    const saveBtn = button('Save defaults', { kind: 'primary', type: 'submit' });
    const result = h('div', { class: 'section-result', 'aria-live': 'polite' });
    const form = h('form', { class: 'stack', novalidate: true },
      h('div', { class: 'row-fields' }, fields.tz.el, fields.lang.el), week.el, sep.el, fields.alerts.el, actions(saveBtn), result);
    form.addEventListener('submit', e => {
      e.preventDefault();
      once(saveBtn, async () => {
        fields.alerts.setError('');
        try {
          await api('PUT', 'settings/defaults', {
            tz: tz.value, lang: lang.value, weekStart: Number(week.inputs.find(i => i.checked).value),
            csvSeparator: sep.inputs.find(i => i.checked).value, alertsTo: alerts.value,
          });
          put(result, h('p', {}, statusText('Saved', 'ok')));
          announce('Defaults saved.');
          await loadOverview();
        } catch (err) {
          if (/alert/i.test(err.message)) { fields.alerts.setError(err.message); fields.alerts.focus(); } else put(result, notice('error', h('p', {}, err.message)));
        }
      }, 'Saving…');
    });
    return section('defaults', 'Defaults', 'Used by every report unless the report sets its own.', form);
  }

  // ---- Licence --------------------------------------------------------------------------------------------------
  function licence() {
    const box = h('div', { class: 'stack' });
    function paint() {
      const o = state.overview;
      const l = o.license;
      const env = o.settings.locked['license.key'];
      const freeLine = `The free plan sends ${plural(o.product.freeSchedules, 'scheduled report')} as a PDF, with “Made with ReportShift” in the footer. Pro sends any number, one PDF per value of a variable, CSV and Excel files, without that line. To see it before you buy, press Send test to me in any report: the test goes only to you.`;
      const parts = [];
      const rows = [['Plan', l.pro ? 'Pro' : 'Free']];
      if (l.key) {
        rows.push(['Key', h('code', {}, l.key)], ['Status', LICENCE_STATUS[l.status] || l.status]);
        if (l.checkedAt) rows.push(['Last checked', `${dateTime(l.checkedAt, o.settings.defaults.tz)}`]);
      }
      parts.push(h('dl', { class: 'facts' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])));
      if (l.offlineSince) {
        parts.push(notice('warn', h('p', {}, `Polar has not confirmed the key since ${day(l.offlineSince, o.settings.defaults.tz)}. Pro keeps working until ${day(l.graceUntil, o.settings.defaults.tz)}; check that the container can reach api.polar.sh.`)));
      }
      if (!l.pro) parts.push(h('p', {}, freeLine));
      if (env) {
        parts.push(h('p', { class: 'help' }, `The key is set by ${env} in the container.`));
      } else if (l.key) {
        const removeBtn = button('Remove key', { kind: 'secondary' });
        removeBtn.addEventListener('click', async () => {
          // Name the report that keeps going out, as the jobs will pick it: the oldest one the free plan can send.
          const keeps = o.schedules.filter(s => s.enabled && freeSends(s)).sort((a, b) => a.createdAt - b.createdAt)[0];
          const back = keeps
            ? `This installation goes back to the free plan: only “${keeps.name}” keeps being sent on schedule, as a PDF.`
            : 'This installation goes back to the free plan, which sends one report as a single PDF, without a split or CSV and Excel files. None of the reports that are on is like that, so none is sent on schedule.';
          const ok = await confirmDialog({ title: 'Remove the licence key?', text: [back, 'You can activate the key again later.'], confirm: 'Remove key', danger: true });
          if (!ok) return;
          try {
            await api('DELETE', 'license');
            await loadOverview();
            paint();
            announce('Licence key removed. This installation is on the free plan.');
            box.querySelector('input, button')?.focus();
          } catch (err) {
            box.append(notice('error', h('p', {}, err.message)));
          }
        });
        parts.push(actions(removeBtn));
      }
      if (!env && !l.pro) {
        if (o.product.licensing) {
          const key = input({ spellcheck: 'false', autocomplete: 'off' });
          const activate = button('Activate key', { kind: 'primary', type: 'submit' });
          // The button sits in the field's own row, so it lines up with the key whether or not an error shows.
          const keyField = field({ label: 'Licence key', control: h('div', { class: 'control-row' }, key, activate), help: 'From your Polar receipt.' });
          const form = h('form', { novalidate: true }, keyField.el);
          form.addEventListener('submit', e => {
            e.preventDefault();
            once(activate, async () => {
              keyField.setError('');
              try {
                await api('POST', 'license', { key: key.value.trim() });
                await loadOverview();
                paint();
                announce('Licence key activated. ReportShift Pro is on.');
              } catch (err) {
                keyField.setError(err.message);
                keyField.focus();
              }
            }, 'Activating…');
          });
          parts.push(form, o.product.buyUrl ? h('p', {}, proOffer()) : null);
        } else {
          parts.push(h('p', { class: 'muted' }, 'Pro keys go on sale soon.'));
        }
      }
      put(box, ...parts);
    }
    paint();
    return section('licence', 'Licence', null, box);
  }

  // ---- About ----------------------------------------------------------------------------------------------------
  function about() {
    const p = ov.product;
    return section('about', 'About', null, h('dl', { class: 'facts' },
      h('dt', {}, 'Version'), h('dd', {}, `${p.name} ${p.version}`),
      h('dt', {}, 'Guide'), h('dd', {}, externalLink(p.guide, p.guide.replace(/^https:\/\//, ''))),
      h('dt', {}, 'Support'), h('dd', {}, h('a', { href: `mailto:${p.support}` }, p.support)),
      h('dt', {}, 'Website'), h('dd', {}, externalLink(p.site, p.site.replace(/^https:\/\//, '')))));
  }

  const links = SECTIONS.map(([key, label]) => h('a', { href: `#/settings/${key}`, 'data-key': key }, label));
  const nav = h('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' }, h('ul', {}, links.map(a => h('li', {}, a))));
  put(main, 
    pageHeader('Settings'),
    h('div', { class: 'settings' }, nav, h('div', { class: 'settings-body' }, grafana(), mail(), branding(), defaults(), licence(), about())));

  // Going to a section scrolls to it and moves focus to its title, without rebuilding the page.
  function go(key, focus) {
    for (const a of links) { if (a.dataset.key === key) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); }
    const heading = document.getElementById(`settings-${key}-title`);
    if (!heading) return;
    // The first section starts the page, so it is shown with the page's title rather than scrolled to.
    if (key === SECTIONS[0][0]) window.scrollTo(0, 0); else heading.closest('section').scrollIntoView({ block: 'start' });
    if (focus) heading.focus({ preventScroll: true });
  }
  if (initial) go(initial, true);
  return { onRoute: parts => { go(parts[1] || 'grafana', true); return true; } };
}
