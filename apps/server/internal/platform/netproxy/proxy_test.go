package netproxy

import (
	"net/http"
	"reflect"
	"testing"
)

func TestParseDarwinScutilProxy(t *testing.T) {
	input := `
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : ::1
}
`
	want := []string{
		"HTTP_PROXY=http://127.0.0.1:7890",
		"http_proxy=http://127.0.0.1:7890",
		"HTTPS_PROXY=http://[::1]:7891",
		"https_proxy=http://[::1]:7891",
	}
	if got := ParseDarwinScutilProxy(input); !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseDarwinScutilProxy() = %v, want %v", got, want)
	}
	if got := ParseDarwinScutilProxy("HTTPEnable : 0\nHTTPProxy : 127.0.0.1\nHTTPPort : 7890"); len(got) != 0 {
		t.Fatalf("expected disabled proxy to be ignored, got %v", got)
	}
	if got := ParseDarwinScutilProxy("HTTPEnable : 1\nHTTPProxy : bad/host\nHTTPPort : 7890"); len(got) != 0 {
		t.Fatalf("expected invalid host to be rejected, got %v", got)
	}
	if got := ParseDarwinScutilProxy("HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 70000"); len(got) != 0 {
		t.Fatalf("expected invalid port to be rejected, got %v", got)
	}
}

func TestParseDarwinScutilProxySOCKSAndExceptions(t *testing.T) {
	input := `
<dictionary> {
  ExceptionsList : <array> {
    0 : localhost
    1 : 127.*
    2 : *.local
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7890
  SOCKSProxy : 127.0.0.1
}
`
	want := []string{
		"HTTP_PROXY=http://127.0.0.1:7890",
		"http_proxy=http://127.0.0.1:7890",
		"NO_PROXY=localhost,127.*,*.local",
		"no_proxy=localhost,127.*,*.local",
	}
	if got := ParseDarwinScutilProxy(input); !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseDarwinScutilProxy() = %v, want %v", got, want)
	}
	socksOnly := "SOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 1080\n"
	wantSocks := []string{"ALL_PROXY=socks5://127.0.0.1:1080", "all_proxy=socks5://127.0.0.1:1080"}
	if got := ParseDarwinScutilProxy(socksOnly); !reflect.DeepEqual(got, wantSocks) {
		t.Fatalf("SOCKS-only = %v, want %v", got, wantSocks)
	}
}

func TestProxyFuncPrecedenceAndLoopbackBypass(t *testing.T) {
	prev := ConfiguredProxy()
	t.Cleanup(func() { SetConfiguredProxy(prev) })
	SetConfiguredProxy("http://global-proxy.invalid:8080")

	t.Setenv("HTTPS_PROXY", "")
	t.Setenv("https_proxy", "")
	t.Setenv("HTTP_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("ALL_PROXY", "")
	t.Setenv("all_proxy", "")

	req, err := http.NewRequest("GET", "https://api.github.com/repos/cofy-x/axv", nil)
	if err != nil {
		t.Fatal(err)
	}
	// Global configured proxy applies when env is empty.
	proxyURL, err := ProxyFunc("")(req)
	if err != nil || proxyURL == nil || proxyURL.String() != "http://global-proxy.invalid:8080" {
		t.Fatalf("got (%v, %v), want global configured proxy", proxyURL, err)
	}
	// Explicit argument overrides global configured proxy.
	proxyURL, err = ProxyFunc("socks5://explicit.invalid:1080")(req)
	if err != nil || proxyURL == nil || proxyURL.String() != "socks5://explicit.invalid:1080" {
		t.Fatalf("got (%v, %v), want explicit proxy", proxyURL, err)
	}
	// Environment variable wins over configured proxy.
	t.Setenv("HTTPS_PROXY", "http://env.invalid:9999")
	proxyURL, err = ProxyFunc("http://explicit.invalid:8080")(req)
	if err != nil || proxyURL == nil || proxyURL.String() != "http://env.invalid:9999" {
		t.Fatalf("got (%v, %v), want env proxy", proxyURL, err)
	}
	// Loopback destinations bypass configured fallback.
	t.Setenv("HTTPS_PROXY", "")
	localReq, _ := http.NewRequest("GET", "http://127.0.0.1:3001/api/health", nil)
	proxyURL, err = ProxyFunc("http://explicit.invalid:8080")(localReq)
	if err != nil || proxyURL != nil {
		t.Fatalf("expected loopback bypass, got (%v, %v)", proxyURL, err)
	}
	// Invalid proxy schemes are ignored cleanly.
	proxyURL, err = ProxyFunc("ftp://bad.invalid:21")(req)
	if err != nil || proxyURL != nil {
		t.Fatalf("expected unsupported scheme to be ignored, got (%v, %v)", proxyURL, err)
	}
}
