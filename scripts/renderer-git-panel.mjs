import { app } from 'electron';
import { runPersistenceLifecycle } from './git-panel-persistence-journey.mjs';
import { runFilesPreview } from './git-panel-files-journey.mjs';
import { runChangesActions } from './git-panel-changes-journey.mjs';
import { runChangesReconciliation } from './git-panel-reconciliation-journey.mjs';
import { runLayoutMotionAccessibility } from './git-panel-layout-journey.mjs';
import { runBranchManagement } from './git-panel-branches-journey.mjs';

app.whenReady().then(async () => {
    const journeys = [
        ['persistence/lifecycle', runPersistenceLifecycle],
        ['Files/preview', runFilesPreview],
        ['Changes/actions', runChangesActions],
        ['Changes/reconciliation', runChangesReconciliation],
        ['layout/motion/accessibility', runLayoutMotionAccessibility],
        ['Branches/actions', runBranchManagement]
    ];
    const filter = process.argv[2] === 'git-panel' ? undefined : process.argv[2];
    for (const desktopWindow of [true, false]) {
        for (const [name, run] of journeys) {
            if (filter && !name.startsWith(filter)) continue;
            await run(desktopWindow);
            console.log(`Git panel ${name} journey passed: ${desktopWindow ? 'desktop' : 'side tab'}`);
        }
    }
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
