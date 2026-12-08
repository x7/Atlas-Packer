import { crc32 } from './zip.js';

let gl = null;

function webgl() {
    if (!gl) {
        gl = document.createElement('canvas').getContext('webgl2', { premultipliedAlpha: false });
    }

    return gl;
}

function readTexture(ctx, bitmap) {
    const texture = ctx.createTexture();
    ctx.bindTexture(ctx.TEXTURE_2D, texture);
    ctx.pixelStorei(ctx.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    ctx.pixelStorei(ctx.UNPACK_FLIP_Y_WEBGL, false);
    ctx.pixelStorei(ctx.UNPACK_COLORSPACE_CONVERSION_WEBGL, ctx.NONE);
    ctx.texImage2D(ctx.TEXTURE_2D, 0, ctx.RGBA, ctx.RGBA, ctx.UNSIGNED_BYTE, bitmap);
    const fb = ctx.createFramebuffer();
    ctx.bindFramebuffer(ctx.FRAMEBUFFER, fb);
    ctx.framebufferTexture2D(ctx.FRAMEBUFFER, ctx.COLOR_ATTACHMENT0, ctx.TEXTURE_2D, texture, 0);
    const data = new Uint8Array(bitmap.width * bitmap.height * 4);
    ctx.readPixels(0, 0, bitmap.width, bitmap.height, ctx.RGBA, ctx.UNSIGNED_BYTE, data);
    ctx.bindFramebuffer(ctx.FRAMEBUFFER, null);
    ctx.deleteFramebuffer(fb);
    ctx.deleteTexture(texture);

    return data;
}

function readCanvas(bitmap) {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);

    return new Uint8Array(ctx.getImageData(0, 0, bitmap.width, bitmap.height).data.buffer);
}

function fitsTexture(ctx, bitmap) {
    if(!ctx || ctx.isContextLost()) {
        return false;
    }

    const max = ctx.getParameter(ctx.MAX_TEXTURE_SIZE);

    return bitmap.width <= max && bitmap.height <= max;
}

export async function decode(file) {
    const bitmap = await createImageBitmap(file, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const ctx = webgl();
    const data = fitsTexture(ctx, bitmap) ? readTexture(ctx, bitmap) : readCanvas(bitmap);
    const ret = { width: bitmap.width, height: bitmap.height, data };
    bitmap.close();

    return ret;
}

export function premultiply(image) {
    const { data } = image;
    for(let idx = 0; idx < data.length; idx += 4) {
        const alpha = data[idx + 3] / 255;
        data[idx] = Math.round(data[idx] * alpha);
        data[idx + 1] = Math.round(data[idx + 1] * alpha);
        data[idx + 2] = Math.round(data[idx + 2] * alpha);
    }
}

export function blank(width, height) {
    return { width, height, data: new Uint8Array(width * height * 4) };
}

export function blit(src, sx, sy, w, h, dst, dx, dy) {
    for (let row = 0; row < h; row++) {
        const from = ((sy + row) * src.width + sx) * 4;
        dst.data.set(src.data.subarray(from, from + w * 4), ((dy + row) * dst.width + dx) * 4);
    }
}

export function turnRegion(src, region, clockwise) {
    const { x, y, width, height } = region;
    const out = blank(height, width);
    for(let row = 0; row < height; row++) {
        for(let col = 0; col < width; col++) {
            const from = ((y + row) * src.width + x + col) * 4;
            const tx = clockwise ? height - 1 - row : row;
            const ty = clockwise ? col : width - 1 - col;
            out.data.set(src.data.subarray(from, from + 4), (ty * out.width + tx) * 4);
        }
    }

    return out;
}

export function stretch(src, sx, sy, w, h, dst, dx, dy, dw, dh) {
    for (let row = 0; row < dh; row++) {
        for (let col = 0; col < dw; col++) {
            const from = ((sy + (h === 1 ? 0 : row)) * src.width + sx + (w === 1 ? 0 : col)) * 4;
            dst.data.set(src.data.subarray(from, from + 4), ((dy + row) * dst.width + dx + col) * 4);
        }
    }
}

const AROUND = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];

