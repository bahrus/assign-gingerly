// Resolves a little after it's spawned, so events can queue while it's pending.
// Once resolved, it has its own click listener, as a real enhancement would.
export class BeOnFixture extends EventTarget {
    handed = [];
    ownClicks = 0;
    resolved = false;
    constructor(enhancedElement, ctx, initVals) {
        super();
        this.enhancedElement = enhancedElement;
        this.ctx = ctx;
        this.initVals = initVals;
        setTimeout(() => {
            enhancedElement.addEventListener('click', () => this.ownClicks++);
            this.resolved = true;
            this.dispatchEvent(new Event('resolved'));
        }, 50);
    }
    takeSpawnEvent(record) {
        this.handed.push(record);
    }
}
