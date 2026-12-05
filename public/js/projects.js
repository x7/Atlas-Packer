const API = '/api/projects';

async function call(url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(body.error || `${res.status} ${res.statusText}`);
    }

    return body;
}

function json(method, body) {
    return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function encodePath(rel) {
    return rel.split('/').map(encodeURIComponent).join('/');
}

export function listProjects() {
    return call(API);
}

export function loadProject(id) {
    return call(`${API}/${id}`).catch(() => null);
}

export function createProject(name) {
    return call(API, json('POST', { name }));
}

export function saveProject(id, meta) {
    return call(`${API}/${id}`, json('PUT', meta));
}

export function renameProject(id, name) {
    return call(`${API}/${id}/rename`, json('POST', { name }));
}

export function revealProject(id) {
    return call(`${API}/${id}/reveal`, { method: 'POST' });
}

export function duplicateProject(id) {
    return call(`${API}/${id}/duplicate`, { method: 'POST' });
}

export function deleteProject(id) {
    return call(`${API}/${id}`, { method: 'DELETE' });
}

export function putFile(id, area, rel, data) {
    return call(`${API}/${id}/${area}/${encodePath(rel)}`, { method: 'PUT', body: data });
}

export function clearOutput(id) {
    return call(`${API}/${id}/output`, { method: 'DELETE' });
}

export async function fetchSprite(id, rel) {
    const res = await fetch(`${API}/${id}/sprites/${encodePath(rel)}`);
    if (!res.ok) {
        throw new Error('missing ' + rel);
    }

    return res.blob();
}

export function thumbUrl(project) {
    return `${API}/${project.id}/thumb.png?v=${project.updated}`;
}

export function watchProject(id) {
    return call(`${API}/${id}/watch`);
}
