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
  const projects = el('div', { class: 'project-shelf-list' });
  const newProjectName = el('input', { type: 'text', maxlength: '256', 'aria-label': 'New project name', autocomplete: 'off' });
  const newProjectButton = el('button', { type: 'button', class: 'primary', text: 'Create new project' });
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

  function renderProjects(entries) {
    if (!Array.isArray(entries)) throw new Error('The project manager returned an invalid list.');
    projects.replaceChildren();
    if (!entries.length) {
      projects.append(el('p', { class: 'empty', text: 'No projects yet.' }));
      return;
    }
    for (const entry of entries) {
      if (typeof entry?.id !== 'string' || typeof entry.name !== 'string') continue;
      const action = entry.active
        ? el('small', { text: 'Open now' })
        : el('button', { type: 'button', text: 'Switch', 'aria-label': `Switch to ${entry.name}`, onclick: () => switchProject(entry) });
      projects.append(el('div', { class: 'project-shelf-entry' },
        el('div', {}, el('strong', { text: entry.name }), el('small', { text: `Saved at r${entry.revision}` })), action));
    }
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    setStatus('Loading named copies…');
    try {
      const [shelfEntries, projectEntries] = await Promise.all([api('shelf'), api('projects')]);
      renderShelf(shelfEntries);
      renderProjects(projectEntries);
      setStatus('');
    } catch (error) {
      setStatus('Could not load named copies.');
      inform(error);
    } finally {
      loading = false;
    }
  }

  async function createProject() {
    const label = newProjectName.value.trim();
    if (!label) { newProjectName.setCustomValidity('Enter a project name.'); newProjectName.reportValidity(); return; }
    newProjectName.setCustomValidity('');
    newProjectButton.disabled = true;
    try {
      const current = currentSnapshot();
      const serverState = await api('project');
      if (serverState.revision !== current.revision) throw new Error('The project changed in another session. Reload before creating a project.');
      const copy = { ...current.project, name: label };
      const result = await api('projects', { method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ globalRevision: current.revision, currentProjectId: serverState.projectId,
          currentProject: current.project, revision: current.revision, project: copy, label: `Create project: ${label}` }) });
      setStatus(`Created “${label}” and switched to it.`);
      dialog.close();
      return result;
    } catch (error) { inform(error); setStatus('Could not create the project. The current project was preserved.'); }
    finally { newProjectButton.disabled = false; }
  }

  async function switchProject(entry) {
    try {
      const current = currentSnapshot();
      const serverState = await api('project');
      if (serverState.revision !== current.revision) throw new Error('The project changed in another session. Reload before switching.');
      await api(`projects/${encodeURIComponent(entry.id)}/activate`, { method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ globalRevision: current.revision, currentProjectId: serverState.projectId,
          currentProject: current.project, revision: current.revision, label: 'Autosave before project switch' }) });
      setStatus(`Switched to “${entry.name}”.`);
      dialog.close();
    } catch (error) { inform(error); setStatus('Could not switch projects. The current project was preserved.'); }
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
    el('h3', { text: 'Projects' }),
    el('p', { text: 'Each project keeps its own autosaved head. A new project starts as a copy of the current project.' }),
    el('div', { class: 'project-shelf-save' }, newProjectName, newProjectButton), projects,
    el('p', { text: 'Save a named copy of any immutable project revision, then reopen it as a new revision.' }),
    saveForm,
    el('h3', { text: 'Saved copies' }), list, status,
    el('div', { class: 'dialog-actions' }, closeButton),
  );
  doc.body.append(dialog);
  saveForm.addEventListener('submit', save);
  newProjectButton.addEventListener('click', createProject);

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
