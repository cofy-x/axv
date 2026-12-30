// Package netproxy resolves outbound HTTP/SOCKS proxies consistently across
// environment variables, profile proxy_url, and macOS system proxy settings.
package netproxy

import (
	"context"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const systemProxyCacheTTL = 30 * time.Second

var (
	configuredMu    sync.RWMutex
	configuredProxy string

	systemCacheMu      sync.Mutex
	systemCacheAt      time.Time
	systemCacheEntries []string
)

// SetConfiguredProxy stores the profile's configured proxy_url (may be empty).
func SetConfiguredProxy(raw string) {
	configuredMu.Lock()
	configuredProxy = strings.TrimSpace(raw)
	configuredMu.Unlock()
}

// ConfiguredProxy returns the profile's configured proxy_url, if any.
func ConfiguredProxy() string {
	configuredMu.RLock()
	defer configuredMu.RUnlock()
	return configuredProxy
}

// ProxyFunc returns an http.Transport Proxy function using the precedence:
// environment variables -> explicit configured (or global ConfiguredProxy) -> macOS system proxy.
// Loopback destinations always bypass fallback proxies.
func ProxyFunc(configured string) func(*http.Request) (*url.URL, error) {
	return func(req *http.Request) (*url.URL, error) {
		if req == nil || req.URL == nil {
			return nil, nil
		}
		if envProxy := envProxyForURL(req.URL); envProxy != nil {
			return envProxy, nil
		}
		if proxyURL, err := http.ProxyFromEnvironment(req); err != nil || proxyURL != nil {
			return proxyURL, err
		}
		if isLoopbackHost(req.URL.Hostname()) {
			return nil, nil
		}
		candidate := strings.TrimSpace(configured)
		if candidate == "" {
			candidate = ConfiguredProxy()
		}
		if candidate != "" {
			return parseValidProxyURL(candidate)
		}
		if sys := SystemProxyURL(req.Context(), req.URL.Scheme); sys != "" {
			return parseValidProxyURL(sys)
		}
		return nil, nil
	}
}

func envProxyForURL(target *url.URL) *url.URL {
	if target == nil || matchesNoProxy(target.Hostname()) {
		return nil
	}
	var keys []string
	if strings.EqualFold(target.Scheme, "https") {
		keys = []string{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"}
	} else {
		keys = []string{"HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"}
	}
	for _, key := range keys {
		if val := strings.TrimSpace(os.Getenv(key)); val != "" {
			if parsed, _ := parseValidProxyURL(val); parsed != nil {
				return parsed
			}
		}
	}
	return nil
}

func matchesNoProxy(host string) bool {
	if host == "" {
		return false
	}
	noProxy := os.Getenv("NO_PROXY")
	if noProxy == "" {
		noProxy = os.Getenv("no_proxy")
	}
	if noProxy == "" {
		return false
	}
	lowerHost := strings.ToLower(strings.Trim(host, "[]"))
	for _, part := range strings.Split(noProxy, ",") {
		entry := strings.ToLower(strings.TrimSpace(part))
		if entry == "" {
			continue
		}
		if entry == "*" {
			return true
		}
		entry = strings.TrimPrefix(entry, ".")
		if lowerHost == entry || strings.HasSuffix(lowerHost, "."+entry) {
			return true
		}
	}
	return false
}

func isLoopbackHost(host string) bool {
	if host == "" {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}

func parseValidProxyURL(raw string) (*url.URL, error) {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return nil, nil
	}
	switch parsed.Scheme {
	case "http", "https", "socks5", "socks5h":
		return parsed, nil
	default:
		return nil, nil
	}
}

// SystemProxyEnv returns KEY=VALUE entries for enabled macOS HTTP/HTTPS system
// proxies, cached briefly to avoid spawning scutil on every request. Returns nil
// on non-darwin platforms or when scutil is unavailable.
func SystemProxyEnv(ctx context.Context) []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	systemCacheMu.Lock()
	if !systemCacheAt.IsZero() && time.Since(systemCacheAt) < systemProxyCacheTTL {
		out := append([]string(nil), systemCacheEntries...)
		systemCacheMu.Unlock()
		return out
	}
	systemCacheMu.Unlock()

	if ctx == nil {
		ctx = context.Background()
	}
	runCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(runCtx, "/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return nil
	}
	entries := ParseDarwinScutilProxy(string(out))

	systemCacheMu.Lock()
	systemCacheAt = time.Now()
	systemCacheEntries = append([]string(nil), entries...)
	systemCacheMu.Unlock()
	return entries
}

// SystemProxyURL returns the enabled macOS system proxy URL for scheme
// ("https" or "http"), falling back to the other when only one is configured.
func SystemProxyURL(ctx context.Context, scheme string) string {
	entries := SystemProxyEnv(ctx)
	if len(entries) == 0 {
		return ""
	}
	values := make(map[string]string, len(entries))
	for _, entry := range entries {
		k, v, ok := strings.Cut(entry, "=")
		if ok {
			values[k] = v
		}
	}
	if strings.EqualFold(scheme, "http") {
		if v := values["HTTP_PROXY"]; v != "" {
			return v
		}
		if v := values["HTTPS_PROXY"]; v != "" {
			return v
		}
		return values["ALL_PROXY"]
	}
	if v := values["HTTPS_PROXY"]; v != "" {
		return v
	}
	if v := values["HTTP_PROXY"]; v != "" {
		return v
	}
	return values["ALL_PROXY"]
}

// ParseDarwinScutilProxy extracts enabled, valid HTTP/HTTPS/SOCKS proxy entries
// and ExceptionsList (NO_PROXY) from `scutil --proxy` output. PAC and disabled
// entries are ignored.
func ParseDarwinScutilProxy(output string) []string {
	values := make(map[string]string)
	var exceptions []string
	inExceptions := false
	for _, line := range strings.Split(output, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "ExceptionsList") && strings.Contains(trimmed, "<array>") {
			inExceptions = true
			continue
		}
		if inExceptions {
			if trimmed == "}" {
				inExceptions = false
				continue
			}
			if _, val, ok := strings.Cut(trimmed, " : "); ok {
				entry := strings.TrimSpace(val)
				if entry != "" && !strings.ContainsAny(entry, ", \t\r\n") {
					exceptions = append(exceptions, entry)
				}
			}
			continue
		}
		key, value, ok := strings.Cut(line, " : ")
		if ok {
			values[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	result := []string{}
	for _, kind := range []string{"HTTP", "HTTPS"} {
		port, err := strconv.Atoi(values[kind+"Port"])
		host := values[kind+"Proxy"]
		if values[kind+"Enable"] != "1" || err != nil || port < 1 || port > 65535 || host == "" || strings.ContainsAny(host, "/@?# \t\r\n") {
			continue
		}
		proxy := (&url.URL{Scheme: "http", Host: net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))}).String()
		result = append(result, kind+"_PROXY="+proxy, strings.ToLower(kind)+"_proxy="+proxy)
	}
	if port, err := strconv.Atoi(values["SOCKSPort"]); len(result) == 0 && values["SOCKSEnable"] == "1" && err == nil && port >= 1 && port <= 65535 {
		if host := values["SOCKSProxy"]; host != "" && !strings.ContainsAny(host, "/@?# \t\r\n") {
			proxy := (&url.URL{Scheme: "socks5", Host: net.JoinHostPort(strings.Trim(host, "[]"), strconv.Itoa(port))}).String()
			result = append(result, "ALL_PROXY="+proxy, "all_proxy="+proxy)
		}
	}
	if len(exceptions) > 0 && len(result) > 0 {
		joined := strings.Join(exceptions, ",")
		result = append(result, "NO_PROXY="+joined, "no_proxy="+joined)
	}
	return result
}