function neighbours(idx, w, h) {
    const x = idx % w;
    const y = (idx - x) / w;
    const ret = [];
    for(const [dx, dy] of AROUND) {
        const nx = x + dx;
        const ny = y + dy;
        if(nx >= 0 && ny >= 0 && nx < w && ny < h) {
            ret.push(ny * w + nx);
        }
    }

    return ret;
}

function averageOf(data, spots) {
    const ret = [0, 0, 0];
    for(const pos of spots) {
        ret[0] += data[pos];
        ret[1] += data[pos + 1];
        ret[2] += data[pos + 2];
    }

    return ret.map((sum) => Math.round(sum / spots.length));
}

// clear pixels around a sprite take the colour of their solid neighbours, alpha stays 0 so nothing
// visible changes, but linear filtering blends towards the sprite's colour instead of black
export function bleed(page, area, layers) {
    const { w, h } = area;
    const at = (idx) => ((area.y + Math.floor(idx / w)) * page.width + area.x + idx % w) * 4;
    const known = new Uint8Array(w * h);
    for(let idx = 0; idx < known.length; idx++) {
        known[idx] = page.data[at(idx) + 3] > 0 ? 1 : 0;
    }

    const unknownAround = (list) => [...new Set(list.flatMap((idx) => neighbours(idx, w, h)))].filter((idx) => !known[idx]);
    let edge = [...known.keys()].filter((idx) => !known[idx] && neighbours(idx, w, h).some((other) => known[other]));
    for(let layer = 0; layer < layers && edge.length; layer++) {
        const colours = edge.map((idx) => averageOf(page.data, neighbours(idx, w, h).filter((other) => known[other]).map(at)));
        edge.forEach((idx, pos) => page.data.set(colours[pos], at(idx)));
        edge.forEach((idx) => {
            known[idx] = 1;
        });
        edge = unknownAround(edge);
    }
}

function weights(srcLen, dstLen) {
    const ratio = srcLen / dstLen;

    return Array.from({ length: dstLen }, (_, idx) => {
        const start = idx * ratio;
        const end = start + ratio;
        const taps = [];
        for (let pos = Math.floor(start); pos < Math.min(srcLen, Math.ceil(end)); pos++) {
            taps.push([pos, Math.min(end, pos + 1) - Math.max(start, pos)]);
        }

        return taps;
    });
}

function resampleAxis(src, width, height, dstLen, horizontal) {
    const taps = weights(horizontal ? width : height, dstLen);
    const outW = horizontal ? dstLen : width;
    const outH = horizontal ? height : dstLen;
    const out = new Float32Array(outW * outH * 4);
    for (let y = 0; y < outH; y++) {
        for (let x = 0; x < outW; x++) {
            const from = horizontal ? (pos) => (y * width + pos) * 4 : (pos) => (pos * width + x) * 4;
            average(src, taps[horizontal ? x : y], from, out, (y * outW + x) * 4);
        }
    }

    return out;
}

function average(src, list, from, out, at) {
    let total = 0;
    for (const [pos, weight] of list) {
        const idx = from(pos);
        out[at] += src[idx] * weight;
        out[at + 1] += src[idx + 1] * weight;
        out[at + 2] += src[idx + 2] * weight;
        out[at + 3] += src[idx + 3] * weight;
        total += weight;
    }
    for (let ch = 0; ch < 4; ch++) {
        out[at + ch] /= total;
    }
}

function scaledSize(image, factor) {
    return { outW: Math.max(1, Math.round(image.width * factor)), outH: Math.max(1, Math.round(image.height * factor)) };
}

function nearest(image, factor) {
    const { outW, outH } = scaledSize(image, factor);
    const ret = blank(outW, outH);
    for(let y = 0; y < outH; y++) {
        const sy = Math.min(image.height - 1, Math.floor((y + 0.5) * image.height / outH));
        for(let x = 0; x < outW; x++) {
            const sx = Math.min(image.width - 1, Math.floor((x + 0.5) * image.width / outW));
            const from = (sy * image.width + sx) * 4;
            ret.data.set(image.data.subarray(from, from + 4), (y * outW + x) * 4);
        }
    }

    return ret;
}

