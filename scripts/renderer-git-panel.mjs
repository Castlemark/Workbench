import { app } from 'electron';
import { runPersistenceLifecycle } from './git-panel-persistence-journey.mjs';
import { runFilesPreview } from './git-panel-files-journey.mjs';
import { runChangesActions } from './git-panel-changes-journey.mjs';
import { runChangesReconciliation } from './git-panel-reconciliation-journey.mjs';
import { runLayoutMotionAccessibility } from './git-panel-layout-journey.mjs';

app.whenReady().then(async () => {
    const journeys = [
        ['persistence/lifecycle', runPersistenceLifecycle],
        ['Files/preview', runFilesPreview],
        ['Changes/actions', runChangesActions],
        ['Changes/reconciliation', runChangesReconciliation],
        ['layout/motion/accessibility', runLayoutMotionAccessibility]
    ];
    for (const desktopWindow of [true, false]) {
        for (const [name, run] of journeys) {
            await run(desktopWindow);
            console.log(`Git panel ${name} journey passed: ${desktopWindow ? 'desktop' : 'side tab'}`);
        }
    }
}).catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => app.exit(process.exitCode ?? 0));
