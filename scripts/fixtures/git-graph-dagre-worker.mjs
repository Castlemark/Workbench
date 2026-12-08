import { Graph, layout } from '/dagre.mjs';

// Keep whole-graph layout off the measured UI thread and bound it in the journey.
self.onmessage = ({ data: commits }) => {
    function measure(page) {
        const graph = new Graph().setGraph({ rankdir: 'TB', ranksep: 32, nodesep: 24 })
            .setDefaultEdgeLabel(() => ({}));
        for (const commit of page) {
            graph.setNode(commit.id, { width: 8, height: 8 });
            for (const parent of commit.parents) {
                if (!graph.hasNode(parent)) graph.setNode(parent, { width: 8, height: 8 });
                graph.setEdge(commit.id, parent);
            }
        }
        const start = performance.now();
        layout(graph);
        return { graph, ms: performance.now() - start };
    }
    const first = measure(commits.slice(0, 250));
    const second = measure(commits.slice(0, 500));
    let moved = 0;
    for (const commit of commits.slice(0, 250)) {
        const a = first.graph.node(commit.id);
        const b = second.graph.node(commit.id);
        if (a.x !== b.x || a.y !== b.y) moved++;
    }
    const result = { version: '3.1.4', firstPageMs: first.ms, secondPageMs: second.ms, moved };
    self.postMessage(result);
    try {
        const full = measure(commits);
        self.postMessage({ ...result, fullHistory: { layoutMs: full.ms, nodes: commits.length } });
    } catch (error) {
        self.postMessage({ ...result, fullHistory: { failed: `${error.name}: ${error.message}` } });
    }
};
