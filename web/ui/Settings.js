// Settings drawer: inset grouped lists, zero nested borders, pure CSS switches,
// language selector (Auto | English | Italiano), collapsible sections by default,
// quiet borderless sync footer.

import { html, useState } from '../vendor/preact.mjs';
import { numFromRaw, round0 } from '/core/schema.js';
import { DEFAULT_LOCALE, formatItemCount, t } from '../i18n/index.js';
import { makeId } from '../sync.js';
import { IconChevronDown, IconChevronRight, IconClose, IconTrash } from './icons.js';

function SwitchRow({ label, checked, onToggle }) {
  return html`
    <div class="toggle-row">
      <span class="toggle-label">${label}</span>
      <button
        type="button"
        role="switch"
        aria-checked=${Boolean(checked)}
        aria-label=${label}
        class="switch-btn"
        onClick=${() => onToggle(!checked)}
      >
        <span class="switch-track">
          <span class="switch-thumb"></span>
        </span>
      </button>
    </div>
  `;
}

export function Settings({
  profiles,
  templates,
  prefs,
  tagDefs,
  syncState,
  locale = DEFAULT_LOCALE,
  onSaveProfile,
  onDeleteProfile,
  onLogTemplate,
  onDeleteTemplate,
  onUpdatePrefs,
  onSaveTags,
  onImportJson,
  onExportJson,
  onManualSync,
  onReauth,
  onClearCache,
  apiKeys = [],
  onCreateApiKey,
  onRevokeApiKey,
  appVersion = '',
  onClose,
}) {
  const [openSection, setOpenSection] = useState({}); // { profiles, templates, tags, io, keys }
  const [newKeyLabel, setNewKeyLabel] = useState('');
  const [createdKeyToken, setCreatedKeyToken] = useState(null);
  const [keyError, setKeyError] = useState(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [editingProfile, setEditingProfile] = useState(null);
  const [expandedTplId, setExpandedTplId] = useState(null);

  const [pName, setPName] = useState('');
  const [pKcal, setPKcal] = useState('2000');
  const [pProt, setPProt] = useState('120');
  const [pCarbs, setPCarbs] = useState('220');
  const [pFat, setPFat] = useState('70');
  const [pStretch, setPStretch] = useState('');

  const [newTagLabel, setNewTagLabel] = useState('');
  const [newTagIcon, setNewTagIcon] = useState('');
  const [newTagMax, setNewTagMax] = useState('');

  const [importText, setImportText] = useState('');
  const [importMsg, setImportMsg] = useState(null);

  const langPref = prefs.lang || 'auto';
  const fatAbbr = t(locale, 'settings.macro_f');
  const intlDateLocale = locale === 'it' ? 'it-IT' : 'en-GB';

  function toggleSection(key) {
    setOpenSection((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function startProfileEdit(profile = null) {
    if (profile) {
      setEditingProfile(profile.id);
      setPName(profile.name || '');
      setPKcal(String(profile.kcal));
      setPProt(String(profile.protein));
      setPCarbs(String(profile.carbs));
      setPFat(String(profile.fat));
      setPStretch(profile.stretch_protein != null ? String(profile.stretch_protein) : '');
    } else {
      setEditingProfile('__new__');
      setPName('');
      setPKcal('2000');
      setPProt('120');
      setPCarbs('220');
      setPFat('70');
      setPStretch('');
    }
  }

  function commitProfile(e) {
    e.preventDefault();
    const kcal = numFromRaw(pKcal);
    const protein = numFromRaw(pProt);
    const carbs = numFromRaw(pCarbs);
    const fat = numFromRaw(pFat);
    const stretch = numFromRaw(pStretch);
    if (!pName.trim() || !kcal || kcal <= 0) return;

    const existing = editingProfile !== '__new__' ? profiles.find((p) => p.id === editingProfile) : null;
    onSaveProfile({
      id: existing ? existing.id : makeId('prof'),
      name: pName.trim(),
      kcal,
      protein: protein ?? 0,
      carbs: carbs ?? 0,
      fat: fat ?? 0,
      stretch_protein: stretch && stretch > 0 ? stretch : null,
      sort_order: existing ? existing.sort_order : profiles.length,
      updated_at: Date.now(),
      deleted_at: null,
    });
    setEditingProfile(null);
  }

  function addTag(e) {
    e.preventDefault();
    const label = newTagLabel.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || makeId('tag');
    const max = numFromRaw(newTagMax);
    const next = [
      ...tagDefs.filter((tag) => tag.id !== slug),
      { id: slug, label, icon: newTagIcon.trim(), dailyMax: max && max > 0 ? Math.round(max) : null },
    ];
    onSaveTags(next);
    setNewTagLabel('');
    setNewTagIcon('');
    setNewTagMax('');
  }

  function handleFileImport(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const txt = String(reader.result || '');
      const res = onImportJson(txt);
      setImportMsg(res);
    };
    reader.readAsText(file);
  }

  function handleTextImport() {
    if (!importText.trim()) return;
    const res = onImportJson(importText);
    setImportMsg(res);
    if (res.ok) setImportText('');
  }

  async function handleCreateKey(e) {
    e.preventDefault();
    const label = newKeyLabel.trim();
    if (!label || !onCreateApiKey) return;
    setKeyError(null);
    setCopiedKey(false);
    try {
      const res = await onCreateApiKey(label);
      setCreatedKeyToken(res?.token || null);
      setNewKeyLabel('');
    } catch (err) {
      setKeyError(err?.message || t(locale, 'settings.key_create_error'));
    }
  }

  async function handleCopyToken() {
    if (!createdKeyToken) return;
    try {
      await navigator.clipboard.writeText(createdKeyToken);
      setCopiedKey(true);
    } catch {
      setCopiedKey(false);
    }
  }

  const activeKeys = (apiKeys || []).filter((k) => k && k.revoked_at == null);

  const editingObj =
    editingProfile && editingProfile !== '__new__'
      ? profiles.find((p) => p.id === editingProfile)
      : null;

  return html`
    <div class="backdrop" data-testid="settings-drawer">
      <div class="sheet drawer">
        <div class="sheet-handle-row">
          <span class="sheet-title">${t(locale, 'settings.title')}</span>
          <button class="icon-btn" onClick=${onClose} aria-label=${t(locale, 'settings.close_aria')} data-testid="settings-close-btn">
            ${IconClose(18)}
          </button>
        </div>

        <div class="sheet-body">
          <!-- Appearance & Language -->
          <div class="settings-group-label">${t(locale, 'settings.appearance')}</div>
          <section class="settings-group">
            <${SwitchRow}
              label=${t(locale, 'settings.protein_first')}
              checked=${Boolean(prefs.proteinFirst)}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, proteinFirst: val })}
            />
            <${SwitchRow}
              label=${t(locale, 'settings.neutral_colors')}
              checked=${prefs.neutralColors !== false}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, neutralColors: val })}
            />
            <${SwitchRow}
              label=${t(locale, 'settings.show_sat_salt')}
              checked=${Boolean(prefs.showSatSalt)}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, showSatSalt: val })}
            />
            <div class="settings-lang-row">
              <span class="toggle-label">${t(locale, 'settings.language')}</span>
              <div class="segmented" role="radiogroup" aria-label=${t(locale, 'settings.language')}>
                ${[
                  { id: 'auto', labelKey: 'settings.lang_auto' },
                  { id: 'en', labelKey: 'settings.lang_en' },
                  { id: 'it', labelKey: 'settings.lang_it' },
                ].map(
                  (opt) => html`
                    <button
                      type="button"
                      key=${opt.id}
                      role="radio"
                      aria-checked=${langPref === opt.id}
                      data-testid="lang-${opt.id}"
                      class="seg-btn ${langPref === opt.id ? 'active' : ''}"
                      onClick=${() => onUpdatePrefs({ ...prefs, lang: opt.id })}
                    >
                      ${t(locale, opt.labelKey)}
                    </button>
                  `
                )}
              </div>
            </div>
          </section>

          <!-- Collapsible: Day Profiles -->
          <section class="settings-group">
            <button
              class="settings-disclosure"
              aria-expanded=${Boolean(openSection.profiles)}
              data-testid="settings-toggle-profiles"
              onClick=${() => toggleSection('profiles')}
            >
              <span>${t(locale, 'settings.profiles_section', { count: profiles.length })}</span>
              <span class="settings-disclosure-right">
                ${openSection.profiles ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.profiles
              ? html`
                  <div class="settings-panel">
                    ${profiles.map(
                      (p) => html`
                        <div key=${p.id}>
                          <button
                            class="settings-row settings-row-btn"
                            onClick=${() =>
                              editingProfile === p.id ? setEditingProfile(null) : startProfileEdit(p)}
                          >
                            <div class="settings-row-info">
                              <div class="settings-row-title">${p.name}</div>
                              <div class="settings-row-sub num">
                                ${round0(p.kcal)} kcal · P ${round0(p.protein)} · C ${round0(p.carbs)} · ${fatAbbr} ${round0(p.fat)}
                                ${p.stretch_protein ? ` · stretch ${round0(p.stretch_protein)}g` : ''}
                              </div>
                            </div>
                            <span class="settings-disclosure-right">${IconChevronRight(14)}</span>
                          </button>

                          ${editingProfile === p.id
                            ? html`
                                <form class="settings-sub-form" onSubmit=${commitProfile}>
                                  <input
                                    class="input"
                                    placeholder=${t(locale, 'settings.profile_name_placeholder')}
                                    value=${pName}
                                    onInput=${(e) => setPName(e.target.value)}
                                    required
                                  />
                                  <div class="grid-4">
                                    <div class="field-stack">
                                      <label>${t(locale, 'settings.macro_kcal')}</label>
                                      <input class="input num" inputmode="decimal" value=${pKcal} onInput=${(e) => setPKcal(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>${t(locale, 'settings.macro_p')}</label>
                                      <input class="input num" inputmode="decimal" value=${pProt} onInput=${(e) => setPProt(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>${t(locale, 'settings.macro_c')}</label>
                                      <input class="input num" inputmode="decimal" value=${pCarbs} onInput=${(e) => setPCarbs(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>${fatAbbr}</label>
                                      <input class="input num" inputmode="decimal" value=${pFat} onInput=${(e) => setPFat(e.target.value)} />
                                    </div>
                                  </div>
                                  <div class="field-stack">
                                    <label>${t(locale, 'settings.stretch_label')}</label>
                                    <input class="input num" inputmode="decimal" placeholder=${t(locale, 'common.optional')} value=${pStretch} onInput=${(e) => setPStretch(e.target.value)} />
                                  </div>
                                  <div class="grid-2">
                                    <button type="submit" class="btn primary sm">${t(locale, 'common.save')}</button>
                                    <button type="button" class="btn sm" onClick=${() => setEditingProfile(null)}>${t(locale, 'common.cancel')}</button>
                                  </div>
                                  ${editingObj && profiles.length > 1
                                    ? html`
                                        <button
                                          type="button"
                                          class="btn sm danger full"
                                          onClick=${() => {
                                            onDeleteProfile(editingObj);
                                            setEditingProfile(null);
                                          }}
                                        >
                                          ${t(locale, 'settings.delete_profile')}
                                        </button>
                                      `
                                    : null}
                                </form>
                              `
                            : null}
                        </div>
                      `
                    )}

                    ${editingProfile === '__new__'
                      ? html`
                          <form class="settings-sub-form" onSubmit=${commitProfile}>
                            <input
                              class="input"
                              placeholder=${t(locale, 'settings.profile_name_new_placeholder')}
                              value=${pName}
                              onInput=${(e) => setPName(e.target.value)}
                              required
                            />
                            <div class="grid-4">
                              <div class="field-stack">
                                <label>${t(locale, 'settings.macro_kcal')}</label>
                                <input class="input num" inputmode="decimal" value=${pKcal} onInput=${(e) => setPKcal(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>${t(locale, 'settings.macro_p')}</label>
                                <input class="input num" inputmode="decimal" value=${pProt} onInput=${(e) => setPProt(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>${t(locale, 'settings.macro_c')}</label>
                                <input class="input num" inputmode="decimal" value=${pCarbs} onInput=${(e) => setPCarbs(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>${fatAbbr}</label>
                                <input class="input num" inputmode="decimal" value=${pFat} onInput=${(e) => setPFat(e.target.value)} />
                              </div>
                            </div>
                            <div class="field-stack">
                              <label>${t(locale, 'settings.stretch_label')}</label>
                              <input class="input num" inputmode="decimal" placeholder=${t(locale, 'common.optional')} value=${pStretch} onInput=${(e) => setPStretch(e.target.value)} />
                            </div>
                            <div class="grid-2">
                              <button type="submit" class="btn primary sm">${t(locale, 'common.save')}</button>
                              <button type="button" class="btn sm" onClick=${() => setEditingProfile(null)}>${t(locale, 'common.cancel')}</button>
                            </div>
                          </form>
                        `
                      : html`
                          <div class="settings-panel-pad">
                            <button class="btn sm full" onClick=${() => startProfileEdit(null)}>
                              ${t(locale, 'settings.add_profile')}
                            </button>
                          </div>
                        `}
                  </div>
                `
              : null}
          </section>

          <!-- Collapsible: Templates -->
          <section class="settings-group">
            <button
              class="settings-disclosure"
              aria-expanded=${Boolean(openSection.templates)}
              data-testid="settings-toggle-templates"
              onClick=${() => toggleSection('templates')}
            >
              <span>${t(locale, 'settings.templates_section', { count: templates.length })}</span>
              <span class="settings-disclosure-right">
                ${openSection.templates ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.templates
              ? html`
                  <div class="settings-panel">
                    ${templates.length === 0
                      ? html`<div class="empty-state">${t(locale, 'settings.templates_empty')}</div>`
                      : templates.map((tpl) => {
                          const isOpen = expandedTplId === tpl.id;
                          return html`
                            <div key=${tpl.id}>
                              <button
                                class="settings-row settings-row-btn"
                                aria-expanded=${isOpen}
                                data-testid="settings-tpl-${tpl.id}"
                                onClick=${() => setExpandedTplId((cur) => (cur === tpl.id ? null : tpl.id))}
                              >
                                <div class="settings-row-info">
                                  <div class="settings-row-title">${tpl.name}</div>
                                  <div class="settings-row-sub num">
                                    ${`${formatItemCount((tpl.items || []).length, locale)} · ${round0((tpl.items || []).reduce((s, i) => s + (i.kcal || 0), 0))} kcal`}
                                  </div>
                                </div>
                                <span class="settings-disclosure-right">
                                  ${isOpen ? IconChevronDown(14) : IconChevronRight(14)}
                                </span>
                              </button>

                              ${isOpen
                                ? html`
                                    <div class="settings-sub-form">
                                      <div class="tpl-scale-row">
                                        <button
                                          class="btn sm"
                                          data-testid="tpl-half-${tpl.id}"
                                          onClick=${() => { onLogTemplate(tpl, 0.5); onClose(); }}
                                        >
                                          ½×
                                        </button>
                                        <button
                                          class="btn sm primary"
                                          onClick=${() => { onLogTemplate(tpl, 1); onClose(); }}
                                        >
                                          1×
                                        </button>
                                        <button
                                          class="btn sm"
                                          onClick=${() => { onLogTemplate(tpl, 2); onClose(); }}
                                        >
                                          2×
                                        </button>
                                      </div>
                                      <button
                                        class="btn sm danger full"
                                        onClick=${() => {
                                          onDeleteTemplate(tpl);
                                          setExpandedTplId(null);
                                        }}
                                      >
                                        ${IconTrash(15)}
                                        <span>${t(locale, 'settings.delete_template')}</span>
                                      </button>
                                    </div>
                                  `
                                : null}
                            </div>
                          `;
                        })}
                  </div>
                `
              : null}
          </section>

          <!-- Collapsible: Custom Tags -->
          <section class="settings-group">
            <button
              class="settings-disclosure"
              aria-expanded=${Boolean(openSection.tags)}
              data-testid="settings-toggle-tags"
              onClick=${() => toggleSection('tags')}
            >
              <span>${t(locale, 'settings.tags_section', { count: tagDefs.length })}</span>
              <span class="settings-disclosure-right">
                ${openSection.tags ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.tags
              ? html`
                  <div class="settings-panel">
                    ${tagDefs.map(
                      (tag) => html`
                        <div class="settings-row" key=${tag.id}>
                          <div class="settings-row-info">
                            <div class="settings-row-title">${tag.icon ? `${tag.icon} ` : ''}${tag.label}</div>
                            <div class="settings-row-sub num">
                              ${tag.dailyMax != null
                                ? t(locale, 'settings.tag_max_per_day', { max: tag.dailyMax })
                                : t(locale, 'settings.tag_no_limit')}
                            </div>
                          </div>
                          <button
                            class="icon-btn"
                            aria-label=${t(locale, 'settings.tag_delete_aria', { label: tag.label })}
                            onClick=${() => onSaveTags(tagDefs.filter((x) => x.id !== tag.id))}
                          >
                            ${IconTrash(16)}
                          </button>
                        </div>
                      `
                    )}
                    <form class="settings-sub-form" onSubmit=${addTag}>
                      <div class="grid-2">
                        <input class="input" placeholder=${t(locale, 'settings.tag_name_placeholder')} value=${newTagLabel} onInput=${(e) => setNewTagLabel(e.target.value)} />
                        <div class="search-input-wrap">
                          <input class="input" style="width:52px;flex:none" placeholder="🏷" value=${newTagIcon} onInput=${(e) => setNewTagIcon(e.target.value)} />
                          <input class="input num" inputmode="numeric" placeholder=${t(locale, 'settings.tag_max_placeholder')} value=${newTagMax} onInput=${(e) => setNewTagMax(e.target.value)} />
                        </div>
                      </div>
                      <button type="submit" class="btn sm full">${t(locale, 'settings.add_tag')}</button>
                    </form>
                  </div>
                `
              : null}
          </section>

          <!-- Collapsible: Import / Export JSON -->
          <section class="settings-group">
            <button
              class="settings-disclosure"
              aria-expanded=${Boolean(openSection.io)}
              data-testid="settings-toggle-io"
              onClick=${() => toggleSection('io')}
            >
              <span>${t(locale, 'settings.io_section')}</span>
              <span class="settings-disclosure-right">
                ${openSection.io ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.io
              ? html`
                  <div class="settings-panel settings-panel-pad">
                    <div class="grid-2">
                      <label class="btn sm" style="position:relative;overflow:hidden">
                        ${t(locale, 'settings.io_upload')}
                        <input
                          type="file"
                          accept="application/json,.json"
                          style="position:absolute;inset:0;opacity:0;cursor:pointer"
                          onChange=${handleFileImport}
                        />
                      </label>
                      <button class="btn sm" onClick=${onExportJson} data-testid="export-json-btn">
                        ${t(locale, 'settings.io_export')}
                      </button>
                    </div>
                    <textarea
                      class="textarea"
                      placeholder=${t(locale, 'settings.io_placeholder')}
                      value=${importText}
                      onInput=${(e) => setImportText(e.target.value)}
                      data-testid="import-json-textarea"
                    ></textarea>
                    <button class="btn sm primary full" onClick=${handleTextImport} data-testid="import-json-btn">
                      ${t(locale, 'settings.io_import')}
                    </button>
                    ${importMsg
                      ? html`<div class=${importMsg.ok ? 'inline-toast' : 'error-box'} data-testid="import-result">
                          ${importMsg.message}
                        </div>`
                      : null}
                  </div>
                `
              : null}
          </section>

          <!-- Collapsible: Agent API Keys -->
          ${onCreateApiKey
            ? html`
                <section class="settings-group">
                  <button
                    class="settings-disclosure"
                    aria-expanded=${Boolean(openSection.keys)}
                    data-testid="settings-toggle-keys"
                    onClick=${() => toggleSection('keys')}
                  >
                    <span>${t(locale, 'settings.keys_section', { count: activeKeys.length })}</span>
                    <span class="settings-disclosure-right">
                      ${openSection.keys ? IconChevronDown(15) : IconChevronRight(15)}
                    </span>
                  </button>

                  ${openSection.keys
                    ? html`
                        <div class="settings-panel">
                          ${createdKeyToken
                            ? html`
                                <div class="settings-sub-form" data-testid="new-api-key-box">
                                  <div class="settings-row-sub">${t(locale, 'settings.key_copy_once')}</div>
                                  <input
                                    class="input num"
                                    readonly
                                    value=${createdKeyToken}
                                    data-testid="new-api-key-value"
                                    onFocus=${(e) => e.target.select()}
                                  />
                                  <div class="grid-2">
                                    <button type="button" class="btn sm primary" onClick=${handleCopyToken}>
                                      ${copiedKey ? t(locale, 'common.copied') : t(locale, 'common.copy')}
                                    </button>
                                    <button type="button" class="btn sm" onClick=${() => setCreatedKeyToken(null)}>
                                      ${t(locale, 'common.close')}
                                    </button>
                                  </div>
                                </div>
                              `
                            : null}

                          ${activeKeys.map(
                            (k) => html`
                              <div class="settings-row" key=${k.id} data-testid="api-key-row-${k.id}">
                                <div class="settings-row-info">
                                  <div class="settings-row-title">${k.label}</div>
                                  <div class="settings-row-sub num">
                                    ${k.key_prefix}…${k.last_used_at
                                      ? t(locale, 'settings.key_used_on', { date: new Date(k.last_used_at).toLocaleDateString(intlDateLocale) })
                                      : t(locale, 'settings.key_never_used')}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  data-testid="revoke-key-${k.id}"
                                  onClick=${() => onRevokeApiKey && onRevokeApiKey(k.id)}
                                >
                                  ${t(locale, 'settings.key_revoke')}
                                </button>
                              </div>
                            `
                          )}

                          <form class="settings-sub-form" onSubmit=${handleCreateKey}>
                            <input
                              class="input"
                              placeholder=${t(locale, 'settings.key_label_placeholder')}
                              value=${newKeyLabel}
                              onInput=${(e) => setNewKeyLabel(e.target.value)}
                              data-testid="api-key-label-input"
                              required
                            />
                            <button type="submit" class="btn sm primary full" data-testid="create-api-key-btn">
                              ${t(locale, 'settings.key_create')}
                            </button>
                            ${keyError ? html`<div class="error-box">${keyError}</div>` : null}
                          </form>
                        </div>
                      `
                    : null}
                </section>
              `
            : null}

          <!-- Quiet borderless Sync footer -->
          <footer class="sync-footer">
            <div class="sync-footer-meta">
              <span class="sync-status-line">
                <span class="status-dot ${syncState.authExpired ? 'warn' : syncState.status === 'offline' ? 'off' : ''}"></span>
                <span>
                  ${syncState.authExpired
                    ? t(locale, 'settings.sync_auth_expired')
                    : syncState.status === 'offline'
                    ? t(locale, 'settings.sync_offline')
                    : t(locale, 'settings.sync_synced')}
                  ${syncState.pendingCount > 0 ? t(locale, 'settings.sync_pending_suffix', { count: syncState.pendingCount }) : ''}
                </span>
              </span>
              ${syncState.userEmail ? html`<span>${syncState.userEmail}</span>` : null}
              ${appVersion ? html`<span class="app-version-tag">${t(locale, 'settings.version_label', { version: appVersion })}</span>` : null}
            </div>
            <div>
              ${syncState.authExpired
                ? html`<button class="link-btn accent" onClick=${onReauth}>${t(locale, 'settings.reauth')}</button>`
                : html`<button class="link-btn accent" onClick=${onManualSync}>${t(locale, 'settings.sync_now')}</button>`}
            </div>
          </footer>

          ${onClearCache
            ? html`
                <div class="app-cache-footer">
                  <button
                    type="button"
                    class="btn sm full"
                    data-testid="clear-cache-btn"
                    onClick=${onClearCache}
                  >
                    ${t(locale, 'settings.clear_cache')}
                  </button>
                  <p class="app-cache-hint">
                    ${t(locale, 'settings.clear_cache_hint')}
                  </p>
                </div>
              `
            : null}
        </div>
      </div>
    </div>
  `;
}