export function scale(image, factor, mode = 'smooth') {
    if(mode === 'fast') {
        return nearest(image, factor);
    }

    const { outW, outH } = scaledSize(image, factor);
    const pre = new Float32Array(image.data.length);
    for (let idx = 0; idx < pre.length; idx += 4) {
        const alpha = image.data[idx + 3] / 255;
        pre[idx] = image.data[idx] * alpha;
        pre[idx + 1] = image.data[idx + 1] * alpha;
        pre[idx + 2] = image.data[idx + 2] * alpha;
        pre[idx + 3] = image.data[idx + 3];
    }
    const wide = resampleAxis(pre, image.width, image.height, outW, true);
    const done = resampleAxis(wide, outW, image.height, outH, false);
    const ret = blank(outW, outH);
    for (let idx = 0; idx < done.length; idx += 4) {
        const alpha = done[idx + 3];
        const back = alpha > 0 ? 255 / alpha : 0;
        ret.data[idx] = Math.round(done[idx] * back);
        ret.data[idx + 1] = Math.round(done[idx + 1] * back);
        ret.data[idx + 2] = Math.round(done[idx + 2] * back);
        ret.data[idx + 3] = Math.round(alpha);
    }

    return ret;
}

export function toCanvas(image) {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.length), image.width, image.height), 0, 0);

    return canvas;
}

function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) {
        return a;
    }

    return pb <= pc ? b : c;
}

const PREDICT = [
    () => 0,
    (left) => left,
    (left, up) => up,
    (left, up) => (left + up) >> 1,
    (left, up, corner) => paeth(left, up, corner),
];

function filterWith(predict, data, rowLen, y) {
    const row = y * rowLen;
    const prev = row - rowLen;
    const buf = new Uint8Array(rowLen);
    let score = 0;
    for (let idx = 0; idx < rowLen; idx++) {
        const left = idx >= 4 ? data[row + idx - 4] : 0;
        const up = y > 0 ? data[prev + idx] : 0;
        const corner = idx >= 4 && y > 0 ? data[prev + idx - 4] : 0;
        buf[idx] = data[row + idx] - predict(left, up, corner);
        score += buf[idx] < 128 ? buf[idx] : 256 - buf[idx];
    }

    return { buf, score };
}

function filterRow(data, rowLen, y, out, outPos) {
    let best = null;
    PREDICT.forEach((predict, type) => {
        const tmp = filterWith(predict, data, rowLen, y);
        if (!best || tmp.score < best.score) {
            best = { ...tmp, type };
        }
    });
    out[outPos] = best.type;
    out.set(best.buf, outPos + 1);
}

function chunk(type, body) {
    const ret = new Uint8Array(12 + body.length);
    const view = new DataView(ret.buffer);
    view.setUint32(0, body.length);
    for (let idx = 0; idx < 4; idx++) {
        ret[4 + idx] = type.charCodeAt(idx);
    }
    ret.set(body, 8);
    view.setUint32(8 + body.length, crc32(ret.subarray(4, 8 + body.length)));

    return ret;
}

async function deflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));

    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function encodePng(image) {
    const rowLen = image.width * 4;
    const raw = new Uint8Array((rowLen + 1) * image.height);
    for (let y = 0; y < image.height; y++) {
        filterRow(image.data, rowLen, y, raw, y * (rowLen + 1));
    }
    const head = new Uint8Array(13);
    const view = new DataView(head.buffer);
    view.setUint32(0, image.width);
    view.setUint32(4, image.height);
    head.set([8, 6, 0, 0, 0], 8);
    const parts = [
        new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', head),
        chunk('IDAT', await deflate(raw)),
        chunk('IEND', new Uint8Array(0)),
    ];

    return new Uint8Array(await new Blob(parts).arrayBuffer());
}
