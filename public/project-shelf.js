/**
 * Mount the named project shelf. `project` should be a getter returning the
 * latest `{revision, project}` snapshot, so saves are tied to the visible edit.
 * `api` is the Studio API helper: api(path, options) -> parsed JSON.
 */
export function mountProjectShelf({ el, api, project, token, inform }) {
  if (typeof el !== 'function' || typeof api !== 'function' || typeof inform !== 'function') {
    throw new TypeError('mountProjectShelf requires el, api, and inform helpers.');
  }
  if (typeof project !== 'function') {
    throw new TypeError('mountProjectShelf requires project to return the latest project snapshot.');
  }

  const doc = globalThis.document;
  let loading = false;
  const dialog = el('dialog', { class: 'studio-dialog project-shelf', 'aria-labelledby': 'project-shelf-title' });
  const status = el('p', { role: 'status', 'aria-live': 'polite' });
  const list = el('div', { class: 'project-shelf-list' });
  const nameInput = el('input', {
    type: 'text', maxlength: '256', required: true,
    'aria-label': 'Name this project copy', autocomplete: 'off',
  });
  const saveButton = el('button', { type: 'submit', class: 'primary', text: 'Save named copy' });
  const saveForm = el('form', { class: 'project-shelf-save' },
    el('label', {}, 'Save current revision as', nameInput), saveButton);

  function setStatus(message) {
    status.textContent = message;
  }

  function currentSnapshot() {
    const snapshot = project();
    if (!snapshot || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0 || !snapshot.project) {
      throw new Error('The current project revision is unavailable.');
    }
    return snapshot;
  }

  function authHeaders() {
    const bearer=token();
    if (typeof bearer !== 'string' || !bearer) throw new Error('Project shelf write access is unavailable.');
    return { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' };
  }

  function renderShelf(entries) {
    if (!Array.isArray(entries)) throw new Error('The project shelf returned an invalid list.');
    list.replaceChildren();
    if (!entries.length) {
      list.append(el('p', { class: 'empty', text: 'No named copies yet.' }));
      return;
    }
    for (const entry of entries) {
      if (typeof entry?.name !== 'string' || !Number.isSafeInteger(entry.revision)) continue;
      const openButton = el('button', {
        type: 'button', text: 'Open', 'aria-label': `Open ${entry.name}`,
        onclick: () => checkout(entry),
      });
      list.append(el('div', { class: 'project-shelf-entry' },
        el('div', {}, el('strong', { text: entry.name }),
          el('small', { text: `Saved from revision r${entry.revision}` })), openButton));
    }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    setStatus('Loading named copies…');
    try {
      renderShelf(await api('shelf'));
      setStatus('');
    } catch (error) {
      setStatus('Could not load named copies.');
      inform(error);
    } finally {
      loading = false;
    }
  }

  async function save(event) {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.setCustomValidity('Enter a name for this copy.');
      nameInput.reportValidity();
      return;
    }
    nameInput.setCustomValidity('');
    saveButton.disabled = true;
    try {
      const snapshot = currentSnapshot();
      await api('shelf', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({ name, revision: snapshot.revision }),
      });
      setStatus(`Saved “${name}” from revision r${snapshot.revision}.`);
      renderShelf(await api('shelf'));
    } catch (error) {
      inform(error);
      setStatus('Could not save this named copy.');
    } finally {
      saveButton.disabled = false;
    }
  }

  function confirmCheckout(entry) {
    return new Promise(resolve => {
      const confirmDialog = el('dialog', {
        class: 'studio-dialog project-shelf-confirm',
        'aria-labelledby': 'project-shelf-confirm-title',
      });
      const cancel = el('button', { type: 'button', text: 'Cancel', onclick: () => finish(false) });
      const proceed = el('button', { type: 'button', class: 'primary', text: 'Open this copy', onclick: () => finish(true) });
      let settled = false;
      function finish(accepted) {
        if (settled) return;
        settled = true;
        confirmDialog.close();
        confirmDialog.remove();
        resolve(accepted);
      }
      confirmDialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); }, { once: true });
      confirmDialog.append(
        el('h2', { id: 'project-shelf-confirm-title', text: `Open “${entry.name}”?` }),
        el('p', { text: `This checks out saved revision r${entry.revision} as a new project revision. Your current session will remain in history.` }),
        el('div', { class: 'dialog-actions' }, cancel, proceed),
      );
      doc.body.append(confirmDialog);
      confirmDialog.showModal();
      cancel.focus();
    });
  }

  async function checkout(entry) {
    try {
      const expected = currentSnapshot().revision;
      const historic = await api(`history/${encodeURIComponent(entry.revision)}`);
      if (!historic?.project || historic.revision !== entry.revision) throw new Error('The saved revision could not be loaded.');
      if (!await confirmCheckout(entry)) return;
      const saved = await api('project', {
        method: 'PUT',
        headers: authHeaders(),
        body: JSON.stringify({
          revision: expected,
          project: historic.project,
          label: `Open shelf copy: ${entry.name}`.slice(0,256),
        }),
      });
      setStatus(`Opened “${entry.name}” as revision r${saved.revision}.`);
      dialog.close();
    } catch (error) {
      inform(error);
      setStatus('Could not open this named copy. The current session was preserved.');
    }
  }

  const closeButton = el('button', { type: 'button', text: 'Close', onclick: () => dialog.close() });
  dialog.append(
    el('h2', { id: 'project-shelf-title', text: 'Project Shelf' }),
    el('p', { text: 'Save a named copy of any immutable project revision, then reopen it as a new revision.' }),
    saveForm,
    el('h3', { text: 'Saved copies' }), list, status,
    el('div', { class: 'dialog-actions' }, closeButton),
  );
  doc.body.append(dialog);
  saveForm.addEventListener('submit', save);

  return {
    open() {
      try {
        const snapshot = currentSnapshot();
        nameInput.value = snapshot.project.name ?? '';
      } catch (error) {
        inform(error);
        return;
      }
      if (!dialog.open) dialog.showModal();
      void refresh();
    },
  };
}
