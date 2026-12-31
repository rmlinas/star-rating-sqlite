import {styles} from './styles.js';

const BaseElement = globalThis.HTMLElement ?? class {};
let nextInstanceId = 0;
const DAY_MS = 24 * 60 * 60 * 1000;

function element(tag, properties = {}) {
  const node = document.createElement(tag);
  Object.assign(node, properties);
  return node;
}

function starIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M12 2.6l2.85 5.78 6.38.93-4.62 4.5 1.09 6.36L12 17.17l-5.7 3 1.09-6.36-4.62-4.5 6.38-.93L12 2.6z');
  svg.append(path);
  return svg;
}

function randomId() {
  return globalThis.crypto.randomUUID();
}

function validSummary(value, itemId) {
  return value && value.itemId === itemId && Number.isInteger(value.count) && value.count >= 0 && value.count <= 100_000_000 &&
    ((value.count === 0 && value.average === null) ||
      (value.count > 0 && typeof value.average === 'number' && value.average >= 1 && value.average <= 5));
}

function validAggregate(value, itemId) {
  return validSummary(value, itemId) && Number.isInteger(value.vote) && value.vote >= 1 && value.vote <= 5 &&
    typeof value.changed === 'boolean' && typeof value.replayed === 'boolean';
}

export class StarRatingElement extends BaseElement {
  static observedAttributes = ['api-url', 'item-id', 'label', 'read-only', 'identity-storage', 'identity-ttl-days'];

  constructor() {
    super();
    this.instanceId = `star-rating-${++nextInstanceId}`;
    this.selected = 0;
    this.hovered = 0;
    this.aggregate = null;
    this.loading = false;
    this.saving = false;
    this.loadFailed = false;
    this.pending = null;
    this.memoryIdentity = null;
    this.abortController = null;
    this.activeSubmitController = null;
    this.retryTimer = null;
    this.cooldownTimer = null;
    this.retryNotBefore = 0;
    this.generation = 0;
    this.hasConfirmedVote = false;
  }

  connectedCallback() {
    if (!this.shadowRoot) this.build();
    this.load();
  }

