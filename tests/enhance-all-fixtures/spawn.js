// Records what enhanceAll's registration hands the spawned instance.
export class BeFixture {
    constructor(enhancedElement, ctx, initVals) {
        this.enhancedElement = enhancedElement;
        this.ctx = ctx;
        this.initVals = initVals;
    }
}
