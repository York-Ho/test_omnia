/*
 * Omnia 2.0 — task proposal form
 *
 * The proposal is sent privately to CONFIG.endpoint, a small worker (see
 * proposal-worker/README.md) that files the full text as an issue in a
 * private GitHub repository and posts a one-line public record — proposal ID
 * and GitHub username only — in the public repository. Nothing else about the
 * proposal is ever published. Drafts are kept in localStorage until the
 * proposal is submitted.
 */
(function () {
  'use strict';

  // Pages opened from this computer (python -m http.server) talk to a worker
  // running locally (npx wrangler dev); everywhere else uses the deployed one.
  var IS_LOCAL = /^(localhost|127\.0\.0\.1)$/.test(window.location.hostname);

  var CONFIG = {
    // URL of the deployed proposal worker (e.g. https://omnia-proposals.<account>.workers.dev).
    // While empty, the live form can be filled in and reviewed but not submitted.
    endpoint: IS_LOCAL ? 'http://localhost:8787' : 'https://omnia-proposals.omnia-proposal-worker.workers.dev',
    storageKey: 'omnia2.proposal-draft.v2',
    timeoutMs: 20000
  };

  var ID_PREFIX = 'OMN-';
  var ID_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no I, L, O, 0, 1
  var ID_PATTERN = /^OMN-[A-Z2-9]{8}$/;
  var GITHUB_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

  var form = document.getElementById('proposal-form');
  if (!form) return;

  function byId(id) { return document.getElementById(id); }

  var els = {
    submit: form.querySelector('button[type="submit"]'),
    errors: byId('form-errors'),
    draftNote: byId('draft-note'),
    closedNote: byId('closed-note'),
    autosave: byId('autosave-status'),
    preview: byId('proposal-preview'),
    previewTitle: byId('preview-title'),
    publicLine: byId('public-line'),
    send: byId('send-proposal'),
    copy: byId('copy-md'),
    status: byId('action-status'),
    output: byId('md-output'),
    done: byId('proposal-done'),
    doneTitle: byId('done-title'),
    doneId: byId('done-id'),
    doneContact: byId('done-contact'),
    donePublic: byId('done-public'),
    donePublicLink: byId('done-public-link'),
    newProposal: byId('new-proposal')
  };

  var state = { attempted: false, markdown: '', stale: false, sending: false, proposalId: '' };

  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };

  function newProposalId() {
    var values = null;
    if (window.crypto && window.crypto.getRandomValues) {
      values = window.crypto.getRandomValues(new Uint32Array(8));
    }
    var out = '';
    for (var i = 0; i < 8; i++) {
      var n = values ? values[i] : Math.floor(Math.random() * 4294967296);
      out += ID_ALPHABET.charAt(n % ID_ALPHABET.length);
    }
    return ID_PREFIX + out;
  }

  /* ------------------------------------------------------------------ */
  /* Reading the form                                                    */
  /* ------------------------------------------------------------------ */

  function field(name) { return form.elements.namedItem(name); }

  function text(name) {
    var el = field(name);
    return el && typeof el.value === 'string' ? el.value.trim() : '';
  }

  function githubName(value) { return value.trim().replace(/^@/, ''); }

  // Visible label of a checkbox, without the trailing "required" asterisk.
  function labelText(input) {
    var label = input.closest('label');
    if (!label) return input.value;
    return label.textContent.replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim();
  }

  function collect() {
    var consent = field('consent');
    return {
      name: text('name'),
      affiliation: text('affiliation'),
      github: githubName(text('github')),
      contact: text('contact'),
      title: text('title'),
      domain: text('domain'),
      software: text('software'),
      brief: text('brief'),
      problems: text('problems'),
      scoring: text('scoring'),
      consent: { done: consent.checked, text: labelText(consent) }
    };
  }

  /* ------------------------------------------------------------------ */
  /* Markdown (the private proposal)                                     */
  /* ------------------------------------------------------------------ */

  function item(label, value) { return '- **' + label + ':** ' + (value || '—'); }

  function block(title, body, asQuote) {
    var content = body || '_Not provided._';
    if (asQuote) {
      content = content.split(/\r?\n/).map(function (line) {
        return line.trim() ? '> ' + line : '>';
      }).join('\n');
    }
    return ['### ' + title, '', content, ''];
  }

  function buildMarkdown(d) {
    var out = [
      item('Proposal ID', state.proposalId),
      item('Task title', d.title),
      item('Proposed by', d.name + (d.affiliation ? ' (' + d.affiliation + ')' : '')),
      // A link, not an @mention, so the account is not notified.
      item('GitHub', '[' + d.github + '](https://github.com/' + d.github + ')'),
      item('Contact', d.contact),
      item('Field', d.domain),
      item('Software', d.software),
      ''
    ];
    out = out.concat(block('The work request', d.brief, true));
    out = out.concat(block('What is wrong in the finished project, and how an expert would find it', d.problems));
    out = out.concat(block('How the result is checked', d.scoring));
    out.push('---', '- [' + (d.consent.done ? 'x' : ' ') + '] ' + d.consent.text);
    return out.join('\n');
  }

  function publicLine(d) { return '[Task proposal] ' + state.proposalId + ' · ' + d.github; }

  /* ------------------------------------------------------------------ */
  /* Validation                                                          */
  /* ------------------------------------------------------------------ */

  function findProblems() {
    var problems = [];
    each(form.querySelectorAll('[required]'), function (el) {
      var value = el.type === 'checkbox' ? '' : el.value.trim();
      if (el.type === 'checkbox' ? !el.checked : value === '') {
        problems.push({ el: el, msg: el.getAttribute('data-error') || 'This field is required.' });
      } else if (el.getAttribute('data-validate') === 'github' && !GITHUB_PATTERN.test(githubName(value))) {
        problems.push({ el: el, msg: 'Enter a GitHub username: letters, digits and single hyphens, up to 39 characters.' });
      }
    });
    return problems;   // already in document order
  }

  function clearErrors() {
    each(form.querySelectorAll('.field-error'), function (node) { node.remove(); });
    each(form.querySelectorAll('.has-error'), function (node) { node.classList.remove('has-error'); });
    each(form.querySelectorAll('[aria-invalid]'), function (node) {
      node.removeAttribute('aria-invalid');
      var ids = (node.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (id) {
        return id && id.indexOf('err-') !== 0;
      });
      if (ids.length) node.setAttribute('aria-describedby', ids.join(' '));
      else node.removeAttribute('aria-describedby');
    });
  }

  function showProblems(problems) {
    clearErrors();
    problems.forEach(function (p, i) {
      var msg = document.createElement('p');
      msg.className = 'field-error';
      msg.id = 'err-' + i;
      msg.textContent = p.msg;
      (p.el.closest('.choice') || p.el).insertAdjacentElement('afterend', msg);
      var wrap = p.el.closest('.field');
      if (wrap) wrap.classList.add('has-error');
      p.el.setAttribute('aria-invalid', 'true');
      var ids = (p.el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      ids.push(msg.id);
      p.el.setAttribute('aria-describedby', ids.join(' '));
    });
  }

  function showSummary(problems) {
    if (!problems.length) {
      els.errors.hidden = true;
      els.errors.textContent = '';
      return;
    }
    els.errors.textContent = problems.length === 1
      ? 'Please fix the highlighted field before reviewing your proposal.'
      : 'Please fix the ' + problems.length + ' highlighted fields before reviewing your proposal.';
    els.errors.hidden = false;
  }

  function focusField(el) {
    if (!el) return;
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    el.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }

  function focusHeading(el) {
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
  }

  /* ------------------------------------------------------------------ */
  /* Preview and actions                                                 */
  /* ------------------------------------------------------------------ */

  var statusTimer = null;
  function setStatus(message, warn) {
    clearTimeout(statusTimer);
    els.status.textContent = message || '';
    els.status.style.color = warn ? 'var(--accent)' : '';
    if (message && !warn) {
      statusTimer = setTimeout(function () { els.status.textContent = ''; }, 6000);
    }
  }

  function updateButtons() {
    els.copy.disabled = state.stale || state.sending;
    els.send.disabled = state.stale || state.sending || !CONFIG.endpoint;
    els.send.textContent = state.sending ? 'Submitting…' : 'Submit proposal';
  }

  function setStale(stale) {
    var wasStale = state.stale;
    state.stale = stale;
    els.preview.classList.toggle('is-stale', stale);
    if (stale) setStatus('Fix the highlighted fields to update the proposal.', true);
    else if (wasStale) setStatus('');
    updateButtons();
  }

  function renderPreview() {
    var d = collect();
    state.markdown = buildMarkdown(d);
    els.publicLine.textContent = publicLine(d);
    els.output.textContent = state.markdown;
    setStale(false);
    if (!CONFIG.endpoint) setStatus('Submissions open soon — copy the Markdown if you want to keep it.', true);
  }

  function legacyCopy(value) {
    var active = document.activeElement;
    var area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(area);
    if (active && typeof active.focus === 'function') active.focus();
    return ok;
  }

  function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(value).then(
        function () { return true; },
        function () { return legacyCopy(value); }
      );
    }
    return Promise.resolve(legacyCopy(value));
  }

  /* ------------------------------------------------------------------ */
  /* Submitting                                                          */
  /* ------------------------------------------------------------------ */

  function postProposal(d) {
    var payload = JSON.stringify({
      id: state.proposalId,
      github: d.github,
      title: d.title,
      domain: d.domain,
      markdown: state.markdown
    });
    if (!window.fetch) return Promise.reject(new Error('This browser cannot submit the form.'));
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, CONFIG.timeoutMs) : null;
    return window.fetch(CONFIG.endpoint, {
      method: 'POST',
      // text/plain keeps this a "simple" CORS request, so no preflight is needed
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: payload,
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok || !data.ok) throw new Error('The server answered ' + res.status + '.');
        return data;
      });
    }).then(function (data) {
      clearTimeout(timer);
      return data;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  function showDone(d, data) {
    els.doneId.textContent = state.proposalId;
    els.doneContact.textContent = d.contact;
    if (data.publicUrl) {
      els.donePublicLink.href = data.publicUrl;
      els.donePublicLink.textContent = publicLine(d);
      els.donePublic.hidden = false;
    } else {
      els.donePublic.hidden = true;
    }
    form.hidden = true;
    els.preview.hidden = true;
    els.draftNote.hidden = true;
    els.done.hidden = false;
    els.done.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    focusHeading(els.doneTitle);
  }

  function submitProposal() {
    if (state.stale || state.sending || !CONFIG.endpoint) return;
    var problems = findProblems();
    if (problems.length) {   // edited since the preview was built
      showProblems(problems);
      showSummary(problems);
      setStale(true);
      focusField(problems[0].el);
      return;
    }
    renderPreview();
    var d = collect();
    state.sending = true;
    updateButtons();
    setStatus('Submitting…');
    postProposal(d).then(function (data) {
      state.sending = false;
      updateButtons();
      setStatus('');
      forgetDraft();
      showDone(d, data);
    }, function (err) {
      state.sending = false;
      updateButtons();
      setStatus('Could not submit: ' + (err && err.name === 'AbortError' ? 'the request timed out.' : err.message) +
        ' Your draft is still saved in this browser — please try again in a moment.', true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Drafts                                                              */
  /* ------------------------------------------------------------------ */

  var storage = (function () {
    try {
      var probe = '__omnia2_probe__';
      window.localStorage.setItem(probe, probe);
      window.localStorage.removeItem(probe);
      return window.localStorage;
    } catch (e) {
      return null;   // private mode or blocked storage: drafts are a convenience only
    }
  })();

  function serialize() {
    var data = {};
    each(form.elements, function (el) {
      if (!el.name || el.type === 'submit' || el.type === 'button') return;
      data[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return data;
  }

  function restore(data) {
    each(form.elements, function (el) {
      if (!el.name || !Object.prototype.hasOwnProperty.call(data, el.name)) return;
      var v = data[el.name];
      if (el.type === 'checkbox') el.checked = v === true;
      else if (typeof v === 'string') el.value = v;
    });
  }

  function hasContent(data) {
    return Object.keys(data).some(function (key) {
      var v = data[key];
      return typeof v === 'boolean' ? v : String(v).trim() !== '';
    });
  }

  var saveTimer = null;
  function saveDraft() {
    clearTimeout(saveTimer);   // also cancels a pending autosave when called directly
    saveTimer = null;
    if (!storage) return;
    var data = serialize();
    try {
      if (hasContent(data)) {
        storage.setItem(CONFIG.storageKey, JSON.stringify({
          version: 2, savedAt: Date.now(), proposalId: state.proposalId, data: data
        }));
        els.autosave.textContent = 'Draft saved in this browser';
      } else {
        storage.removeItem(CONFIG.storageKey);
        els.autosave.textContent = '';
      }
    } catch (e) { /* quota exceeded or storage blocked */ }
  }

  function scheduleSave() {
    if (!storage) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 400);
  }

  function forgetDraft() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (storage) {
      try { storage.removeItem(CONFIG.storageKey); } catch (e) { /* ignore */ }
    }
    els.autosave.textContent = '';
  }

  function loadDraft() {
    if (!storage) return false;
    try {
      var parsed = JSON.parse(storage.getItem(CONFIG.storageKey) || 'null');
      if (!parsed || !parsed.data || typeof parsed.data !== 'object') return false;
      if (ID_PATTERN.test(parsed.proposalId || '')) state.proposalId = parsed.proposalId;
      restore(parsed.data);
      return hasContent(parsed.data);
    } catch (e) {
      return false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Wiring                                                              */
  /* ------------------------------------------------------------------ */

  function onEdit() {
    scheduleSave();
    var problems = null;
    if (state.attempted) {
      problems = findProblems();
      showProblems(problems);
      if (!problems.length) showSummary(problems);
    }
    if (!els.preview.hidden) {
      problems = problems || findProblems();
      if (problems.length) setStale(true);
      else renderPreview();
    }
  }

  function resetForm() {
    form.reset();
    forgetDraft();
    state.attempted = false;
    state.proposalId = newProposalId();   // a new proposal gets a new ID
    clearErrors();
    showSummary([]);
    setStale(false);
    setStatus('');
    els.preview.hidden = true;
    els.draftNote.hidden = true;
  }

  function clearForm() {
    if (!window.confirm('Clear every field and delete the saved draft?')) return;
    resetForm();
    focusField(field('name'));
  }

  form.addEventListener('input', onEdit);
  form.addEventListener('change', onEdit);

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    state.attempted = true;

    var problems = findProblems();
    showProblems(problems);
    showSummary(problems);
    if (problems.length) {
      els.preview.hidden = true;
      focusField(problems[0].el);
      return;
    }

    renderPreview();
    els.preview.hidden = false;
    if (saveTimer) saveDraft();
    els.preview.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    focusHeading(els.previewTitle);
  });

  els.send.addEventListener('click', submitProposal);

  els.copy.addEventListener('click', function () {
    copyText(state.markdown).then(function (ok) {
      setStatus(ok
        ? 'Copied the proposal to your clipboard.'
        : 'Copy failed — select the text below and copy it manually.', !ok);
    });
  });

  els.newProposal.addEventListener('click', function () {
    resetForm();
    els.done.hidden = true;
    form.hidden = false;
    focusField(field('name'));
  });

  each(document.querySelectorAll('[data-action="clear"]'), function (button) {
    button.addEventListener('click', clearForm);
  });

  window.addEventListener('pagehide', function () {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveDraft();
    }
  });

  // Initialise
  if (loadDraft()) els.draftNote.hidden = false;
  if (!state.proposalId) state.proposalId = newProposalId();
  if (!CONFIG.endpoint) els.closedNote.hidden = false;
  updateButtons();
  els.submit.disabled = false;   // the form only works with this script
})();
