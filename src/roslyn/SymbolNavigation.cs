using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Text;

sealed partial class Analysis
{
    sealed record SourcePosition(string file, int line, int column);
    sealed record FileSymbol(string name, string kind, string file, int line, int column);

    static string Kind(ISymbol symbol) => (symbol is INamedTypeSymbol type ? type.TypeKind.ToString() : symbol.Kind.ToString())
        .ToLowerInvariant();

    static string Documentation(ISymbol symbol)
    {
        var xml = symbol.GetDocumentationCommentXml();
        if (string.IsNullOrEmpty(xml)) return "";
        try
        {
            var summary = XElement.Parse(xml).Element("summary")?.Value;
            return summary == null ? "" : string.Join(" ", summary.Split((char[])null, StringSplitOptions.RemoveEmptyEntries));
        }
        catch (XmlException) { return ""; }
    }

    SourcePosition Position(Location location)
    {
        var source = location.SourceTree?.FilePath;
        if (string.IsNullOrEmpty(source) || !Inside(source) || !files.Contains(Relative(source))) return null;
        var start = location.GetLineSpan().StartLinePosition;
        return new SourcePosition(Relative(source), start.Line + 1, start.Character + 1);
    }

    (object payload, bool truncated) Navigate(string target, string operation, long line, long column)
    {
        var solution = workspace.CurrentSolution;
        var documents = solution.GetDocumentIdsWithFilePath(Path.GetFullPath(target, root))
            .Select(solution.GetDocument).ToArray();
        if (operation == "file-symbols")
        {
            var symbols = documents.SelectMany(FileSymbols).Distinct().OrderBy(item => item.line)
                .ThenBy(item => item.column).Skip(PageOffset).Take(Limit + 1).ToArray();
            return (new { symbols = symbols.Take(Limit) }, symbols.Length > Limit);
        }

        int? offset = documents.Length == 0 ? null : Offset(documents[0].GetTextAsync().GetAwaiter().GetResult(), line, column);
        if (documents.Length > 0 && offset == null)
            return (new { reason = "The position is outside the saved source file." }, false);

        var locations = new List<SourcePosition>();
        foreach (var document in documents)
        {
            var symbol = SymbolFinder.FindSymbolAtPositionAsync(document, offset.Value).GetAwaiter().GetResult();
            if (symbol == null) continue;
            if (operation == "inspect")
            {
                var syntax = document.GetSyntaxRootAsync().GetAwaiter().GetResult();
                var token = syntax.FindToken(offset.Value);
                var position = Position(token.GetLocation());
                return (new { symbol = new { position.file, position.line, position.column, kind = Kind(symbol),
                    display = symbol.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat),
                    documentation = Documentation(symbol) } }, false);
            }
            else if (operation == "references")
            {
                var groups = SymbolFinder.FindReferencesAsync(symbol, solution).GetAwaiter().GetResult().ToArray();
                var declarations = groups.SelectMany(group => group.Definition.Locations).Concat(symbol.Locations)
                    .Select(Position).OfType<SourcePosition>().ToHashSet();
                locations.AddRange(groups.SelectMany(group => group.Locations)
                    .Select(reference => Position(reference.Location)).OfType<SourcePosition>()
                    .Where(position => !declarations.Contains(position)));
            }
            else
            {
                var definition = SymbolFinder.FindSourceDefinitionAsync(symbol, solution).GetAwaiter().GetResult();
                locations.AddRange((definition ?? symbol).Locations.Select(Position).OfType<SourcePosition>());
            }
        }
        if (operation == "inspect") return (new { symbol = (object)null }, false);
        var sorted = locations.Distinct().OrderBy(item => item.file, StringComparer.Ordinal)
            .ThenBy(item => item.line).ThenBy(item => item.column).Skip(PageOffset).Take(Limit + 1).ToArray();
        object payload = operation == "references" ? new { references = sorted.Take(Limit) }
            : new { definitions = sorted.Take(Limit) };
        return (payload, sorted.Length > Limit);
    }

    IEnumerable<FileSymbol> FileSymbols(Document document)
    {
        var model = document.GetSemanticModelAsync().GetAwaiter().GetResult();
        foreach (var node in model.SyntaxTree.GetRoot().DescendantNodes())
        {
            if (node is not (MemberDeclarationSyntax or LocalFunctionStatementSyntax) &&
                !(node is VariableDeclaratorSyntax && node.Parent?.Parent is BaseFieldDeclarationSyntax)) continue;
            var symbol = model.GetDeclaredSymbol(node);
            if (symbol == null) continue;
            foreach (var location in symbol.Locations)
            {
                if (location.SourceTree != node.SyntaxTree || !node.Span.Contains(location.SourceSpan)) continue;
                var position = Position(location);
                if (position != null)
                    yield return new FileSymbol(symbol.Name, Kind(symbol), position.file, position.line, position.column);
            }
        }
    }

    static int? Offset(SourceText text, long line, long column)
    {
        if (line < 1 || line > text.Lines.Count || column < 1) return null;
        var sourceLine = text.Lines[(int)line - 1];
        return column - 1 <= sourceLine.Span.Length ? sourceLine.Start + (int)(column - 1) : null;
    }
}
