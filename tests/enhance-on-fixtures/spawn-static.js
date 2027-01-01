// No lifecycleKeys: handed the events right after it's spawned.
export class BeStaticFixture {
    handed = [];
    constructor(enhancedElement) { this.enhancedElement = enhancedElement; }
    /** Finds the group for an event target: the element named by its data-group */
    static locate(target, matching, root) {
        const id = target.closest('[data-group]')?.dataset.group;
        return id ? root.querySelector(`#${id}`) : null;
    }
    takeSpawnEvent(record) { this.handed.push(record); }
}
