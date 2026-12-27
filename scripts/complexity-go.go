//go:build ignore

// Run with go run scripts/complexity-go.go from the repository root.
// Counts top-level functions and methods, including nested closure bodies.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

type function struct {
	File  string `json:"file"`
	Line  int    `json:"line"`
	Name  string `json:"name"`
	Score int    `json:"score"`
}

func complexity(body *ast.BlockStmt) int {
	score := 1
	ast.Inspect(body, func(node ast.Node) bool {
		switch n := node.(type) {
		case *ast.ForStmt, *ast.RangeStmt, *ast.IfStmt:
			score++
		case *ast.CommClause:
			if n.Comm != nil {
				score++
			}
		case *ast.CaseClause:
			if n.List != nil {
				score++
			}
		case *ast.BinaryExpr:
			if n.Op == token.LAND || n.Op == token.LOR {
				score++
			}
		}
		return true
	})
	return score
}

func main() {
	var functions []function
	visit := func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files := token.NewFileSet()
		file, err := parser.ParseFile(files, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			functions = append(functions, function{
				File: filepath.ToSlash(path), Line: files.Position(fn.Pos()).Line,
				Name: fn.Name.Name, Score: complexity(fn.Body),
			})
		}
		return nil
	}
	for _, dir := range []string{"cmd", "internal"} {
		if err := filepath.WalkDir(dir, visit); err != nil {
			log.Fatal(err)
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(functions); err != nil {
		log.Fatal(err)
	}
}
