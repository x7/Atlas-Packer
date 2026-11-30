import { packRects } from './atlas.js';

// packing a few hundred sprites takes most of a second, doing it here keeps the page responsive
self.onmessage = ({ data }) => {
    const { id, rects, settings } = data;
    try {
        self.postMessage({ id, pages: packRects(rects, settings) });
    } catch (error) {
        self.postMessage({ id, error: error.message });
    }
};
