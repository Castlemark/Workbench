using System;
using System.Collections.Generic;
using System.Collections.Immutable;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.Build.Construction;
using Microsoft.Build.Evaluation;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.Text;
using NuGet.Versioning;

static class Program
{
    static void Main(string[] args)
    {
        var format = args[0];
        AssemblyLoadContext.Default.Resolving += (context, name) =>
        {
            var directory = name.Name is "Microsoft.Build" or "Microsoft.Build.Framework" or
                "Microsoft.Build.Utilities.Core" or "Microsoft.NET.StringTools" ? args[1] : format;
            var file = Path.Combine(directory, name.Name + ".dll");
            return File.Exists(file) ? context.LoadFromAssemblyPath(file) : null;
        };
        try { Analyze(args); }
        catch (Exception error) { Write(new { reason = error.GetBaseException().Message }); }
    }

    internal static void Write(object value) => Console.WriteLine(JsonSerializer.Serialize(value));

    [MethodImpl(MethodImplOptions.NoInlining)]
    static void Analyze(string[] args)
    {
        using var analysis = new Analysis(args[1], args[2], args[3], args[9], args[10].Split(',').Select(int.Parse).ToHashSet());
        analysis.Run(args[4], args[5], args[6], long.Parse(args[7]), long.Parse(args[8]));
    }
}

sealed partial class Analysis : IDisposable
{
    static readonly StringComparer Paths = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
    const int Limit = 100;
    readonly string root, packs, sdkAnalyzerDirectory;
    readonly AdhocWorkspace workspace;
    readonly ProjectCollection evaluation;
    readonly Dictionary<string, ProjectId> loaded = new(Paths);
    readonly HashSet<string> omittedProjects = new(Paths), omittedFiles = new(Paths), files = new(Paths);
    readonly List<string> failures = new();
    readonly HashSet<string> missingGenerated = new(Paths);
    sealed record RestorePlan(string framework, object packages, List<string> projects);
    readonly Dictionary<string, RestorePlan> restorePlans = new();
    sealed record RestoreResult(string[] References, string Reason);
    readonly Dictionary<string, RestoreResult> restored;
    readonly HashSet<int> assetsVersions;

    public Analysis(string sdk, string packs, string root, string restoreFile, HashSet<int> assetsVersions)
    {
        this.root = root;
        this.packs = packs;
        this.assetsVersions = assetsVersions;
        sdkAnalyzerDirectory = Path.Combine(sdk, "Sdks", "Microsoft.NET.Sdk", "analyzers");
        restored = File.Exists(restoreFile)
            ? JsonSerializer.Deserialize<Dictionary<string, RestoreResult>>(File.ReadAllText(restoreFile),
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            : new();
        workspace = new AdhocWorkspace(MefHostServices.Create(MefHostServices.DefaultAssemblies
            .Concat(new[] { typeof(CSharpCompilationOptions).Assembly, Assembly.Load("Microsoft.CodeAnalysis.CSharp.Workspaces") })
            .Distinct()));
        // The helper directory has no external SDK resolvers.
        // Only the toolset and SDK import paths point to the installed SDK.
        evaluation = new ProjectCollection(new Dictionary<string, string> {
            ["DesignTimeBuild"] = "true", ["BuildingInsideVisualStudio"] = "true",
            ["BuildProjectReferences"] = "false", ["MSBuildEnableWorkloadResolver"] = "false",
            ["ImportProjectExtensionProps"] = "false", ["ImportProjectExtensionTargets"] = "false"
        });
        evaluation.AddToolset(new Toolset("Current", sdk, evaluation, null));
    }

    public void Dispose()
    {
        workspace.Dispose();
        evaluation.Dispose();
    }

    string Relative(string file) => Path.GetRelativePath(root, file).Replace('\\', '/');
    bool Inside(string file)
    {
        var relative = Relative(file);
        return !Path.IsPathRooted(relative) && !relative.Split('/').Any(part => part == ".." || Paths.Equals(part, ".git"));
    }

    // Do not load linked source or project files that can escape the active project.
    bool Saved(string file)
    {
        if (!Inside(file) || !File.Exists(file)) return false;
        for (var entry = file; !Paths.Equals(entry, root); entry = Path.GetDirectoryName(entry))
            if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0) return false;
        return true;
    }

