/**
 * Whether a value can be an enhanceOn root: a document, a shadow root (or other
 * document fragment), or an element.
 */
export function isEventRoot(value: unknown): value is Document | DocumentFragment | Element {
    return typeof Node !== 'undefined'
        && (value instanceof Element || value instanceof Document || value instanceof DocumentFragment);
}
