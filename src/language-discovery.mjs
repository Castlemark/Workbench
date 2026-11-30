import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import sax from 'sax';
import { jsTsFile, javascriptTypescript } from './typescript-diagnostics.mjs';

export const dotnet = 'dotnet';
export const csharpFile = /\.cs$/i;
const solutionFile = /\.(?:sln|slnx)$/i;
const projectFile = /\.csproj$/i;
const ignored = new Set(['.git', 'node_modules', 'bin', 'obj']);
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

function slnxMembers(text) {
    const parser = sax.parser(true, { xmlns: true, strictEntities: true });
    const stack = [], members = [];
    let hasRoot = false;
    const malformed = () => { throw new Error('Invalid solution XML'); };
    parser.onerror = malformed;
    parser.ondoctype = malformed;
    parser.onopentag = tag => {
        const parent = stack.at(-1);
        if (!parent) {
            if (hasRoot || tag.name !== 'Solution' || tag.uri) malformed();
            hasRoot = true;
        }
        if (tag.local === 'Project') {
            const member = tag.attributes.Path?.value;
            if (tag.uri || !['Solution', 'Folder'].includes(parent) || !member?.trim()) malformed();
            members.push(member);
        }
        stack.push(tag.uri ? null : tag.name);
    };
    parser.onclosetag = () => stack.pop();
    parser.write(text).close();
    return hasRoot ? members : [];
}

function slnMembers(text) {
    const lines = text.trim().split(/\r?\n/);
    if (!/^Microsoft Visual Studio Solution File, Format Version \d+\.\d+$/.test(lines[0])) return [];
    const members = [];
    const guid = '\\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\}';
    const declaration = new RegExp(`^Project\\("(${guid})"\\)\\s*=\\s*"[^"]*"\\s*,\\s*"([^"]+)"\\s*,\\s*"(${guid})"$`, 'i');
    const folderTypes = new Set(['{2150e333-8fdc-42a3-9474-1a3956d46de8}', '{66a26720-8fb5-11d2-aa7e-00c04f688dde}']);
    const seen = new Set();
    let block, section;
    for (const raw of lines.slice(1)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        if (section) {
            if (line === `End${block}Section`) section = false;
            else if (!line.includes('=')) return [];
        } else if (block) {
            if (line === `End${block}`) block = undefined;
            else if (line.startsWith(`${block}Section(`) && line.includes(') =')) section = true;
            else return [];
        } else if (line.startsWith('Project(')) {
            const entry = declaration.exec(line);
            if (!entry || seen.has(entry[3].toLowerCase())) return [];
            seen.add(entry[3].toLowerCase());
            if (!folderTypes.has(entry[1].toLowerCase())) members.push(entry[2]);
            block = 'Project';
        } else if (line === 'Global') block = 'Global';
        else if (!/^(?:Minimum)?VisualStudioVersion\s*=/.test(line)) return [];
    }
    return block ? [] : members;
}

async function solutionMembers(root, solution) {
    try {
        const full = path.join(root, solution);
        const text = await readFile(full, 'utf8');
        const members = /\.slnx$/i.test(solution) ? slnxMembers(text) : slnMembers(text);
        return members.filter(member => !path.win32.isAbsolute(member) && !path.posix.isAbsolute(member) && !/^[a-z]:/i.test(member))
            .map(member => relative(root, path.resolve(path.dirname(full), member.replaceAll('\\', '/'))));
    } catch {
        // Keep the solution selectable, but don't hide projects based on unreadable or invalid contents.
        return [];
    }
}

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
    const key = name => process.platform === 'win32' ? name.toLowerCase() : name;
    const represented = new Set();
    if (!languagesOnly) for (const solution of solutions)
        for (const member of await solutionMembers(root, solution)) represented.add(key(member));
    return { root, languages, sources: sources.sort(), omittedFiles: omittedFiles.sort(),
        candidates: solutions.concat(projects.filter(project => !represented.has(key(project)))).sort() };
}
