#!/usr/bin/env node
const fs = require('fs');
const fsp = require('fs/promises');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');

const PUBLIC_DIR = path.join(__dirname, 'public');
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp',
};

const argv = process.argv.slice(2);

function arg(name, fallback) {
    const idx = argv.indexOf(name);

    return idx >= 0 ? argv[idx + 1] : fallback;
}

const port = Number(arg('--port', 8095));
const PROJECTS_DIR = path.resolve(arg('--projects', path.join(process.cwd(), 'projects')));

function inside(root, ...parts) {
    const ret = path.resolve(root, ...parts);

    return ret === root || ret.startsWith(root + path.sep) ? ret : null;
}

function send(response, status, body, type = 'application/json') {
    response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    response.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function fail(response, status, message) {
    send(response, status, { error: message });
}

async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) {
        chunks.push(chunk);
    }

    return Buffer.concat(chunks);
}

async function readJson(file) {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
}

async function exists(file) {
    return fsp.access(file).then(() => true, () => false);
}

function slugify(name) {
    return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';
}

async function freeFolder(name, except = null) {
    const base = slugify(name);
    let idx = 1;
    let id = base;
    while (id !== except && await exists(path.join(PROJECTS_DIR, id))) {
        idx++;
        id = `${base}-${idx}`;
    }

    return id;
}

function projectDir(id) {
    return /^[a-z0-9-]+$/.test(id || '') ? path.join(PROJECTS_DIR, id) : null;
}

async function walk(dir, prefix = '') {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    const nested = await Promise.all(entries.map((entry) => {
        const rel = prefix + entry.name;

        return entry.isDirectory() ? walk(path.join(dir, entry.name), rel + '/') : [rel];
    }));

    return nested.flat();
}

async function pruneSprites(dir, keep) {
    const spriteDir = path.join(dir, 'sprites');
    const wanted = new Set(keep);
    const stale = (await walk(spriteDir)).filter((rel) => !wanted.has(rel));
    await Promise.all(stale.map((rel) => fsp.rm(path.join(spriteDir, rel), { force: true })));
    await removeEmptyDirs(spriteDir);
}

async function removeEmptyDirs(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.filter((item) => item.isDirectory())) {
        const sub = path.join(dir, entry.name);
        await removeEmptyDirs(sub);
        await fsp.rmdir(sub).catch(() => {});
    }
}

async function writeFileIn(root, rel, data) {
    const file = inside(root, rel);
    if (!file) {
        throw new Error('bad path ' + rel);
    }
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, data);
}

async function listProjects(request, response) {
    const dirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
    const all = await Promise.all(dirs.filter((dir) => dir.isDirectory()).map(async (dir) => {
        const meta = await readJson(path.join(PROJECTS_DIR, dir.name, 'project.json')).catch(() => null);

        return meta && { id: dir.name, name: meta.name, created: meta.created, updated: meta.updated, summary: meta.summary };
    }));
    send(response, 200, { folder: PROJECTS_DIR, projects: all.filter(Boolean).sort((a, b) => b.updated - a.updated) });
}

async function getProject(request, response, dir, id) {
    const meta = await readJson(path.join(dir, 'project.json'));
    send(response, 200, { ...meta, id, folder: dir });
}

async function putProject(request, response, dir, id) {
    const body = JSON.parse(await readBody(request));
    await fsp.mkdir(dir, { recursive: true });
    const meta = { name: body.name, created: body.created, updated: Date.now(), settings: body.settings, summary: body.summary, sprites: body.sprites };
    await fsp.writeFile(path.join(dir, 'project.json'), JSON.stringify(meta, null, 2));
    if (body.thumb) {
        await fsp.writeFile(path.join(dir, 'thumb.png'), Buffer.from(body.thumb.replace(/^data:[^,]*,/, ''), 'base64'));
    }
    await pruneSprites(dir, body.sprites);
    send(response, 200, { id, folder: dir });
}

async function createProject(request, response) {
    const body = JSON.parse(await readBody(request));
    const id = await freeFolder(body.name || 'untitled');
    await fsp.mkdir(path.join(PROJECTS_DIR, id), { recursive: true });
    send(response, 200, { id, folder: path.join(PROJECTS_DIR, id) });
}

async function renameProject(request, response, dir, id) {
    const body = JSON.parse(await readBody(request));
    const next = await freeFolder(body.name, id);
    if (next !== id) {
        await fsp.rename(dir, path.join(PROJECTS_DIR, next));
    }
    send(response, 200, { id: next, folder: path.join(PROJECTS_DIR, next) });
}

async function deleteProject(request, response, dir) {
    await fsp.rm(dir, { recursive: true, force: true });
    send(response, 200, { ok: true });
}

async function projectFile(request, response, dir, area, rel) {
    const root = path.join(dir, area);
    if (request.method === 'DELETE' && !rel) {
        await fsp.rm(root, { recursive: true, force: true });
        send(response, 200, { ok: true });
        return;
    }
    if (request.method === 'PUT') {
        await writeFileIn(root, rel, await readBody(request));
        send(response, 200, { ok: true });
        return;
    }
    serveFile(response, inside(root, rel));
}

const PROJECT_ACTIONS = {
    'GET ': getProject,
    'PUT ': putProject,
    'DELETE ': deleteProject,
    'POST rename': renameProject,
};

async function api(request, response, pathname) {
    const parts = pathname.split('/').slice(3);
    if (!parts[0]) {
        const run = { GET: listProjects, POST: createProject }[request.method];
        return run ? run(request, response) : fail(response, 405, 'method not allowed');
    }
    const id = parts[0];
    const dir = projectDir(id);
    if (!dir) {
        return fail(response, 400, 'bad project id');
    }
    if (parts[1] === 'sprites' || parts[1] === 'output' || parts[1] === 'thumb.png') {
        const area = parts[1] === 'thumb.png' ? '' : parts[1];
        const rel = parts[1] === 'thumb.png' ? 'thumb.png' : parts.slice(2).join('/');
        return projectFile(request, response, dir, area, rel);
    }
    const action = PROJECT_ACTIONS[`${request.method} ${parts[1] || ''}`];
    if (!action) {
        return fail(response, 404, 'unknown route');
    }
    if (request.method !== 'PUT' && !await exists(dir)) {
        return fail(response, 404, 'no such project');
    }

    return action(request, response, dir, id);
}

function serveFile(response, file) {
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        send(response, 404, 'not found', 'text/plain');
        return;
    }
    response.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(response);
}

const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname.startsWith('/api/projects')) {
        api(request, response, pathname).catch((error) => fail(response, 500, error.message));
        return;
    }
    serveFile(response, inside(PUBLIC_DIR, pathname === '/' ? 'index.html' : '.' + pathname));
});

server.listen(port, '127.0.0.1', () => {
    const address = `http://127.0.0.1:${port}/`;
    console.log('Atlas Packer running at ' + address);
    console.log('Projects folder: ' + PROJECTS_DIR);
    if (argv.includes('--open')) {
        const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
        execFile(opener, [address], () => {});
    }
});
