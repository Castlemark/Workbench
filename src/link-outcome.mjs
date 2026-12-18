const formats = {
    'file-url': ['File URL', 'file://host/example.txt', 'Workbench needs a valid file URL for a local file.'],
    absolute: ['Absolute file path', '/example.txt', 'Workbench needs a valid absolute path to a local file.'],
    scheme: ['Custom URL scheme', 'example-scheme:resource', 'Workbench does not launch other apps from custom URL schemes.'],
    fragment: ['File link with a fragment', 'src/example.js#section', 'Workbench recognizes line citations and Markdown headings, but could not read this fragment.'],
    path: ['Local path', '../outside-project/example.txt', 'Workbench needs a valid local file path.']
};
const blockedMessages = {
    'remote-file': 'This link points to a file on another computer. Workbench only opens local files.',
    'outside-project': 'This link uses a parent-directory path. Use an absolute local path instead.',
    'git-metadata': 'This link points to Git metadata. Workbench does not open files inside .git.'
};

export function describeLinkOutcome({ status, reason, title, message, notice, label }) {
    if (status === 'ready') return { title, message: notice ?? label };
    if (status === 'unsupported') {
        const [type, example, explanation] = Object.hasOwn(formats, reason) ? formats[reason] : formats.path;
        const title = 'Link format not supported';
        return {
            title, message: `${type}. ${explanation}`,
            draft: {
                title: 'Unsupported link format in Workbench',
                body: `### What happened?\n\nWorkbench showed "${title}".\n\n### Link format\n\n${type} (synthetic example): \`${example}\`\n\n### Expected behavior\n\n<!-- Describe what the link should open. Do not include private paths or URLs. -->`
            }
        };
    }
    if (status === 'blocked') return {
        title: 'Link blocked', message: message ?? (Object.hasOwn(blockedMessages, reason)
            ? blockedMessages[reason] : 'Workbench cannot open this file.')
    };
    return {
        title: status === 'missing' ? 'File not found' : status === 'browser' ? 'Cannot open browser' : 'Cannot open document',
        message
    };
}
