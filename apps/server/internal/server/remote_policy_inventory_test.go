package server

import (
	"bytes"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// Inventory both directions: a new registration requires a policy decision,
// and a retired registration must disappear from the expectations.
func TestRemoteRouteInventoryMatchesSource(t *testing.T) {
	found := make(map[string]bool)
	for _, glob := range []string{"../compute/httpapi/*.go", "../githubreview/httpapi/*.go", "../compute/prepare/httpapi/*.go", "../compute/gateway/gateway.go", "../apps/http.go", "../cloudflare/httpapi/management.go"} {
		files, err := filepath.Glob(glob)
		if err != nil || len(files) == 0 {
			t.Fatalf("read %s: %v", glob, err)
		}
		for _, file := range files {
			if strings.HasSuffix(file, "_test.go") {
				continue
			}
			src, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			readMuxPatterns(t, file, src, found)
			for _, decl := range src.Decls {
				fn, ok := decl.(*ast.FuncDecl)
				if !ok {
					continue
				}
				switch {
				case strings.Contains(file, "/gateway/") && fn.Name.Name == "ServeHTTP":
					readGatewayRoutes(t, fn, found)
				case strings.Contains(file, "/prepare/") && fn.Name.Name == "New":
					readDispatch(t, fn, routeConstant(t, src, "prefix"), found)
				}
			}
		}
	}
	for pattern := range found {
		if _, classified := remoteRouteInventory[pattern]; !classified {
			t.Errorf("classify registered route %q in the remote ACL inventory", pattern)
		}
	}
	for pattern := range remoteRouteInventory {
		if !found[pattern] {
			t.Errorf("inventory route %q has no registration", pattern)
		}
	}
}

// Include the environment summary and info fallback served by the desktop
// gateway itself in the inventory exercised on both remote transports.
func readGatewayRoutes(t *testing.T, fn *ast.FuncDecl, found map[string]bool) {
	t.Helper()
	ast.Inspect(fn.Body, func(n ast.Node) bool {
		branch, ok := n.(*ast.IfStmt)
		if !ok {
			return true
		}
		cond := expression(t, branch.Cond)
		if !strings.Contains(cond, "r.URL.Path ==") {
			return true
		}
		if path, ok := strings.CutPrefix(cond, "r.URL.Path == "); ok {
			if len(branch.Body.List) > 0 {
				if guard, ok := branch.Body.List[0].(*ast.IfStmt); ok {
					if method, ok := strings.CutPrefix(expression(t, guard.Cond), "r.Method != http.Method"); ok {
						found[strings.ToUpper(method)+" "+strings.Trim(path, `"`)] = true
						return true
					}
				}
			}
		}
		if m := regexp.MustCompile(`^r\.Method == "([A-Z]+)" && r\.URL\.Path == "([^"]+)"$`).FindStringSubmatch(cond); m != nil {
			found[m[1]+" "+m[2]] = true
			return true
		}
		t.Fatalf("unrecognized gateway route guard %s", cond)
		return false
	})
}

func expression(t *testing.T, n ast.Node) string {
	t.Helper()
	var b bytes.Buffer
	if err := format.Node(&b, token.NewFileSet(), n); err != nil {
		t.Fatal(err)
	}
	return b.String()
}

func routeConstant(t *testing.T, file *ast.File, name string) string {
	t.Helper()
	obj := file.Scope.Lookup(name)
	if obj == nil {
		t.Fatalf("missing route prefix %s", name)
	}
	spec, ok := obj.Decl.(*ast.ValueSpec)
	if !ok || len(spec.Values) != 1 {
		t.Fatalf("unsupported declaration for route prefix %s", name)
	}
	return routeString(t, spec.Values[0])
}

func routeString(t *testing.T, expr ast.Expr) string {
	t.Helper()
	value, err := strconv.Unquote(expression(t, expr))
	if err != nil {
		t.Fatalf("expected a route string literal, got %s", expression(t, expr))
	}
	return value
}

func readMuxPatterns(t *testing.T, filename string, file *ast.File, found map[string]bool) {
	t.Helper()
	reviewMounts := map[string]bool{}
	isGitHubReview := strings.Contains(filename, "/githubreview/")
	ast.PreorderStack(file, nil, func(node ast.Node, stack []ast.Node) bool {
		call, ok := node.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || (sel.Sel.Name != "HandleFunc" && sel.Sel.Name != "Handle") {
			return true
		}
		for _, pattern := range expandPattern(t, call.Args[0], stack) {
			if isGitHubReview && (pattern == "/api/github-review" || pattern == "/api/github-review/") {
				// Outer mount points wrap the explicit routes registered in buildRoutes.
				reviewMounts[pattern] = true
				continue
			}
			found[strings.Replace(pattern, "/v1/", "/api/compute/", 1)] = true
		}
		return true
	})
	if isGitHubReview && len(reviewMounts) != 2 {
		t.Fatalf("missing GitHub Review mux registration: %v", reviewMounts)
	}
}

// Compute registers literals, concatenated bases, and action names from
// literal slices. Reject unknown forms so registrations cannot drop out.
func expandPattern(t *testing.T, expr ast.Expr, stack []ast.Node) []string {
	t.Helper()
	switch e := expr.(type) {
	case *ast.BasicLit:
		return []string{routeString(t, e)}
	case *ast.BinaryExpr:
		if e.Op == token.ADD {
			var patterns []string
			left, right := expandPattern(t, e.X, stack), expandPattern(t, e.Y, stack)
			for _, prefix := range left {
				for _, suffix := range right {
					patterns = append(patterns, prefix+suffix)
				}
			}
			return patterns
		}
	case *ast.Ident:
		for _, ancestor := range stack {
			loop, ok := ancestor.(*ast.RangeStmt)
			if !ok || loop.Value == nil || expression(t, loop.Value) != e.Name {
				continue
			}
			if values, ok := loop.X.(*ast.CompositeLit); ok {
				var actions []string
				for _, v := range values.Elts {
					actions = append(actions, routeString(t, v))
				}
				return actions
			}
		}
		if e.Obj != nil {
			switch decl := e.Obj.Decl.(type) {
			case *ast.AssignStmt:
				return expandPattern(t, decl.Rhs[0], stack)
			case *ast.ValueSpec:
				return expandPattern(t, decl.Values[0], stack)
			}
		}
	}
	t.Fatalf("unsupported mux registration expression %s", expression(t, expr))
	return nil
}

var (
	dispatchMethod = regexp.MustCompile(`r\.Method == http\.Method([A-Za-z]+)`)
	dispatchPath   = regexp.MustCompile(`path == ("[^"]*")`)
	dispatchPrefix = regexp.MustCompile(`^strings\.HasPrefix\(path, "([^"]*/)"\)$`)
	jobAction      = regexp.MustCompile(`parts\[1\] == "([^"]+)"`)
)

// Review and preparation dispatch on a relative path in ordinary Go
// switches. Read the method guarding each branch, including the nested GET
// switch and the jobs/{id} action dispatcher.
func readDispatch(t *testing.T, fn *ast.FuncDecl, prefix string, found map[string]bool) {
	t.Helper()
	ast.PreorderStack(fn.Body, nil, func(node ast.Node, stack []ast.Node) bool {
		var conds []ast.Expr
		switch n := node.(type) {
		case *ast.CaseClause:
			conds = n.List
		case *ast.IfStmt:
			guard := expression(t, n.Cond)
			if !dispatchMethod.MatchString(guard) {
				if !strings.Contains(guard, "path") && !strings.Contains(guard, "r.Method") {
					return true
				}
				// The preparation prefix check and final review response selection
				// do not dispatch requests. Inside a matched case, feature logic
				// can further select among paths already handled by that case.
				if guard == "path == r.URL.Path" || guard == `path == "/review-pr" || path == "/review-latest"` {
					return true
				}
				for _, parent := range stack {
					if _, ok := parent.(*ast.CaseClause); ok {
						return true
					}
				}
			}
			if dispatchMethod.FindString(guard) == guard {
				return true // method guard for a nested switch
			}
			conds = []ast.Expr{n.Cond}
		default:
			return true
		}
		for _, cond := range conds {
			guard := expression(t, cond)
			method := dispatchMethod.FindStringSubmatch(guard)
			if method == nil {
				if guard == `strings.HasPrefix(path, "jobs/")` && strings.HasSuffix(prefix, "/preparation/") {
					continue // jobs/ subroutes carry their own method
				}
				for _, parent := range stack {
					if branch, ok := parent.(*ast.IfStmt); ok {
						method = dispatchMethod.FindStringSubmatch(expression(t, branch.Cond))
						if method != nil {
							break
						}
					}
				}
			}
			if method == nil {
				t.Fatalf("missing method for %s branch %s", prefix, guard)
			}
			add := func(path string) { found[strings.ToUpper(method[1])+" "+prefix+path] = true }
			switch {
			case strings.HasPrefix(guard, `"`):
				add(routeString(t, cond))
			case strings.HasPrefix(guard, "len(parts)"):
				base := ""
				for _, parent := range stack {
					if branch, ok := parent.(*ast.CaseClause); ok && len(branch.List) == 1 {
						if m := dispatchPrefix.FindStringSubmatch(expression(t, branch.List[0])); m != nil {
							base = m[1] + "{id}"
						}
					}
				}
				if base == "" {
					t.Fatalf("missing job prefix for %s", guard)
				}
				if guard == `len(parts) == 1 && parts[0] != "" && `+method[0] {
					add(base)
					break
				}
				actions, ok := strings.CutPrefix(guard, `len(parts) == 2 && parts[0] != "" && `+method[0]+" && ")
				if !ok {
					t.Fatalf("unrecognized job dispatch %s", guard)
				}
				actions = strings.TrimSuffix(strings.TrimPrefix(actions, "("), ")")
				for action := range strings.SplitSeq(actions, " || ") {
					m := jobAction.FindStringSubmatch(action)
					if m == nil || m[0] != action {
						t.Fatalf("unrecognized job action %s", action)
					}
					add(base + "/" + m[1])
				}
			default:
				pathGuard := strings.TrimPrefix(guard, method[0]+" && ")
				pathGuard = strings.TrimSuffix(pathGuard, " && "+method[0])
				if m := dispatchPrefix.FindStringSubmatch(pathGuard); m != nil {
					add(m[1] + "{id}")
					break
				}
				alternatives := strings.TrimSuffix(strings.TrimPrefix(pathGuard, "("), ")")
				for path := range strings.SplitSeq(alternatives, " || ") {
					m := dispatchPath.FindStringSubmatch(path)
					if m == nil || m[0] != path {
						t.Fatalf("unrecognized %s dispatch %s", prefix, guard)
					}
					add(strings.Trim(m[1], `"`))
				}
			}
		}
		return true
	})
}

// The matrix exercises the server's ACL callbacks. Keep both production
// ingress constructors wired to those same callbacks.
func TestRemoteIngressPolicyWiring(t *testing.T) {
	for _, tc := range []struct{ file, options string }{
		{"remote.go", "access.MiddlewareOptions"},
		{"cloudflare_controller.go", "desktop.Options"},
	} {
		t.Run(tc.file, func(t *testing.T) {
			file, err := parser.ParseFile(token.NewFileSet(), tc.file, nil, 0)
			if err != nil {
				t.Fatal(err)
			}
			seen := false
			for node := range ast.Preorder(file) {
				options, ok := node.(*ast.CompositeLit)
				if !ok || options.Type == nil || expression(t, options.Type) != tc.options {
					continue
				}
				fields := map[string]string{}
				for _, field := range options.Elts {
					kv, ok := field.(*ast.KeyValueExpr)
					if ok {
						key := expression(t, kv.Key)
						if key == "AllowRoute" || key == "LocalOnlyRoute" {
							fields[key] = expression(t, kv.Value)
						}
					}
				}
				if fields["AllowRoute"] != "remoteRoute" || fields["LocalOnlyRoute"] != "remoteLocalOnlyRoute" {
					t.Errorf("%s uses unexpected ACL callbacks %v", tc.options, fields)
				}
				seen = true
			}
			if !seen {
				t.Fatalf("missing %s transport options", tc.options)
			}
		})
	}
}

var serverAPIRouteInventory = map[string]remoteAccessLevel{
	"GET /api/runtime":              remoteAccessDenied,
	"/api/compute/preparation/":     remoteAccessLocalOnly,
	"/api/compute/":                 remoteAccessDenied,
	"GET /api/remote/status":        remoteAccessLocalOnly,
	"PUT /api/remote":               remoteAccessLocalOnly,
	"GET /api/doctor":               remoteAccessLocalOnly,
	"POST /api/gc":                  remoteAccessLocalOnly,
	"/api/cloudflare-publications":  remoteAccessAllowed,
	"/api/cloudflare-publications/": remoteAccessAllowed,
	"GET /api/cloudflare/status":    remoteAccessLocalOnly,
	"PUT /api/cloudflare":           remoteAccessLocalOnly,
	"GET /api/connection":           remoteAccessAllowed,
	"GET /api/terminal/info":        remoteAccessAllowed,
	"GET /api/terminal":             remoteAccessAllowed,
}

func TestServerAPIRoutesHaveExplicitRemotePolicy(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("read server files: %v", err)
	}
	found := make(map[string]bool)
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") || file == "remote_policy.go" {
			continue
		}
		src, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		raw := make(map[string]bool)
		readMuxPatterns(t, file, src, raw)
		for pattern := range raw {
			if strings.Contains(pattern, "/api/") {
				found[pattern] = true
			}
		}
	}
	for pattern := range found {
		want, ok := serverAPIRouteInventory[pattern]
		if !ok {
			t.Errorf("classify server API route %q in serverAPIRouteInventory and remote_policy.go", pattern)
			continue
		}
		method, path, hasMethod := strings.Cut(pattern, " ")
		if !hasMethod {
			method, path = http.MethodGet, pattern
		}
		req := httptest.NewRequest(method, path, nil)
		if got := evaluateRemoteAccess(req); got != want {
			t.Errorf("evaluateRemoteAccess(%q) = %d, want %d", pattern, got, want)
		}
	}
	for pattern := range serverAPIRouteInventory {
		if !found[pattern] {
			t.Errorf("serverAPIRouteInventory route %q has no registration in package server", pattern)
		}
	}
}
