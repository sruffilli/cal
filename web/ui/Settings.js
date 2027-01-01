// Settings drawer: inset grouped lists, zero nested borders, pure CSS switches,
// collapsible sections by default (Profili giorno, Pasti salvati, Tag personalizzati, Import/Export JSON),
// quiet borderless sync footer.

import { html, useState } from '../vendor/preact.mjs';
import { numFromRaw, round0 } from '/core/schema.js';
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
      ...tagDefs.filter((t) => t.id !== slug),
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
      setKeyError(err?.message || 'Errore creazione chiave');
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
          <span class="sheet-title">Impostazioni</span>
          <button class="icon-btn" onClick=${onClose} aria-label="Chiudi impostazioni">
            ${IconClose(18)}
          </button>
        </div>

        <div class="sheet-body">
          <!-- Aspetto -->
          <div class="settings-group-label">Aspetto</div>
          <section class="settings-group">
            <${SwitchRow}
              label="Proteine in evidenza"
              checked=${Boolean(prefs.proteinFirst)}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, proteinFirst: val })}
            />
            <${SwitchRow}
              label="Colori neutri oltre target"
              checked=${prefs.neutralColors !== false}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, neutralColors: val })}
            />
            <${SwitchRow}
              label="Mostra saturi e sale"
              checked=${Boolean(prefs.showSatSalt)}
              onToggle=${(val) => onUpdatePrefs({ ...prefs, showSatSalt: val })}
            />
          </section>

          <!-- Collapsible: Day Profiles -->
          <section class="settings-group">
            <button
              class="settings-disclosure"
              aria-expanded=${Boolean(openSection.profiles)}
              data-testid="settings-toggle-profiles"
              onClick=${() => toggleSection('profiles')}
            >
              <span>Profili giorno (${profiles.length})</span>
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
                                ${round0(p.kcal)} kcal · P ${round0(p.protein)} · C ${round0(p.carbs)} · G ${round0(p.fat)}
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
                                    placeholder="Nome profilo"
                                    value=${pName}
                                    onInput=${(e) => setPName(e.target.value)}
                                    required
                                  />
                                  <div class="grid-4">
                                    <div class="field-stack">
                                      <label>Kcal</label>
                                      <input class="input num" inputmode="decimal" value=${pKcal} onInput=${(e) => setPKcal(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>P</label>
                                      <input class="input num" inputmode="decimal" value=${pProt} onInput=${(e) => setPProt(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>C</label>
                                      <input class="input num" inputmode="decimal" value=${pCarbs} onInput=${(e) => setPCarbs(e.target.value)} />
                                    </div>
                                    <div class="field-stack">
                                      <label>G</label>
                                      <input class="input num" inputmode="decimal" value=${pFat} onInput=${(e) => setPFat(e.target.value)} />
                                    </div>
                                  </div>
                                  <div class="field-stack">
                                    <label>Proteine stretch opzionali (g)</label>
                                    <input class="input num" inputmode="decimal" placeholder="opz" value=${pStretch} onInput=${(e) => setPStretch(e.target.value)} />
                                  </div>
                                  <div class="grid-2">
                                    <button type="submit" class="btn primary sm">Salva</button>
                                    <button type="button" class="btn sm" onClick=${() => setEditingProfile(null)}>Annulla</button>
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
                                          Elimina profilo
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
                              placeholder="Nome profilo (es. Riposo, Allenamento)"
                              value=${pName}
                              onInput=${(e) => setPName(e.target.value)}
                              required
                            />
                            <div class="grid-4">
                              <div class="field-stack">
                                <label>Kcal</label>
                                <input class="input num" inputmode="decimal" value=${pKcal} onInput=${(e) => setPKcal(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>P</label>
                                <input class="input num" inputmode="decimal" value=${pProt} onInput=${(e) => setPProt(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>C</label>
                                <input class="input num" inputmode="decimal" value=${pCarbs} onInput=${(e) => setPCarbs(e.target.value)} />
                              </div>
                              <div class="field-stack">
                                <label>G</label>
                                <input class="input num" inputmode="decimal" value=${pFat} onInput=${(e) => setPFat(e.target.value)} />
                              </div>
                            </div>
                            <div class="field-stack">
                              <label>Proteine stretch opzionali (g)</label>
                              <input class="input num" inputmode="decimal" placeholder="opz" value=${pStretch} onInput=${(e) => setPStretch(e.target.value)} />
                            </div>
                            <div class="grid-2">
                              <button type="submit" class="btn primary sm">Salva</button>
                              <button type="button" class="btn sm" onClick=${() => setEditingProfile(null)}>Annulla</button>
                            </div>
                          </form>
                        `
                      : html`
                          <div class="settings-panel-pad">
                            <button class="btn sm full" onClick=${() => startProfileEdit(null)}>
                              + Aggiungi profilo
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
              <span>Pasti salvati (${templates.length})</span>
              <span class="settings-disclosure-right">
                ${openSection.templates ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.templates
              ? html`
                  <div class="settings-panel">
                    ${templates.length === 0
                      ? html`<div class="empty-state">Usa il segnalibro su un pasto in Oggi per salvarlo qui.</div>`
                      : templates.map((t) => {
                          const isOpen = expandedTplId === t.id;
                          return html`
                            <div key=${t.id}>
                              <button
                                class="settings-row settings-row-btn"
                                aria-expanded=${isOpen}
                                data-testid="settings-tpl-${t.id}"
                                onClick=${() => setExpandedTplId((cur) => (cur === t.id ? null : t.id))}
                              >
                                <div class="settings-row-info">
                                  <div class="settings-row-title">${t.name}</div>
                                  <div class="settings-row-sub num">
                                    ${`${(t.items || []).length} ${(t.items || []).length === 1 ? 'voce' : 'voci'} · ${round0((t.items || []).reduce((s, i) => s + (i.kcal || 0), 0))} kcal`}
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
                                          data-testid="tpl-half-${t.id}"
                                          onClick=${() => { onLogTemplate(t, 0.5); onClose(); }}
                                        >
                                          ½×
                                        </button>
                                        <button
                                          class="btn sm primary"
                                          onClick=${() => { onLogTemplate(t, 1); onClose(); }}
                                        >
                                          1×
                                        </button>
                                        <button
                                          class="btn sm"
                                          onClick=${() => { onLogTemplate(t, 2); onClose(); }}
                                        >
                                          2×
                                        </button>
                                      </div>
                                      <button
                                        class="btn sm danger full"
                                        onClick=${() => {
                                          onDeleteTemplate(t);
                                          setExpandedTplId(null);
                                        }}
                                      >
                                        ${IconTrash(15)}
                                        <span>Elimina pasto salvato</span>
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
              <span>Tag personalizzati (${tagDefs.length})</span>
              <span class="settings-disclosure-right">
                ${openSection.tags ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.tags
              ? html`
                  <div class="settings-panel">
                    ${tagDefs.map(
                      (t) => html`
                        <div class="settings-row" key=${t.id}>
                          <div class="settings-row-info">
                            <div class="settings-row-title">${t.icon ? `${t.icon} ` : ''}${t.label}</div>
                            <div class="settings-row-sub num">
                              ${t.dailyMax != null ? `Max ${t.dailyMax}/giorno` : 'Senza limite'}
                            </div>
                          </div>
                          <button
                            class="icon-btn"
                            aria-label="Elimina tag ${t.label}"
                            onClick=${() => onSaveTags(tagDefs.filter((x) => x.id !== t.id))}
                          >
                            ${IconTrash(16)}
                          </button>
                        </div>
                      `
                    )}
                    <form class="settings-sub-form" onSubmit=${addTag}>
                      <div class="grid-2">
                        <input class="input" placeholder="Nome tag" value=${newTagLabel} onInput=${(e) => setNewTagLabel(e.target.value)} />
                        <div class="search-input-wrap">
                          <input class="input" style="width:52px;flex:none" placeholder="🏷" value=${newTagIcon} onInput=${(e) => setNewTagIcon(e.target.value)} />
                          <input class="input num" inputmode="numeric" placeholder="Max/g" value=${newTagMax} onInput=${(e) => setNewTagMax(e.target.value)} />
                        </div>
                      </div>
                      <button type="submit" class="btn sm full">+ Aggiungi tag</button>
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
              <span>Import / Export JSON</span>
              <span class="settings-disclosure-right">
                ${openSection.io ? IconChevronDown(15) : IconChevronRight(15)}
              </span>
            </button>

            ${openSection.io
              ? html`
                  <div class="settings-panel settings-panel-pad">
                    <div class="grid-2">
                      <label class="btn sm" style="position:relative;overflow:hidden">
                        Carica .json
                        <input
                          type="file"
                          accept="application/json,.json"
                          style="position:absolute;inset:0;opacity:0;cursor:pointer"
                          onChange=${handleFileImport}
                        />
                      </label>
                      <button class="btn sm" onClick=${onExportJson} data-testid="export-json-btn">
                        Esporta JSON
                      </button>
                    </div>
                    <textarea
                      class="textarea"
                      placeholder="Oppure incolla qui il JSON profilo..."
                      value=${importText}
                      onInput=${(e) => setImportText(e.target.value)}
                      data-testid="import-json-textarea"
                    ></textarea>
                    <button class="btn sm primary full" onClick=${handleTextImport} data-testid="import-json-btn">
                      Importa profilo JSON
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
                    <span>Chiavi API (${activeKeys.length})</span>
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
                                  <div class="settings-row-sub">Copia ora questa chiave: non verrà mostrata di nuovo.</div>
                                  <input
                                    class="input num"
                                    readonly
                                    value=${createdKeyToken}
                                    data-testid="new-api-key-value"
                                    onFocus=${(e) => e.target.select()}
                                  />
                                  <div class="grid-2">
                                    <button type="button" class="btn sm primary" onClick=${handleCopyToken}>
                                      ${copiedKey ? 'Copiata' : 'Copia'}
                                    </button>
                                    <button type="button" class="btn sm" onClick=${() => setCreatedKeyToken(null)}>
                                      Chiudi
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
                                    ${k.key_prefix}…${k.last_used_at ? ` · usata ${new Date(k.last_used_at).toLocaleDateString('it-IT')}` : ' · mai usata'}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  class="btn sm danger"
                                  data-testid="revoke-key-${k.id}"
                                  onClick=${() => onRevokeApiKey && onRevokeApiKey(k.id)}
                                >
                                  Revoca
                                </button>
                              </div>
                            `
                          )}

                          <form class="settings-sub-form" onSubmit=${handleCreateKey}>
                            <input
                              class="input"
                              placeholder="Etichetta chiave (es. Assistente)"
                              value=${newKeyLabel}
                              onInput=${(e) => setNewKeyLabel(e.target.value)}
                              data-testid="api-key-label-input"
                              required
                            />
                            <button type="submit" class="btn sm primary full" data-testid="create-api-key-btn">
                              + Nuova chiave API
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
                    ? 'Sessione scaduta (sync in pausa)'
                    : syncState.status === 'offline'
                    ? 'Offline'
                    : 'Sincronizzato'}
                  ${syncState.pendingCount > 0 ? ` · ${syncState.pendingCount} in coda` : ''}
                </span>
              </span>
              ${syncState.userEmail ? html`<span>${syncState.userEmail}</span>` : null}
              ${appVersion ? html`<span class="app-version-tag">Versione ${appVersion}</span>` : null}
            </div>
            <div>
              ${syncState.authExpired
                ? html`<button class="link-btn accent" onClick=${onReauth}>Riautentica</button>`
                : html`<button class="link-btn accent" onClick=${onManualSync}>Sincronizza ora</button>`}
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
                    Svuota cache e aggiorna
                  </button>
                  <p class="app-cache-hint">
                    Aggiorna la grafica dell'app senza toccare i tuoi dati locali.
                  </p>
                </div>
              `
            : null}
        </div>
      </div>
    </div>
  `;
}
