import { expect, test } from '@playwright/test';

async function tokenFor(request) {
  return (await (await request.get('/api/session')).json()).token;
}

function auth(token) { return { Authorization: `Bearer ${token}` }; }

async function putProject(request, token, state, project, label = 'Test autosave') {
  return request.put('/api/project', {
    headers: auth(token),
    data: { revision: state.revision, globalRevision: state.globalRevision, projectId: state.projectId, project, label },
  });
}

test('workspace keeps independent heads, fences stale writes, and preserves the named shelf', async ({ request }) => {
  const token = await tokenFor(request);
  const original = await (await request.get('/api/project')).json();
  expect(original.projectId).toMatch(/^[a-f0-9]{32}$/);
  expect(original.globalRevision).toBe(original.revision);
  const projectA = { ...original.project, name: 'Workspace A' };
  const savedA = await putProject(request, token, original, projectA, 'Save A');
  expect(savedA.ok()).toBe(true);
  const aState = await savedA.json();

  const created = await request.post('/api/projects', {
    headers: auth(token),
    data: { globalRevision: aState.revision, currentProjectId: aState.projectId,
      currentProject: aState.project, revision: aState.revision,
      project: { ...aState.project, name: 'Workspace B' }, label: 'Create B' },
  });
  expect(created.status()).toBe(201);
  const bState = await created.json();
  expect(bState.projectId).not.toBe(aState.projectId);
  expect(bState.project.name).toBe('Workspace B');

  const stale = await putProject(request, token, aState, { ...aState.project, name: 'Stale overwrite' });
  expect(stale.status()).toBe(409);

  const switched = await request.post(`/api/projects/${aState.projectId}/activate`, {
    headers: auth(token),
    data: { globalRevision: bState.revision, currentProjectId: bState.projectId,
      currentProject: { ...bState.project, name: 'Workspace B latest' }, revision: bState.revision },
  });
  expect(switched.ok()).toBe(true);
  const restoredA = await switched.json();
  expect(restoredA.projectId).toBe(aState.projectId);
  expect(restoredA.project.name).toBe('Workspace A');

  const entries = await (await request.get('/api/projects')).json();
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: aState.projectId, name: 'Workspace A', active: true }),
    expect.objectContaining({ id: bState.projectId, name: 'Workspace B latest', active: false }),
  ]));

  const pin = await request.put('/api/shelf', { headers: auth(token), data: { name: 'Legacy named copy', revision: aState.revision } });
  expect(pin.ok()).toBe(true);
  const shelf = await (await request.get('/api/shelf')).json();
  expect(shelf).toContainEqual({ name: 'Legacy named copy', revision: aState.revision });
  const historic = await (await request.get(`/api/history/${aState.revision}`)).json();
  expect(historic.project.name).toBe('Workspace A');
});