    string Label(string file) => Inside(file) ? Relative(file) : "(outside active project)";

    IEnumerable<string> Projects(string candidate)
    {
        var full = Path.Combine(root, candidate);
        if (!Saved(full)) throw new InvalidOperationException("The selected solution or project is not a saved file in the active project.");
        if (candidate.EndsWith(".sln", StringComparison.OrdinalIgnoreCase))
            return SolutionFile.Parse(full).ProjectsInOrder.Where(p => p.ProjectType != SolutionProjectType.SolutionFolder)
                .Select(p => p.AbsolutePath).ToArray();
        if (candidate.EndsWith(".slnx", StringComparison.OrdinalIgnoreCase))
        {
            var solution = XDocument.Load(full);
            if (solution.Root?.Name != "Solution" || solution.DocumentType != null)
                throw new InvalidOperationException("The selected solution XML is not supported.");
            return solution.Descendants("Project").Select(project =>
            {
                var name = (string)project.Attribute("Path");
                if ((project.Parent?.Name != "Solution" && project.Parent?.Name != "Folder") || string.IsNullOrWhiteSpace(name))
                    throw new InvalidOperationException("The selected solution has an invalid project entry.");
                return Path.Combine(Path.GetDirectoryName(full), name.Replace('\\', Path.DirectorySeparatorChar));
            }).ToArray();
        }
        return new[] { full };
    }

    public void Run(string candidate, string target, string operation, long line, long column)
    {
        foreach (var file in Projects(candidate)) Load(Path.GetFullPath(file));
        if (operation != "diagnostics")
        {
            var (navigation, truncated) = Navigate(target, operation, line, column);
            Program.Write(new { projects = loaded.Keys.Select(Relative).OrderBy(x => x).ToArray(), files,
                navigation, truncated, omittedFiles, omittedProjects, restorePlans, partial = missingGenerated.Count != 0, reason = Reason() });
            return;
        }
        var diagnostics = new List<object>();
        var unique = new HashSet<string>();
        foreach (var project in workspace.CurrentSolution.Projects)
        {
            var compilation = project.GetCompilationAsync().GetAwaiter().GetResult();
            foreach (var issue in compilation.GetDiagnostics())
            {
                if (issue.Severity is not (DiagnosticSeverity.Error or DiagnosticSeverity.Warning)) continue;
                var location = issue.Location;
                var source = location.SourceTree?.FilePath;
                var file = !string.IsNullOrEmpty(source) && Inside(source) ? Relative(source) : null;
                if (target.Length != 0 && file != null && !Paths.Equals(target, file)) continue;
                var position = location.IsInSource ? location.GetLineSpan().StartLinePosition : default;
                var item = new { file, line = file == null ? (int?)null : position.Line + 1,
                    column = file == null ? (int?)null : position.Character + 1, code = issue.Id,
                    severity = issue.Severity.ToString().ToLowerInvariant(), message = issue.GetMessage() };
                if (diagnostics.Count <= Limit && unique.Add(JsonSerializer.Serialize(item))) diagnostics.Add(item);
            }
        }
        Program.Write(new { projects = loaded.Keys.Select(Relative).OrderBy(x => x).ToArray(), files,
            diagnostics = diagnostics.Take(Limit), truncated = diagnostics.Count > Limit, omittedFiles, omittedProjects,
            restorePlans, partial = missingGenerated.Count != 0, reason = Reason() });
    }

    string Reason()
    {
        var failure = failures.FirstOrDefault();
        if (missingGenerated.Count == 0) return failure;
        var generated = $"{missingGenerated.OrderBy(name => name, Paths).First()}: generated source may be missing; offline analysis does not run generators, analyzers or project targets.";
        return failure == null ? generated : $"{failure} {generated}";
    }

