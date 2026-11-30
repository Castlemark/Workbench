using System;
using System.Collections.Generic;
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
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.Text;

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
        using var analysis = new Analysis(args[1], args[2], args[3], args[9]);
        analysis.Run(args[4], args[5], args[6], long.Parse(args[7]), long.Parse(args[8]));
    }
}

sealed partial class Analysis : IDisposable
{
    static readonly StringComparer Paths = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
    const int Limit = 100;
    readonly string root, packs;
    readonly AdhocWorkspace workspace;
    readonly ProjectCollection evaluation;
    readonly Dictionary<string, ProjectId> loaded = new(Paths);
    readonly HashSet<string> omittedProjects = new(Paths), omittedFiles = new(Paths), files = new(Paths);
    readonly List<string> failures = new();
    readonly Dictionary<string, object> restorePlans = new();
    sealed record RestoreResult(string[] References, string Reason);
    readonly Dictionary<string, RestoreResult> restored;

    public Analysis(string sdk, string packs, string root, string restoreFile)
    {
        this.root = root;
        this.packs = packs;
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
            return XDocument.Load(full).Descendants("Project").Select(p => (string)p.Attribute("Path"))
                .Select(name => Path.Combine(Path.GetDirectoryName(full), name.Replace('\\', Path.DirectorySeparatorChar))).ToArray();
        return new[] { full };
    }

    public void Run(string candidate, string target, string operation, long line, long column)
    {
        foreach (var file in Projects(candidate)) Load(Path.GetFullPath(file));
        if (operation != "diagnostics")
        {
            var (navigation, truncated) = Navigate(target, operation, line, column);
            Program.Write(new { projects = loaded.Keys.Select(Relative).OrderBy(x => x).ToArray(), files,
                navigation, truncated, omittedFiles, omittedProjects, restorePlans, reason = failures.FirstOrDefault() });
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
            restorePlans, reason = failures.FirstOrDefault() });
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
                references.Add(MetadataReference.CreateFromFile(local));
            }
            var packageReferences = PackageReferences(project, framework);
            var projectReferences = new List<ProjectReference>();
            foreach (var item in project.GetItems("ProjectReference"))
            {
                if (item.GetMetadataValue("ReferenceOutputAssembly").Equals("false", StringComparison.OrdinalIgnoreCase)) continue;
                var dependency = Load(item.GetMetadataValue("FullPath"));
                if (dependency == null) throw new InvalidOperationException("A referenced project could not be loaded.");
                if (evaluation.GetLoadedProjects(item.GetMetadataValue("FullPath")).Any(p => p.GetItems("PackageReference").Count != 0))
                    throw new InvalidOperationException("Package references inherited through project references are not supported.");
                projectReferences.Add(new ProjectReference(dependency));
            }
            if (packageReferences == null) throw new InvalidOperationException("NuGet packages have not been restored.");
            references.AddRange(packageReferences.Select(file => MetadataReference.CreateFromFile(file)));

            var symbols = Split(Property("DefineConstants")).AsEnumerable();
            if (!Enabled(Property("DisableImplicitFrameworkDefines")))
                symbols = symbols.Concat(new[] { "NET", "NETCOREAPP", $"NET{version.Major}_{version.Minor}", "NET5_0_OR_GREATER" })
                    .Concat(Enumerable.Range(5, version.Major - 4).Select(major => $"NET{major}_0_OR_GREATER"));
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
                try { documents.Add(Document(id, source, File.ReadAllText(source))); }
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
            omittedProjects.Remove(Label(file));
            return id;
        }
        catch (Exception error)
        {
            failures.Add($"{Label(file)}: {error.GetBaseException().Message}");
            return null;
        }
    }

    string[] PackageReferences(Microsoft.Build.Evaluation.Project project, string framework)
    {
        var items = project.GetItems("PackageReference");
        if (items.Count == 0) return Array.Empty<string>();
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
            if (version.StartsWith("[") && version.EndsWith("]")) version = version.Substring(1, version.Length - 2);
            if (!Regex.IsMatch(id, @"\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z") ||
                !Regex.IsMatch(version, @"\A[0-9]+(\.[0-9]+){1,3}(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?\z") ||
                new[] { "IncludeAssets", "ExcludeAssets", "PrivateAssets", "Aliases", "VersionOverride", "GeneratePathProperty" }
                    .Any(name => item.GetMetadataValue(name).Length != 0))
                throw new InvalidOperationException("NuGet analysis restore requires literal package IDs, pinned versions and default asset metadata.");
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
        restorePlans.TryAdd(key, new { framework, packages });
        return null;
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
    static bool Enabled(string value) => value.Equals("true", StringComparison.OrdinalIgnoreCase);
    static string WarningId(string value) => int.TryParse(value, out var code) ? $"CS{code:D4}" : value;
}
