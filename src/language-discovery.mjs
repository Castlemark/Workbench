import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';

export const dotnet = 'dotnet';
export const csharpFile = /\.cs$/i;
const solutionFile = /\.(?:sln|slnx)$/i;
const projectFile = /\.csproj$/i;
const ignored = new Set(['.git', 'node_modules', 'bin', 'obj']);
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

export async function savedSource(root, file) {
    const full = path.resolve(root, file);
    const name = relative(root, full);
    if (path.isAbsolute(file) || path.isAbsolute(name) || name === '..' || name.startsWith('../') ||
        name.split('/').some(part => ignored.has(part.toLowerCase()))) return null;
    try {
        const canonical = await realpath(full);
        const same = process.platform === 'win32' ? canonical.toLowerCase() === full.toLowerCase() : canonical === full;
        return same && (await stat(full)).isFile() ? relative(root, canonical) : null;
    } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        return null;
    }
}

export async function discoverLanguages(repo, { languagesOnly = false } = {}) {
    const root = await realpath(repo);
    const solutions = [], projects = [], sources = [], omittedFiles = [], languages = new Set();
    async function walk(directory) {
        for (const dirent of await readdir(directory, { withFileTypes: true })) {
            if (ignored.has(dirent.name.toLowerCase())) continue;
            const full = path.join(directory, dirent.name);
            const file = relative(root, full);
            if (dirent.isSymbolicLink()) omittedFiles.push(file);
            if (dirent.isDirectory()) await walk(full);
            if (dirent.isFile()) {
                if (jsTsFile.test(file) || /^(?:ts|js)config\.json$/i.test(dirent.name)) languages.add(javascriptTypescript);
                if (csharpFile.test(file)) sources.push(file);
                if (solutionFile.test(file)) solutions.push(file);
                if (projectFile.test(file)) projects.push(file);
                if (csharpFile.test(file) || solutionFile.test(file) || projectFile.test(file)) languages.add(dotnet);
            }
            if (languagesOnly && languages.size === 2) break;
        }
    }
    await walk(root);
    return { root, languages, sources: sources.sort(), omittedFiles: omittedFiles.sort(),
        candidates: (solutions.length ? solutions : projects).sort() };
}
