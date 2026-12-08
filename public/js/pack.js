export const HEURISTICS = {
    'short-side': 'Best short side fit',
    'long-side': 'Best long side fit',
    area: 'Best area fit',
    'bottom-left': 'Bottom left',
    contact: 'Contact point',
};

const ORDERS = {
    area: (a, b) => b.width * b.height - a.width * a.height,
    'max-side': (a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height),
    height: (a, b) => b.height - a.height || b.width - a.width,
    width: (a, b) => b.width - a.width || b.height - a.height,
    perimeter: (a, b) => b.width + b.height - (a.width + a.height),
};

function overlaps(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function contains(outer, inner) {
    return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

function splitFree(free, used) {
    if (!overlaps(free, used)) {
        return [free];
    }
    const right = used.x + used.width;
    const bottom = used.y + used.height;
    const pieces = [
        used.x > free.x && { x: free.x, y: free.y, width: used.x - free.x, height: free.height },
        right < free.x + free.width && { x: right, y: free.y, width: free.x + free.width - right, height: free.height },
        used.y > free.y && { x: free.x, y: free.y, width: free.width, height: used.y - free.y },
        bottom < free.y + free.height && { x: free.x, y: bottom, width: free.width, height: free.y + free.height - bottom },
    ];

    return pieces.filter(Boolean);
}

function prune(rects) {
    const sorted = rects.slice().sort((a, b) => b.width * b.height - a.width * a.height);
    const kept = [];
    for (const rect of sorted) {
        if (!kept.some((big) => contains(big, rect))) {
            kept.push(rect);
        }
    }

    return kept;
}

function contactScore(bin, x, y, width, height) {
    const touch = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
    let ret = 0;
    ret += x === 0 || x + width === bin.width ? height : 0;
    ret += y === 0 || y + height === bin.height ? width : 0;
    for (const used of bin.used) {
        const sideBySide = used.x === x + width || used.x + used.width === x;
        const stacked = used.y === y + height || used.y + used.height === y;
        ret += sideBySide ? touch(used.y, used.y + used.height, y, y + height) : 0;
        ret += stacked ? touch(used.x, used.x + used.width, x, x + width) : 0;
    }

    return ret;
}

const SCORES = {
    'short-side': (bin, free, w, h) => [free.width - w, free.height - h].sort((a, b) => a - b),
    'long-side': (bin, free, w, h) => [free.width - w, free.height - h].sort((a, b) => b - a),
    area: (bin, free, w, h) => [free.width * free.height - w * h, Math.min(free.width - w, free.height - h)],
    'bottom-left': (bin, free, w, h) => [free.y + h, free.x],
    contact: (bin, free, w, h) => [-contactScore(bin, free.x, free.y, w, h), 0],
};

function better(a, b) {
    return !b || a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

function createBin(width, height) {
    return { width, height, free: [{ x: 0, y: 0, width, height }], used: [] };
}

function spotsFor(bin, width, height, heuristic, rotated) {
    return bin.free.filter((rect) => rect.width >= width && rect.height >= height)
        .map((free) => ({ x: free.x, y: free.y, width, height, rotated, score: SCORES[heuristic](bin, free, width, height) }));
}

function findSpot(bin, item, heuristic, rotate) {
    const spots = spotsFor(bin, item.width, item.height, heuristic, false);
    if(turns(item, rotate)) {
        spots.push(...spotsFor(bin, item.height, item.width, heuristic, true));
    }

    return spots.reduce((best, spot) => (better(spot.score, best && best.score) ? spot : best), null);
}

function turns(item, rotate) {
    return rotate && item.rotatable !== false && item.width !== item.height;
}

function placedWidth(frame) {
    return frame.rotated ? frame.item.height : frame.item.width;
}

function placedHeight(frame) {
    return frame.rotated ? frame.item.width : frame.item.height;
}

function fits(item, width, height, rotate) {
    if(item.width <= width && item.height <= height) {
        return true;
    }

    return turns(item, rotate) && item.height <= width && item.width <= height;
}

function place(bin, rect) {
    bin.used.push(rect);
    bin.free = prune(bin.free.flatMap((free) => splitFree(free, rect)));
}

function fillBin(items, width, height, heuristic, order, rotate) {
    const bin = createBin(width, height);
    const frames = [];
    let area = 0;
    for (const item of items.slice().sort(ORDERS[order])) {
        const spot = findSpot(bin, item, heuristic, rotate);
        if (!spot) {
            continue;
        }
        place(bin, { x: spot.x, y: spot.y, width: spot.width, height: spot.height });
        frames.push({ item, x: spot.x, y: spot.y, rotated: spot.rotated });
        area += item.width * item.height;
    }

    return { frames, area };
}

function extent(frames) {
    const width = Math.max(...frames.map((frame) => frame.x + placedWidth(frame)));
    const height = Math.max(...frames.map((frame) => frame.y + placedHeight(frame)));

    return { width, height };
}

function strategies(heuristic) {
    const heuristics = heuristic && heuristic !== 'auto' ? [heuristic] : Object.keys(HEURISTICS);

    return heuristics.flatMap((name) => Object.keys(ORDERS).map((order) => [name, order]));
}

function bestFill(items, width, height, heuristic, rotate) {
    let best = null;
    for (const [name, order] of strategies(heuristic)) {
        const fill = fillBin(items, width, height, name, order, rotate);
        if (!best || fill.area > best.area) {
            best = fill;
        }
    }

    return best;
}

function nextPot(value) {
    let ret = 1;
    while (ret < value) {
        ret *= 2;
    }

    return ret;
}

function largestPot(value) {
    let ret = 1;
    while(ret * 2 <= value) {
        ret *= 2;
    }

    return ret;
}

// pot and square pages get rounded up after packing, so shrink the limit first or they end up past the max
function roundTo4(value, up) {
    return (up ? Math.ceil(value / 4) : Math.floor(value / 4)) * 4;
}

function pageLimit(opts) {
    let width = opts.pot ? largestPot(opts.maxWidth) : opts.maxWidth;
    let height = opts.pot ? largestPot(opts.maxHeight) : opts.maxHeight;
    if(opts.multipleOf4) {
        width = roundTo4(width, false);
        height = roundTo4(height, false);
    }

    if(opts.square) {
        width = height = Math.min(width, height);
    }

    return { width, height };
}

function pageSize(frames, options) {
    const used = extent(frames);
    let width = used.width - options.padding + options.border * 2;
    let height = used.height - options.padding + options.border * 2;
    if (options.pot) {
        width = nextPot(width);
        height = nextPot(height);
    }
    if(options.multipleOf4) {
        width = roundTo4(width, true);
        height = roundTo4(height, true);
    }

    if (options.square) {
        width = height = Math.max(width, height);
    }

    return { width, height };
}

function trialSizes(items, maxWidth, maxHeight, rotate) {
    const total = items.reduce((sum, item) => sum + item.width * item.height, 0);
    const shortSide = (item) => Math.min(item.width, item.height);
    const minW = Math.max(...items.map((item) => (turns(item, rotate) ? shortSide(item) : item.width)));
    const minH = Math.max(...items.map((item) => (turns(item, rotate) ? shortSide(item) : item.height)));
    const steps = (min, max) => {
        const ret = new Set([max]);
        for (let size = 16; size < max; size = Math.ceil(size * 1.15)) {
            ret.add(Math.max(min, size));
        }

        return [...ret].filter((size) => size <= max);
    };
    const sizes = [];
    for (const width of steps(minW, maxWidth)) {
        sizes.push(...steps(minH, maxHeight).filter((height) => width * height >= total).map((height) => ({ width, height })));
    }

    const longSide = (size) => Math.max(size.width, size.height);

    return sizes.sort((a, b) => longSide(a) - longSide(b) || a.width * a.height - b.width * b.height);
}

function tightest(items, maxWidth, maxHeight, heuristic, rotate) {
    for (const size of trialSizes(items, maxWidth, maxHeight, rotate).slice(0, 60)) {
        const fill = bestFill(items, size.width, size.height, heuristic, rotate);
        if (fill.frames.length === items.length) {
            return fill;
        }
    }

    return null;
}

export function pack(items, options) {
    const opts = { maxWidth: 2048, maxHeight: 2048, border: 0, padding: 0, pot: false, square: false, fixed: false, multipleOf4: false, heuristic: 'auto', rotate: false, ...options };
    const limit = pageLimit(opts);
    const binWidth = limit.width - opts.border * 2 + opts.padding;
    const binHeight = limit.height - opts.border * 2 + opts.padding;
    const tooBig = items.filter((item) => !fits(item, binWidth, binHeight, opts.rotate));
    if (tooBig.length) {
        const why = limit.width !== opts.maxWidth || limit.height !== opts.maxHeight ? ` (the biggest ${opts.square ? 'square ' : ''}${opts.pot ? 'power of two ' : ''}${opts.multipleOf4 ? 'multiple of 4 ' : ''}page that fits in ${opts.maxWidth}×${opts.maxHeight})` : '';
        throw new Error(`${tooBig.length} sprite(s) are bigger than the ${limit.width}×${limit.height} page${why}`);
    }

    const pages = [];
    let remaining = items.slice();
    while (remaining.length) {
        const fill = tightest(remaining, binWidth, binHeight, opts.heuristic, opts.rotate) || bestFill(remaining, binWidth, binHeight, opts.heuristic, opts.rotate);
        const placed = new Set(fill.frames.map((frame) => frame.item));
        const frames = fill.frames.map((frame) => ({ ...frame, x: frame.x + opts.border, y: frame.y + opts.border }));
        pages.push({ ...(opts.fixed ? limit : pageSize(fill.frames, opts)), frames });
        remaining = remaining.filter((item) => !placed.has(item));
    }

    return pages;
}
