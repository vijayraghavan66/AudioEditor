let dialogSequence = 0;

/**
 * Install the Studio help dialog and return its opener.
 * Pass { empty: true } only while the parent knows the arrangement is empty;
 * starter actions are shown only in that state.
 */
export function installStudioHelp({ el, btn, actions } = {}) {
  if (typeof el !== 'function' || typeof btn !== 'function') {
    throw new TypeError('installStudioHelp requires the Studio el and btn helpers.');
  }

  const id = `studio-help-${++dialogSequence}`;
  const titleId = `${id}-title`;
  const introId = `${id}-intro`;

  const run = (name) => {
    const action = actions?.[name];
    if (typeof action !== 'function') return;
    dialog.close();
    return action();
  };

  const actionButton = (label, name, className) => {
    const button = btn(label, () => run(name));
    if (className) button.classList.add(className);
    if (typeof actions?.[name] !== 'function') button.disabled = true;
    return button;
  };

  const dialog = el('dialog', {
    class: 'studio-dialog studio-help',
    'aria-labelledby': titleId,
    'aria-describedby': introId,
  });

  const workflowActions = el('div', { class: 'dialog-actions' },
    actionButton('Import local media', 'importMedia', 'primary'),
    actionButton('Open activity', 'openActivity'),
    actionButton('Open project bundle', 'openBundle'),
  );

  const starterActions = el('section', { class: 'studio-help-start' },
    el('h3', { text: 'Start a project' }),
    el('p', { text: 'These options are available while the arrangement is empty.' }),
    el('p', {}, el('strong', { text: 'Optional synthetic starter. ' }),
      'Loads a clearly labelled example into the empty arrangement. It uses none of your media.'),
    el('div', { class: 'dialog-actions' },
      actionButton('Load synthetic starter', 'createStarter', 'primary'),
      actionButton('Name empty session', 'createBlank'),
    ),
  );

  const closeButton = btn('Close', () => dialog.close());
  const command = 'codex mcp add cinescore -- node /absolute/path/to/studio/scripts/mcp.mjs';

  dialog.append(
    el('h2', { id: titleId, text: 'CineScore Studio help' }),
    el('p', { id: introId },
      'Build a score from local recordings or picture, shape it in the arrangement, and export a mix when it is ready.'),
    el('section', {},
      el('h3', { text: 'Everyday workflows' }),
      el('ol', {},
        el('li', {}, el('strong', { text: 'Bring in source material. ' }),
          'Import audio, MIDI, or a browser-playable video, or drop files into the arrangement.'),
        el('li', {}, el('strong', { text: 'Build and refine the cue. ' }),
          'Add audio or MIDI tracks, line up clips with picture, then trim, fade, mix, and add cues.'),
        el('li', {}, el('strong', { text: 'Review and deliver. ' }),
          'Use Activity to review session changes, open a project bundle when you need its contents, and export the finished audio.'),
      ),
      workflowActions,
    ),
    el('section', {},
      el('h3', { text: 'Use CineScore locally with Codex' }),
      el('p', {},
        'Add CineScore’s local MCP server so Codex can work with your Studio session from this computer. Run this command in a terminal:'),
      el('pre', { style: 'white-space:pre-wrap;overflow-wrap:anywhere' },
        el('code', { text: command })),
      el('p', {},
        'Replace ', el('code', { text: '/absolute/path/to/studio' }),
        ' with the absolute path to your CineScore Studio folder. Keep ',
        el('code', { text: '/scripts/mcp.mjs' }), ' at the end.'),
      el('p', {},
        el('strong', { text: 'Example prompt: ' }),
        '“Read my CineScore arrangement and keep the audio intact. Add a live MIDI track with an original four-note idea and add a cue at 5 seconds. Report the saved revision.”'),
    ),
    starterActions,
    el('div', { class: 'dialog-actions' }, closeButton),
  );

  document.body.append(dialog);

  return function openStudioHelp({ empty = false } = {}) {
    starterActions.hidden = !empty;
    if (!dialog.open) dialog.showModal();
  };
}