  disconnectedCallback() {
    this.generation += 1;
    this.abortController?.abort();
    this.activeSubmitController?.abort();
    clearTimeout(this.cooldownTimer);
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue || !this.shadowRoot || !this.isConnected) return;
    if (name === 'label') {
      this.legend.textContent = newValue || 'Rate this content';
      return;
    }
    if (name === 'read-only') {
      this.render();
      return;
    }
    this.selected = 0;
    this.pending = null;
    this.memoryIdentity = null;
    this.hasConfirmedVote = false;
    this.load();
  }

  get apiUrl() {
    const value = this.getAttribute('api-url');
    if (!value) throw new Error('Missing required api-url attribute.');
    const url = new URL(value, document.baseURI);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error('api-url must be an HTTP(S) URL without embedded credentials.');
    }
    return url.href;
  }

  get itemId() {
    const value = this.getAttribute('item-id');
    if (!value || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) {
      throw new Error('Missing or invalid item-id attribute.');
    }
    return value;
  }

  get readOnly() {
    return this.hasAttribute('read-only');
  }

  get identityStorage() {
    const value = this.getAttribute('identity-storage') ?? 'local';
    if (!['local', 'session', 'memory'].includes(value)) throw new Error('identity-storage must be local, session, or memory.');
    return value;
  }

  get identityTtlMs() {
    const days = Number(this.getAttribute('identity-ttl-days') ?? 30);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('identity-ttl-days must be an integer from 1 through 3650.');
    return days * DAY_MS;
  }

  build() {
    const shadow = this.attachShadow({mode: 'open'});
    if ('adoptedStyleSheets' in shadow && typeof CSSStyleSheet !== 'undefined') {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(styles);
      shadow.adoptedStyleSheets = [sheet];
    } else {
      shadow.append(element('style', {textContent: styles}));
    }

    this.container = element('section', {className: 'widget'});
    this.summary = element('p', {className: 'summary', role: 'status'});
    this.summary.setAttribute('aria-live', 'polite');
    this.summary.setAttribute('aria-atomic', 'true');
    this.form = element('form');
    this.fieldset = element('fieldset');
    this.legend = element('legend', {textContent: this.getAttribute('label') || 'Rate this content'});
    this.stars = element('div', {className: 'stars'});
    this.inputs = [];
    this.labels = [];
    for (let value = 1; value <= 5; value += 1) {
      const input = element('input', {
        className: 'rating-input',
        type: 'radio',
        name: this.instanceId,
        value: String(value),
        id: `${this.instanceId}-${value}`,
      });
      input.setAttribute('aria-label', `${value} out of 5 stars`);
      const label = element('label', {className: 'star-label', htmlFor: input.id});
      label.append(starIcon());
      input.addEventListener('change', () => {
        if (!input.checked) return;
        this.selected = value;
        this.setMessage('');
        this.render();
      });
      input.addEventListener('focus', () => {
        this.hovered = value;
        this.renderStars();
      });
      input.addEventListener('blur', () => {
        this.hovered = 0;
        this.renderStars();
      });
      label.addEventListener('pointerenter', () => {
        this.hovered = value;
        this.renderStars();
      });
      label.addEventListener('pointerleave', () => {
        this.hovered = 0;
        this.renderStars();
      });
      this.stars.append(input, label);
      this.inputs.push(input);
      this.labels.push(label);
    }
    this.fieldset.append(this.legend, this.stars);
    this.actions = element('div', {className: 'actions'});
    this.submit = element('button', {type: 'submit', textContent: 'Submit rating'});
    this.actions.append(this.submit);
    this.message = element('p', {className: 'message', role: 'status'});
    this.message.setAttribute('aria-live', 'polite');
    this.message.setAttribute('aria-atomic', 'true');
    this.hint = element('p', {
      className: 'hint',
      textContent: 'Choose 1–5 stars, then submit. You can update your rating later.',
    });
    this.form.append(this.fieldset, this.actions, this.message, this.hint);
    this.container.append(this.summary, this.form);
    shadow.append(this.container);
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitRating(this.pending);
    });
    this.render();
  }

  setMessage(text, kind = '') {
    this.message.textContent = text;
    this.message.dataset.kind = kind;
    this.message.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  }

  renderStars() {
    const visible = this.hovered || this.selected;
    this.labels.forEach((label, index) => {
      label.dataset.active = String(index < visible);
    });
  }

  render() {
    if (!this.summary) return;
    if (this.loading) {
      this.summary.textContent = 'Loading ratings…';
      this.summary.dataset.empty = 'true';
    } else if (this.loadFailed || !this.aggregate) {
      this.summary.textContent = 'Ratings are currently unavailable.';
      this.summary.dataset.empty = 'true';
    } else if (this.aggregate.count === 0) {
      this.summary.textContent = 'No ratings yet. Be the first to rate.';
      this.summary.dataset.empty = 'true';
    } else {
      const count = this.aggregate.count;
      this.summary.textContent = `Average ${this.aggregate.average.toFixed(2)} out of 5 · ${count} ${count === 1 ? 'rating' : 'ratings'}`;
      this.summary.dataset.empty = 'false';
    }
    this.inputs.forEach((input, index) => {
      input.checked = this.selected === index + 1;
      input.disabled = this.readOnly || this.saving || this.loading;
    });
    this.fieldset.disabled = this.readOnly || this.saving || this.loading;
    this.form.setAttribute('aria-busy', String(this.saving || this.loading));
    this.actions.hidden = this.readOnly;
    this.hint.hidden = this.readOnly;
    this.submit.disabled = this.saving || this.loading || !this.selected || this.retryNotBefore > Date.now();
    this.submit.textContent = this.saving ? 'Saving…' : this.hasConfirmedVote ? 'Update rating' : 'Submit rating';
    this.renderStars();
  }

  storageKey() {
    return `star-rating:v1:${this.apiUrl}:${this.itemId}`;
  }

  readIdentity() {
    if (this.identityStorage === 'memory') return this.memoryIdentity;
    try {
      const storage = this.identityStorage === 'session' ? sessionStorage : localStorage;
      const value = JSON.parse(storage.getItem(this.storageKey()) || 'null');
      if (!value || typeof value.voterId !== 'string' || value.expiresAt <= Date.now()) {
        storage.removeItem(this.storageKey());
        return null;
      }
      return value;
    } catch {
      return this.memoryIdentity;
    }
  }

  writeIdentity(identity) {
    this.memoryIdentity = identity;
    if (this.identityStorage === 'memory') return;
    try {
      const storage = this.identityStorage === 'session' ? sessionStorage : localStorage;
      if (identity) storage.setItem(this.storageKey(), JSON.stringify(identity));
      else storage.removeItem(this.storageKey());
    } catch {
      this.memoryIdentity = identity;
    }
  }

  identityForSubmission() {
    let identity = this.readIdentity();
    if (!identity) {
      identity = {voterId: randomId(), expiresAt: Date.now() + this.identityTtlMs, pending: null};
    }
    identity.expiresAt = Date.now() + this.identityTtlMs;
    this.writeIdentity(identity);
    return identity;
  }

  scheduleCooldown(until) {
    this.retryNotBefore = Number.isFinite(until) ? Math.max(0, until) : 0;
    clearTimeout(this.cooldownTimer);
    const remaining = this.retryNotBefore - Date.now();
    if (remaining > 0) {
      this.cooldownTimer = setTimeout(() => {
        if (this.retryNotBefore > Date.now()) this.scheduleCooldown(this.retryNotBefore);
        else { this.retryNotBefore = 0; this.render(); }
      }, Math.min(remaining, 2_147_000_000));
    }
  }

  async load() {
    const generation = ++this.generation;
    this.abortController?.abort();
    this.activeSubmitController?.abort();
    this.saving = false;
    this.scheduleCooldown(0);
    this.selected = 0;
    this.pending = null;
    this.hasConfirmedVote = false;
    const controller = new AbortController();
    this.abortController = controller;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 10_000);
    this.loading = true;
    this.loadFailed = false;
    this.aggregate = null;
    this.setMessage('');
    this.render();
    let configurationError = null;
    try {
      const apiUrl = this.apiUrl;
      const itemId = this.itemId;
      const url = new URL(`${apiUrl.replace(/\/$/, '')}/${encodeURIComponent(itemId)}`);
      const response = await fetch(url, {
        headers: {Accept: 'application/json'},
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Aggregate request failed with HTTP ${response.status}.`);
      const aggregate = await response.json();
      if (!validSummary(aggregate, itemId)) throw new Error('Aggregate response was invalid.');
      if (controller.signal.aborted || generation !== this.generation) return;
      this.aggregate = {itemId, count: aggregate.count, average: aggregate.average};
      const identity = this.readIdentity();
      this.scheduleCooldown(identity?.retryNotBefore ?? 0);
      const pending = identity?.pending;
      if (pending && Number.isInteger(pending.vote) && typeof pending.submissionId === 'string') {
        this.pending = pending;
        this.selected = pending.vote;
        this.hasConfirmedVote = Number.isInteger(identity.lastVote);
      } else if (Number.isInteger(identity?.lastVote) && identity.lastVote >= 1 && identity.lastVote <= 5) {
        this.selected = identity.lastVote;
        this.hasConfirmedVote = true;
      }
    } catch (error) {
      if ((!timedOut && controller.signal.aborted) || generation !== this.generation) return;
      if (error.message.startsWith('Missing') || error.message.startsWith('api-url') || error.message.startsWith('identity')) {
        configurationError = error;
      }
      this.loadFailed = true;
      this.setMessage(configurationError?.message || 'Could not load ratings. You can retry by reloading this component.', 'error');
    } finally {
      clearTimeout(timeout);
      if ((!controller.signal.aborted || timedOut) && generation === this.generation) {
        this.loading = false;
        this.render();
      }
    }
    if (generation === this.generation && !this.loadFailed && this.pending && !this.readOnly) {
      this.setMessage('Restoring your previous rating…', 'loading');
      await this.submitRating(this.pending);
    }
  }

  async submitRating(existingPending = null) {
    if (this.saving || this.loading || this.readOnly || !this.selected) return;
    if (this.retryNotBefore > Date.now()) {
      this.setMessage('Please wait before retrying your rating.', 'error');
      this.render();
      return;
    }
    const generation = this.generation;
    let apiUrl;
    let itemId;
    try {
      apiUrl = this.apiUrl.replace(/\/$/, '');
      itemId = this.itemId;
      this.identityStorage;
      this.identityTtlMs;
    } catch (error) {
      this.setMessage(error.message, 'error');
      return;
    }

    const identity = this.identityForSubmission();
    if (!existingPending || existingPending.vote !== this.selected) {
      this.pending = {vote: this.selected, submissionId: randomId()};
    } else {
      this.pending = existingPending;
    }
    identity.pending = this.pending;
    this.writeIdentity(identity);
    const body = JSON.stringify({
      itemId,
      vote: this.pending.vote,
      voterId: identity.voterId,
      submissionId: this.pending.submissionId,
      website: '',
    });
    this.saving = true;
    this.setMessage('Saving your rating…', 'loading');
    this.render();

    let lastError = 'The rating service could not be reached.';
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (generation !== this.generation) return;
      const controller = new AbortController();
      this.activeSubmitController = controller;
      const timeout = setTimeout(() => controller.abort(), 10_000);
      let retryDelay = 250 * (2 ** attempt);
      try {
        const response = await fetch(`${apiUrl}`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Accept: 'application/json'},
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          body,
          signal: controller.signal,
        });
        const data = await response.json().catch(() => null);
        if (generation !== this.generation) return;
        if (response.ok && validAggregate(data, itemId)) {
          this.aggregate = {itemId, count: data.count, average: data.average};
          this.selected = data.vote;
          this.hasConfirmedVote = true;
          identity.pending = null;
          identity.retryNotBefore = 0;
          this.scheduleCooldown(0);
          identity.lastVote = data.vote;
          this.pending = null;
          this.writeIdentity(identity);
          const text = data.replayed ? 'Your previous rating was restored.' :
            data.changed ? 'Your rating was saved.' : 'Your rating was already saved.';
          this.setMessage(text, 'success');
          this.saving = false;
          this.render();
          this.dispatchEvent(new CustomEvent('rating-success', {
            bubbles: true,
            composed: true,
            detail: {itemId, count: data.count, average: data.average, vote: data.vote},
          }));
          return;
        }
        const retryable = response.ok || response.status === 429 || response.status >= 500;
        const retryHeader = response.headers.get('Retry-After');
        let retryAfterMs = 0;
        if (retryHeader !== null) {
          const seconds = Number(retryHeader);
          retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : Date.parse(retryHeader) - Date.now();
          if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0) retryAfterMs = 0;
        }
        retryDelay = Math.max(retryDelay, retryAfterMs);
        if (retryable && retryAfterMs > 0) {
          identity.retryNotBefore = Date.now() + retryAfterMs;
          this.scheduleCooldown(identity.retryNotBefore);
          this.writeIdentity(identity);
        }
        // Never shorten the server's wait to five seconds. A long wait is a
        // deferred manual retry (including after reload), with the same ID.
        if (retryable && retryDelay > 5000) {
          lastError = 'The rating service asked you to wait before retrying.';
          break;
        }
        lastError = data?.error?.message || `The rating service returned HTTP ${response.status}.`;
        if (!retryable) {
          identity.pending = null;
          identity.retryNotBefore = 0;
          this.scheduleCooldown(0);
          this.pending = null;
          this.writeIdentity(identity);
          this.setMessage(lastError, 'error');
          this.saving = false;
          this.render();
          this.dispatchEvent(new CustomEvent('rating-error', {bubbles: true, composed: true, detail: {code: data?.error?.code ?? 'http_error'}}));
          return;
        }
      } catch (error) {
        if (generation !== this.generation) return;
        lastError = error.name === 'AbortError' ? 'The rating service timed out.' : 'The rating service could not be reached.';
      } finally {
        clearTimeout(timeout);
        if (this.activeSubmitController === controller) this.activeSubmitController = null;
      }
      if (generation !== this.generation) return;
      if (attempt < 2) {
        this.setMessage(`${lastError} Retrying safely…`, 'loading');
        await new Promise((resolve) => {
          this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            resolve();
          }, retryDelay);
        });
      }
    }

    if (generation !== this.generation) return;
    this.saving = false;
    this.setMessage(`${lastError} Your rating is not confirmed; select Retry to try the same submission again.`, 'error');
    this.render();
    this.submit.textContent = 'Retry';
    this.dispatchEvent(new CustomEvent('rating-error', {bubbles: true, composed: true, detail: {code: 'provider_unavailable'}}));
  }
}

export function defineStarRating() {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get('star-rating')) customElements.define('star-rating', StarRatingElement);
}

if (typeof window !== 'undefined' && typeof customElements !== 'undefined') defineStarRating();