    ProjectId Load(string file)
    {
        if (loaded.TryGetValue(file, out var existing)) return existing;
        if (omittedProjects.Contains(Label(file))) return null;
        if (!Saved(file) || !file.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase))
        {
            omittedProjects.Add(Label(file));
            return null;
        }
        // Mark while walking references so circular or failed loads are never silently accepted.
        omittedProjects.Add(Label(file));
        try
        {
            var project = evaluation.LoadProject(file);
            string Property(string name) => project.GetPropertyValue(name);
            var framework = Property("TargetFramework");
            if (!Version.TryParse(framework.StartsWith("net", StringComparison.Ordinal) ? framework.Substring(3) : "", out var version) ||
                version.Major < 5 || Property("TargetFrameworks").Length != 0)
                throw new InvalidOperationException("Only single-target .NET 5+ C# projects are supported by offline analysis.");
            var references = project.GetItems("FrameworkReference").Select(item => item.EvaluatedInclude)
                .Concat(new[] { "Microsoft.NETCore.App" }).Distinct()
                .SelectMany(name => FrameworkReferences(name, framework)).ToList();
            foreach (var reference in project.GetItems("Reference"))
            {
                var hint = reference.GetMetadataValue("HintPath");
                var local = hint.Length == 0 ? null : Path.GetFullPath(hint, Path.GetDirectoryName(file));
                if (local == null || !Saved(local))
                    throw new InvalidOperationException("An assembly reference could not be resolved locally.");
                references.Add(MetadataReference.CreateFromFile(local,
                    MetadataReferenceProperties.Assembly.WithAliases(ReferenceAliases(reference))));
            }
            var packageReferences = PackageReferences(project, framework, out var packageGenerated);
            var generated = packageGenerated || project.GetItems("Analyzer").Any(item => !SdkDiagnosticAnalyzer(item)) ||
                project.GetItems("RazorComponent").Count != 0 || project.GetItems("RazorGenerate").Count != 0 ||
                (Enabled(Property("UsingMicrosoftNETSdkRazor")) && project.GetItems("Content").Any(item =>
                    Path.GetExtension(item.EvaluatedInclude) is ".razor" or ".cshtml"));
            var projectReferences = new List<ProjectReference>();
            foreach (var item in project.GetItems("ProjectReference"))
            {
                if (item.GetMetadataValue("OutputItemType").Equals("Analyzer", StringComparison.OrdinalIgnoreCase))
                {
                    generated = true;
                    continue;
                }
                if (item.GetMetadataValue("ReferenceOutputAssembly").Equals("false", StringComparison.OrdinalIgnoreCase)) continue;
                var dependency = Load(item.GetMetadataValue("FullPath"));
                if (dependency == null) throw new InvalidOperationException("A referenced project could not be loaded.");
                if (evaluation.GetLoadedProjects(item.GetMetadataValue("FullPath")).Any(p => p.GetItems("PackageReference").Count != 0))
                    throw new InvalidOperationException("Package references inherited through project references are not supported.");
                projectReferences.Add(new ProjectReference(dependency, ReferenceAliases(item)));
            }
            if (packageReferences == null) throw new InvalidOperationException("NuGet packages have not been restored.");
            references.AddRange(packageReferences.Select(file => MetadataReference.CreateFromFile(file)));

            var symbols = Split(Property("DefineConstants")).AsEnumerable();
            if (!Enabled(Property("DisableImplicitFrameworkDefines")))
                symbols = symbols.Concat(FrameworkDefines(project, version));
            var lang = LanguageVersion.Default;
            if (!LanguageVersionFacts.TryParse(Property("LangVersion"), out lang) && Property("LangVersion").Length != 0)
                throw new InvalidOperationException("The installed Roslyn does not recognize this project's C# language version.");
            var nullable = Enum.TryParse<NullableContextOptions>(Property("Nullable"), true, out var option) ? option : NullableContextOptions.Disable;
            var output = Property("OutputType").ToLowerInvariant() switch {
                "exe" => OutputKind.ConsoleApplication, "winexe" => OutputKind.WindowsApplication, _ => OutputKind.DynamicallyLinkedLibrary
            };
            var specific = new Dictionary<string, ReportDiagnostic>();
            foreach (var warning in Split(Property("WarningsAsErrors"))) specific[WarningId(warning)] = ReportDiagnostic.Error;
            foreach (var warning in Split(Property("WarningsNotAsErrors"))) specific[WarningId(warning)] = ReportDiagnostic.Warn;
            foreach (var warning in Split(Property("NoWarn"))) specific[WarningId(warning)] = ReportDiagnostic.Suppress;
            var options = new CSharpCompilationOptions(output, allowUnsafe: Enabled(Property("AllowUnsafeBlocks")),
                checkOverflow: Enabled(Property("CheckForOverflowUnderflow")), nullableContextOptions: nullable,
                generalDiagnosticOption: Enabled(Property("TreatWarningsAsErrors")) ? ReportDiagnostic.Error : ReportDiagnostic.Default,
                specificDiagnosticOptions: specific, warningLevel: int.TryParse(Property("WarningLevel"), out var level) ? level : 4);
            var parse = new CSharpParseOptions(lang, preprocessorSymbols: symbols.Distinct());
            var id = ProjectId.CreateNewId();
            var name = Path.GetFileNameWithoutExtension(file);
            var assembly = Property("AssemblyName");
            var documents = new List<DocumentInfo>();
            var sourceFiles = new HashSet<string>(Paths);
            foreach (var item in project.GetItems("Compile"))
            {
                var source = item.GetMetadataValue("FullPath");
                if (!sourceFiles.Add(source)) continue;
                if (!Saved(source)) { omittedFiles.Add(Label(source)); continue; }
                try
                {
                    var text = File.ReadAllText(source);
                    generated |= !generated && UsesKnownGenerator(text, parse);
                    documents.Add(Document(id, source, text));
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException) { omittedFiles.Add(Label(source)); }
            }
            var usings = project.GetItems("Using").Select(item =>
            {
                var alias = item.GetMetadataValue("Alias");
                var prefix = alias.Length != 0 ? alias + " = " : Enabled(item.GetMetadataValue("Static")) ? "static " : "";
                return $"global using {prefix}{item.EvaluatedInclude};";
            }).Distinct().ToArray();
            if (usings.Length != 0)
                documents.Add(Document(id, "", string.Join("\n", usings)));
            workspace.AddProject(ProjectInfo.Create(id, VersionStamp.Create(), name, assembly.Length == 0 ? name : assembly,
                LanguageNames.CSharp, filePath: file, compilationOptions: options, parseOptions: parse,
                documents: documents, projectReferences: projectReferences, metadataReferences: references));
            files.UnionWith(documents.Where(doc => doc.FilePath.Length != 0).Select(doc => Relative(doc.FilePath)));
            loaded.Add(file, id);
            if (generated) missingGenerated.Add(Label(file));
            omittedProjects.Remove(Label(file));
            return id;
        }
        catch (Exception error)
        {
            failures.Add($"{Label(file)}: {error.GetBaseException().Message}");
            return null;
        }
    }

    bool SdkDiagnosticAnalyzer(ProjectItem item)
    {
        var file = item.GetMetadataValue("FullPath");
        return Paths.Equals(Path.GetDirectoryName(file), sdkAnalyzerDirectory) &&
            Path.GetFileName(file) is "Microsoft.CodeAnalysis.NetAnalyzers.dll" or "Microsoft.CodeAnalysis.CSharp.NetAnalyzers.dll";
    }

    static IEnumerable<string> FrameworkDefines(Microsoft.Build.Evaluation.Project project, Version target)
    {
        const string prefix = ".NETCoreApp,Version=v";
        var supported = project.GetItems("SupportedNETCoreAppTargetFramework").Select(item => item.EvaluatedInclude)
            .Where(item => item.StartsWith(prefix, StringComparison.Ordinal))
            .Select(item => Version.TryParse(item.Substring(prefix.Length), out var version) ? version : null)
            .Where(version => version != null).ToArray();
        if (project.GetPropertyValue("TargetFrameworkIdentifier") != ".NETCoreApp" ||
            project.GetPropertyValue("TargetFrameworkVersion").TrimStart('v', 'V') != target.ToString() ||
            project.GetPropertyValue("TargetPlatformIdentifier").Length != 0 || !supported.Contains(target))
            throw new InvalidOperationException("The evaluated target framework's SDK defines are not supported by offline analysis.");
        yield return "NET";
        yield return "NETCOREAPP";
        yield return $"NET{target.Major}_{target.Minor}";
        foreach (var version in supported.Where(version => version <= target))
            yield return $"{(version.Major < 5 ? "NETCOREAPP" : "NET")}{version.Major}_{version.Minor}_OR_GREATER";
    }

    static bool UsesKnownGenerator(string text, CSharpParseOptions options)
    {
        if (!text.Contains('[')) return false;
        return CSharpSyntaxTree.ParseText(text, options).GetRoot()
            .DescendantNodes().OfType<AttributeSyntax>().Any(attribute =>
                Regex.Replace(attribute.Name.GetLastToken().ValueText, "Attribute$", "") is
                    "GeneratedRegex" or "JsonSerializable" or "LibraryImport" or "GeneratedComInterface" or
                    "GeneratedComClass" or "LoggerMessage" or "OptionsValidator");
    }

    string[] PackageReferences(Microsoft.Build.Evaluation.Project project, string framework, out bool generated)
    {
        var items = project.GetItems("PackageReference");
        generated = false;
        if (items.Count == 0) return Array.Empty<string>();
        var local = LocalCompileAssets(project, framework, out generated);
        if (local != null) return local;
        if (Enabled(project.GetPropertyValue("ManagePackageVersionsCentrally")) ||
            Enabled(project.GetPropertyValue("RestorePackagesWithLockFile")) ||
            Enabled(project.GetPropertyValue("RestoreLockedMode")) ||
            File.Exists(Path.Combine(Path.GetDirectoryName(project.FullPath), "packages.lock.json")) ||
            project.GetPropertyValue("NuGetLockFilePath").Length != 0 ||
            project.GetItems("PackageDownload").Count != 0 ||
            project.GetPropertyValue("RuntimeIdentifier").Length != 0 ||
            project.GetPropertyValue("RuntimeIdentifiers").Length != 0)
            throw new InvalidOperationException("NuGet analysis restore does not support central versions, lock files, runtime identifiers or PackageDownload.");

        var packages = items.Select(item =>
        {
            var id = item.EvaluatedInclude;
            var version = item.GetMetadataValue("Version");
            var minimum = version.StartsWith("[") && version.EndsWith("]") ? version[1..^1] : version;
            if (!Regex.IsMatch(id, @"\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z") ||
                !Regex.IsMatch(minimum, @"\A[0-9]+(\.[0-9]+){1,3}(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?\z") ||
                new[] { "IncludeAssets", "ExcludeAssets", "PrivateAssets", "Aliases", "VersionOverride", "GeneratePathProperty" }
                    .Any(name => item.GetMetadataValue(name).Length != 0))
                throw new InvalidOperationException("NuGet analysis restore requires literal package IDs, minimum or exact versions and default asset metadata.");
            return new { id, version };
        }).OrderBy(item => item.id, StringComparer.OrdinalIgnoreCase).ToArray();
        if (packages.Select(item => item.id).Distinct(StringComparer.OrdinalIgnoreCase).Count() != packages.Length)
            throw new InvalidOperationException("Duplicate package IDs are not supported by NuGet analysis restore.");
        var key = framework + ":" + string.Join(";", packages.Select(item => item.id + "/" + item.version));
        if (restored.TryGetValue(key, out var outcome))
        {
            if (outcome.Reason != null) throw new InvalidOperationException(outcome.Reason);
            return outcome.References;
        }
        if (!restorePlans.TryGetValue(key, out var plan))
            restorePlans.Add(key, plan = new(framework, packages, new()));
        plan.projects.Add(Relative(project.FullPath));
        return null;
    }

    string[] LocalCompileAssets(Microsoft.Build.Evaluation.Project project, string framework, out bool generated)
    {
        generated = false;
        string Property(string name) => project.GetPropertyValue(name);
        try
        {
            if (Property("RuntimeIdentifier").Length != 0 || Property("RuntimeIdentifiers").Length != 0 ||
                project.GetItems("PackageDownload").Count != 0) return null;
            var directory = Path.GetDirectoryName(project.FullPath);
            var assets = Path.GetFullPath(Path.Combine(Property("MSBuildProjectExtensionsPath"), "project.assets.json"), directory);
            if (!Inside(assets) || !LocalPath(assets)) return null;
            using var document = JsonDocument.Parse(File.ReadAllText(assets));
            var data = document.RootElement;
            var restore = data.GetProperty("project").GetProperty("restore");
            if (!assetsVersions.Contains(data.GetProperty("version").GetInt32()) ||
                !Paths.Equals(restore.GetProperty("projectPath").GetString(), project.FullPath)) return null;
            var dependencies = data.GetProperty("project").GetProperty("frameworks").GetProperty(framework)
                .GetProperty("dependencies").EnumerateObject().ToDictionary(item => item.Name, item => item.Value, StringComparer.OrdinalIgnoreCase);
            var direct = project.GetItems("PackageReference");
            var requested = new Dictionary<string, VersionRange>(StringComparer.OrdinalIgnoreCase);
            if (direct.Count != dependencies.Count) return null;
            var central = Enabled(Property("ManagePackageVersionsCentrally"));
            foreach (var item in direct)
            {
                if (!dependencies.Remove(item.EvaluatedInclude, out var saved) ||
                    new[] { "IncludeAssets", "ExcludeAssets", "Aliases" }.Any(name => item.GetMetadataValue(name).Length != 0))
                    return null;
                var version = item.GetMetadataValue("VersionOverride");
                if (version.Length == 0) version = central
                    ? project.GetItems("PackageVersion").Single(entry =>
                        StringComparer.OrdinalIgnoreCase.Equals(entry.EvaluatedInclude, item.EvaluatedInclude)).GetMetadataValue("Version")
                    : item.GetMetadataValue("Version");
                var range = VersionRange.Parse(version);
                if (!range.Equals(VersionRange.Parse(saved.GetProperty("version").GetString()))) return null;
                requested.Add(item.EvaluatedInclude, range);
            }

            var lockPath = Property("NuGetLockFilePath");
            lockPath = Path.GetFullPath(lockPath.Length == 0 ? "packages.lock.json" : lockPath, directory);
            Dictionary<string, JsonElement> locked = null;
            if (!Inside(lockPath)) return null;
            if (LocalPath(lockPath))
            {
                using var lockDocument = JsonDocument.Parse(File.ReadAllText(lockPath));
                locked = lockDocument.RootElement.GetProperty("dependencies").GetProperty(framework).EnumerateObject()
                    .ToDictionary(item => item.Name, item => item.Value.Clone(), StringComparer.OrdinalIgnoreCase);
            }
            else if (Enabled(Property("RestoreLockedMode")) || Enabled(Property("RestorePackagesWithLockFile")) ||
                Property("NuGetLockFilePath").Length != 0) return null;

            var libraries = data.GetProperty("libraries");
            var folders = data.GetProperty("packageFolders").EnumerateObject().Select(item => item.Name).ToArray();
            var references = new List<string>();
            var resolved = new Dictionary<string, NuGetVersion>(StringComparer.OrdinalIgnoreCase);
            var transitive = new List<(string name, VersionRange range)>();
            var mayGenerate = false;
            foreach (var entry in data.GetProperty("targets").GetProperty(framework).EnumerateObject())
            {
                if (entry.Value.GetProperty("type").GetString() != "package") return null;
                var parts = entry.Name.Split('/');
                if (parts.Length != 2 || !Regex.IsMatch(parts[0], @"\A[A-Za-z0-9_][A-Za-z0-9_.-]*\z") ||
                    !NuGetVersion.TryParse(parts[1], out var version) || !resolved.TryAdd(parts[0], version)) return null;
                var library = libraries.GetProperty(entry.Name);
                var package = $"{parts[0].ToLowerInvariant()}/{version.ToNormalizedString().ToLowerInvariant()}";
                if (library.GetProperty("type").GetString() != "package" || library.GetProperty("path").GetString() != package) return null;
                if (locked != null && (!locked.Remove(parts[0], out var pinned) ||
                    !version.Equals(NuGetVersion.Parse(pinned.GetProperty("resolved").GetString())) ||
                    pinned.GetProperty("contentHash").GetString() != library.GetProperty("sha512").GetString())) return null;
                var inventory = library.GetProperty("files").EnumerateArray().Select(file => file.GetString()).ToHashSet(StringComparer.Ordinal);
                mayGenerate |= inventory.Any(file => Regex.IsMatch(file, @"^(analyzers|build(?:transitive|multitargeting)?|contentfiles)/", RegexOptions.IgnoreCase));
                if (entry.Value.TryGetProperty("dependencies", out var children))
                    transitive.AddRange(children.EnumerateObject().Select(item => (item.Name, VersionRange.Parse(item.Value.GetString()))));
                if (!entry.Value.TryGetProperty("compile", out var compile)) continue;
                foreach (var asset in compile.EnumerateObject())
                {
                    if (asset.Name.Split('/').Any(part => part is "" or "." or ".." || part.Contains('\\') || part.Contains(':')) ||
                        !inventory.Contains(asset.Name)) return null;
                    if (Path.GetFileName(asset.Name) == "_._") continue;
                    if (!Path.GetExtension(asset.Name).Equals(".dll", StringComparison.OrdinalIgnoreCase)) return null;
                    var assembly = folders.Where(IsLocalAbsolute)
                        .Select(folder => Path.Combine(folder, package, asset.Name)).FirstOrDefault(LocalPath);
                    if (assembly == null) return null;
                    references.Add(assembly);
                }
            }
            if (locked?.Count > 0 || requested.Select(item => (name: item.Key, range: item.Value)).Concat(transitive)
                .Any(item => !resolved.TryGetValue(item.name, out var version) || !item.range.Satisfies(version))) return null;
            generated = mayGenerate;
            return references.ToArray();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or
            KeyNotFoundException or ArgumentException or InvalidOperationException or FormatException or NotSupportedException)
        {
            return null;
        }
    }

    static bool IsLocalAbsolute(string file)
    {
        if (!Path.IsPathFullyQualified(file) || file.StartsWith(@"\\") || file.StartsWith("//")) return false;
        return !OperatingSystem.IsWindows() || new DriveInfo(Path.GetPathRoot(file)).DriveType == DriveType.Fixed;
    }

    static bool LocalPath(string file)
    {
        if (!IsLocalAbsolute(file)) return false;
        var root = Path.GetPathRoot(file);
        var current = root;
        foreach (var part in Path.GetRelativePath(root, file).Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar))
        {
            if (part is "" or "." or ".." || (OperatingSystem.IsWindows() && part.Contains(':'))) return false;
            current = Path.Combine(current, part);
            try { if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return false; }
            catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException) { return false; }
        }
        return File.Exists(file);
    }

    static DocumentInfo Document(ProjectId id, string file, string text) => DocumentInfo.Create(DocumentId.CreateNewId(id),
        file.Length == 0 ? "ImplicitUsings.g.cs" : Path.GetFileName(file), filePath: file,
        loader: TextLoader.From(TextAndVersion.Create(SourceText.From(text), VersionStamp.Create())));

    IEnumerable<PortableExecutableReference> FrameworkReferences(string name, string framework)
    {
        if (name != "Microsoft.NETCore.App" && name != "Microsoft.AspNetCore.App")
            throw new InvalidOperationException($"Framework reference {name} is not supported by offline analysis.");
        var directory = Path.Combine(packs, name + ".Ref");
        var prefix = framework.Substring(3) + ".";
        var refs = Directory.Exists(directory) ? Directory.EnumerateDirectories(directory)
            .Where(item => Path.GetFileName(item).StartsWith(prefix, StringComparison.Ordinal))
            .OrderByDescending(item => Version.TryParse(Path.GetFileName(item), out var version) ? version : new Version())
            .Select(item => Path.Combine(item, "ref", framework)).FirstOrDefault(Directory.Exists) : null;
        if (refs == null) throw new InvalidOperationException($"The local {name} reference pack for {framework} is missing.");
        return Directory.EnumerateFiles(refs, "*.dll").Select(file => MetadataReference.CreateFromFile(file));
    }

    static string[] Split(string text) => text.Split(new[] { ';', ',', ' ' }, StringSplitOptions.RemoveEmptyEntries);
    static ImmutableArray<string> ReferenceAliases(ProjectItem item) => Split(item.GetMetadataValue("Aliases")).ToImmutableArray();
    static bool Enabled(string value) => value.Equals("true", StringComparison.OrdinalIgnoreCase);
    static string WarningId(string value) => int.TryParse(value, out var code) ? $"CS{code:D4}" : value;
}
