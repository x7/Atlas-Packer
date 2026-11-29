import { pack } from './pack.js';
import { prepare, frameName } from './sprites.js';
import { blank, blit, stretch } from './pixels.js';

export const FORMATS = {
    phaser3: { label: 'Phaser 3 (multiatlas)', ext: 'json' },
    hash: { label: 'JSON Hash (TexturePacker)', ext: 'json' },
    array: { label: 'JSON Array (TexturePacker)', ext: 'json' },
};

export const IMAGE_TYPES = {
    png: { label: 'PNG (lossless)', mime: 'image/png' },
    webp: { label: 'WebP (lossy, smaller)', mime: 'image/webp' },
};

const APP = { app: 'Atlas Packer', version: '1.0.0' };

export function build(sprites, settings) {
    const extrude = settings.extrude;
    const items = new Map();
    for (const sprite of sprites) {
        const prep = prepare(sprite, settings);
        const name = frameName(sprite.path, settings);
        const key = settings.dedupe ? prep.hash : 'sprite' + sprite.id;
        const member = { name, id: sprite.id, prep };
        if (items.has(key)) {
            items.get(key).members.push(member);
            continue;
        }
        items.set(key, {
            members: [member], prep, sprite,
            width: prep.trim.width + extrude * 2 + settings.padding,
            height: prep.trim.height + extrude * 2 + settings.padding,
        });
    }
    const pages = pack([...items.values()], settings).map((page) => ({
        width: page.width,
        height: page.height,
        frames: page.frames.map(({ item, x, y }) => ({
            members: item.members, names: item.members.map((member) => member.name), ids: item.members.map((member) => member.id),
            prep: item.prep, sprite: item.sprite, x: x + extrude, y: y + extrude,
        })),
    }));

    return { pages, stats: stats(sprites, pages) };
}

function stats(sprites, pages) {
    const frames = pages.flatMap((page) => page.frames);
    const used = frames.reduce((sum, frame) => sum + frame.prep.trim.width * frame.prep.trim.height, 0);
    const total = pages.reduce((sum, page) => sum + page.width * page.height, 0);
    const before = sprites.reduce((sum, sprite) => sum + sprite.width * sprite.height, 0);

    return {
        sprites: sprites.length,
        frames: frames.length,
        duplicates: sprites.length - frames.length,
        pages: pages.length,
        fill: total ? used / total : 0,
        pixels: total,
        sourcePixels: before,
    };
}

function extrudeEdges(page, frame, extrude) {
    const { image, trim } = frame.prep;
    const { x, y } = frame;
    const w = trim.width;
    const h = trim.height;
    const right = trim.x + w - 1;
    const bottom = trim.y + h - 1;
    const strips = [
        [trim.x, trim.y, w, 1, x, y - extrude, w, extrude],
        [trim.x, bottom, w, 1, x, y + h, w, extrude],
        [trim.x, trim.y, 1, h, x - extrude, y, extrude, h],
        [right, trim.y, 1, h, x + w, y, extrude, h],
        [trim.x, trim.y, 1, 1, x - extrude, y - extrude, extrude, extrude],
        [right, trim.y, 1, 1, x + w, y - extrude, extrude, extrude],
        [trim.x, bottom, 1, 1, x - extrude, y + h, extrude, extrude],
        [right, bottom, 1, 1, x + w, y + h, extrude, extrude],
    ];
    for (const [sx, sy, sw, sh, dx, dy, dw, dh] of strips) {
        stretch(image, sx, sy, sw, sh, page, dx, dy, dw, dh);
    }
}

export function renderPage(page, settings) {
    const out = blank(page.width, page.height);
    for (const frame of page.frames) {
        const { image, trim } = frame.prep;
        if (settings.extrude > 0) {
            extrudeEdges(out, frame, settings.extrude);
        }
        blit(image, trim.x, trim.y, trim.width, trim.height, out, frame.x, frame.y);
    }

    return out;
}

export function imageName(settings, index, count) {
    const ext = settings.imageType === 'webp' ? 'webp' : 'png';

    return count > 1 || settings.format === 'phaser3' ? `${settings.name}${index}.${ext}` : `${settings.name}.${ext}`;
}

