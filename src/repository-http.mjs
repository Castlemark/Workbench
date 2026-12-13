import { requireValue } from './errors.mjs';

export function repositoryReads(board, { searchParams, search }, background, preferences) {
    function query(fields, message, required) {
        requireValue([...searchParams.keys()].every(key => fields.includes(key)
            && searchParams.getAll(key).length === 1)
            && (!required || searchParams.has(required)), message);
        return Object.fromEntries(searchParams);
    }

    return {
        '/api/repository/revision': () => board.getRepositoryRevision(
            query(['oid', 'view'], 'Unsupported revision parameters.', 'oid')),
        '/api/repository/revision-content': () => board.getRepositoryRevisionContent(
            query(['oid', 'path'], 'Unsupported revision content parameters.')),
        '/api/repository/comparison': () => board.getRepositoryComparison(
            query(['from', 'to', 'path'], 'Unsupported comparison parameters.')),
        '/api/repository/content': () => board.getRepositoryContent(
            query(['path'], 'Provide exactly one repository file path.', 'path')),
        '/api/repository/diff': () => board.getRepositoryDiff(
            query(['path', 'side'], 'Unsupported diff parameters.')),
        '/api/repository/files': () => {
            requireValue(!search, 'Repository file listings do not accept parameters.');
            return board.getRepositoryFiles();
        },
        '/api/repository/history': () => board.getRepositoryHistory(
            query(['offset', 'version', 'branch', 'pattern', 'remotes'], 'Unsupported history parameters.')),
        '/api/repository': () => {
            requireValue(!search, 'Repository snapshots do not accept parameters.');
            return board.getRepositorySnapshot({ background });
        },
        ...(preferences?.loadGraph ? {
            '/api/git-history-display': async () => {
                const snapshot = await board.getRepositorySnapshot();
                return snapshot.state === 'available' ? { display: await preferences.loadGraph(snapshot.commonDirectory) } : {};
            }
        } : {})
    };
}