export function dataName(settings, index, count) {
    return settings.format !== 'phaser3' && count > 1 ? `${settings.name}${index}.json` : `${settings.name}.json`;
}

function frameEntry(frame, member) {
    const { trim, sourceW, sourceH } = member.prep;

    return {
        filename: member.name,
        frame: { x: frame.x, y: frame.y, w: trim.width, h: trim.height },
        rotated: false,
        trimmed: trim.width !== sourceW || trim.height !== sourceH,
        spriteSourceSize: { x: trim.x, y: trim.y, w: trim.width, h: trim.height },
        sourceSize: { w: sourceW, h: sourceH },
    };
}

function pageEntries(page) {
    return page.frames.flatMap((frame) => frame.members.map((member) => frameEntry(frame, member)))
        .sort((a, b) => a.filename.localeCompare(b.filename, undefined, { numeric: true }));
}

function meta(settings, page, index, count) {
    return { ...APP, image: imageName(settings, index, count), format: 'RGBA8888', size: { w: page.width, h: page.height }, scale: String(settings.scale) };
}

export function dataFiles(pages, settings) {
    const count = pages.length;
    if (settings.format === 'phaser3') {
        const textures = pages.map((page, idx) => ({
            image: imageName(settings, idx, count), format: 'RGBA8888', size: { w: page.width, h: page.height }, scale: settings.scale,
            frames: pageEntries(page),
        }));

        return [{ name: dataName(settings, 0, count), text: JSON.stringify({ textures, meta: APP }, null, settings.prettyJson ? 2 : 0) }];
    }
    const toHash = (entries) => Object.fromEntries(entries.map(({ filename, ...rest }) => [filename, rest]));

    return pages.map((page, idx) => {
        const entries = pageEntries(page);
        const frames = settings.format === 'hash' ? toHash(entries) : entries;

        return { name: dataName(settings, idx, count), text: JSON.stringify({ frames, meta: meta(settings, page, idx, count) }, null, settings.prettyJson ? 2 : 0) };
    });
}

export function loaderCode(pages, settings) {
    const key = settings.name;
    const count = pages.length;
    const lines = ['// preload()'];
    if (settings.format === 'phaser3') {
        lines.push(`this.load.multiatlas('${key}', 'assets/${dataName(settings, 0, count)}', 'assets/');`);
    }
    if (settings.format !== 'phaser3') {
        lines.push(...pages.map((page, idx) => `this.load.atlas('${count > 1 ? key + idx : key}', 'assets/${imageName(settings, idx, count)}', 'assets/${dataName(settings, idx, count)}');`));
    }
    const sequences = findSequences(pages.flatMap((page) => page.frames.flatMap((frame) => frame.names)));
    if (sequences.length && (settings.format === 'phaser3' || count === 1)) {
        lines.push('', '// create()');
        lines.push(...sequences.map((seq) => animationLine(key, seq)));
    }

    return lines.join('\n');
}

function animationLine(key, seq) {
    const frames = `this.anims.generateFrameNames('${key}', { prefix: '${seq.prefix}', start: ${seq.start}, end: ${seq.end}, zeroPad: ${seq.pad}${seq.suffix ? `, suffix: '${seq.suffix}'` : ''} })`;

    return `this.anims.create({ key: '${seq.prefix.replace(/[_\-/. ]+$/, '') || key}', frames: ${frames}, frameRate: 12, repeat: -1 });`;
}

export function findSequences(names) {
    const groups = new Map();
    for (const name of names) {
        const match = name.match(/^(.*?)(\d+)(\.\w+)?$/);
        if (!match) {
            continue;
        }
        const [, prefix, digits, suffix = ''] = match;
        const key = `${prefix}|${suffix}`;
        const group = groups.get(key) || { prefix, suffix, digits: [] };
        group.digits.push(digits);
        groups.set(key, group);
    }

    return [...groups.values()].filter((group) => group.digits.length > 1).map((group) => {
        const numbers = group.digits.map(Number);
        const widths = new Set(group.digits.map((text) => text.length));
        const padded = widths.size === 1 && group.digits.some((text) => text.startsWith('0'));

        return {
            prefix: group.prefix, suffix: group.suffix, pad: padded ? group.digits[0].length : 0,
            start: Math.min(...numbers), end: Math.max(...numbers), count: numbers.length,
        };
    });
}
