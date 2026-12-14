package httpapi

import (
	"errors"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/control"
	guestproto "github.com/cofy-x/axv/apps/server/internal/guest/protocol"
	"github.com/cofy-x/axv/apps/server/internal/guest/sshkey"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpaccess"
	"github.com/cofy-x/axv/apps/server/internal/platform/httpx"
	"github.com/cofy-x/axv/apps/server/internal/platform/sshstream"
)

func registerGuestSSH(mux routeRegistrar, service *control.Service) {
	mux.HandleFunc("GET /v1/machines/{id}/ssh", func(w http.ResponseWriter, r *http.Request) {
		access, ok := accessMachine(service, w, r, true)
		if !ok {
			return
		}
		m, driver := access.Machine, access.Driver
		var result guestproto.SSHInfo
		if !guestJSON(w, r, m, driver, "GET", "/v1/ssh", nil, &result) {
			return
		}
		if result.Version != guestproto.Version || result.MachineID != m.ID || result.BootID == "" || result.User != "axv" {
			accessProblem(w, 503, "guest_identity_mismatch", "The guest SSH protocol or machine identity does not match.")
			return
		}
		if result.HostKey != "" {
			key, err := sshkey.Normalize(result.HostKey)
			if err != nil {
				accessProblem(w, 503, "guest_identity_mismatch", "The guest returned an invalid SSH host key.")
				return
			}
			result.HostKey = key
		} else if result.Available {
			accessProblem(w, 503, "guest_identity_mismatch", "The guest omitted its SSH host key.")
			return
		}
		result.HostID = access.HostID
		write(w, http.StatusOK, result)
	})
	mux.HandleFunc("POST /v1/machines/{id}/ssh/clients", func(w http.ResponseWriter, r *http.Request) {
		access, ok := accessMachine(service, w, r, true)
		if !ok {
			return
		}
		m, driver := access.Machine, access.Driver
		var request guestproto.SSHClientRequest
		if err := decode(w, r, &request); err != nil {
			failure(w, err)
			return
		}
		if !accessBoot(w, r, m, driver, request.BootID) {
			return
		}
		var result guestproto.SSHClient
		if !guestJSON(w, r, m, driver, "POST", "/v1/ssh/clients", request, &result) {
			return
		}
		key, err := sshkey.Normalize(request.PublicKey)
		if err != nil || result.BootID != request.BootID || result.ClientID != request.ClientID || result.PublicKey != key {
			accessProblem(w, 503, "guest_identity_mismatch", "The SSH registration response does not match this request.")
			return
		}
		write(w, http.StatusOK, result)
	})
	mux.HandleFunc("GET /v1/machines/{id}/ssh/attach", func(w http.ResponseWriter, r *http.Request) {
		access, ok := accessMachine(service, w, r, true)
		if !ok {
			return
		}
		m, driver := access.Machine, access.Driver
		if !strings.EqualFold(r.Header.Get("Upgrade"), sshstream.Protocol) {
			accessProblem(w, 400, "invalid_request", "An AXV SSH stream upgrade is required.")
			return
		}
		boot := r.URL.Query().Get("bootId")
		if !accessBoot(w, r, m, driver, boot) {
			return
		}
		token, err := driver.GuestToken(m)
		if err != nil {
			failure(w, err)
			return
		}
		transport := compute.GuestTransport(m, driver)
		defer transport.CloseIdleConnections()
		proxy := &httputil.ReverseProxy{Transport: transport, Rewrite: func(p *httputil.ProxyRequest) {
			p.Out.URL.Scheme, p.Out.URL.Host, p.Out.Host = "http", "guest", "guest"
			p.Out.URL.Path, p.Out.URL.RawPath = "/v1/ssh/attach", ""
			p.Out.URL.RawQuery = url.Values{"bootId": []string{boot}}.Encode()
			p.Out.Header.Set("Authorization", "Bearer "+token)
			p.Out.Header.Del("Cookie")
		}, ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			accessProblem(w, 503, "ssh_unavailable", "The guest SSH connection failed. Its target was not replaced.")
		}}
		proxy.ServeHTTP(w, r)
	})
	mux.HandleFunc("GET /v1/machines/{id}/network", func(w http.ResponseWriter, r *http.Request) {
		access, ok := accessMachine(service, w, r, false)
		if !ok {
			return
		}
		m, driver := access.Machine, access.Driver
		var result guestproto.NetworkInfo
		if !guestJSON(w, r, m, driver, "GET", "/v1/network", nil, &result) {
			return
		}
		if result.Version != guestproto.Version || result.MachineID != m.ID || result.BootID == "" || result.ObservedAt.IsZero() || len(result.Addresses) > 256 {
			accessProblem(w, 503, "guest_identity_mismatch", "The guest network protocol or machine identity does not match.")
			return
		}
		for i := range result.Addresses {
			address := &result.Addresses[i]
			ip, err := netip.ParseAddr(address.Address)
			if err != nil || address.PrefixLength < 0 || address.PrefixLength > ip.BitLen() || address.Interface == "" ||
				(address.Family != "ipv4" && address.Family != "ipv6") || (address.Family == "ipv4") != ip.Is4() ||
				!ip.IsGlobalUnicast() || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
				accessProblem(w, 503, "guest_identity_mismatch", "The guest returned an invalid network address.")
				return
			}
			address.Reachability = guestproto.Reachability{From: "deployment-host", State: "unknown", Reason: "not_verified"}
			if observer, ok := driver.(compute.NetworkReachabilityObserver); ok {
				address.Reachability = observer.GuestReachability(m, ip)
			}
		}
		result.HostID, result.Provider = access.HostID, m.Spec.Provider
		write(w, http.StatusOK, result)
	})
}

func accessProblem(w http.ResponseWriter, status int, code, message string) {
	httpx.WriteError(w, status, code, message)
}

func accessMachine(service *control.Service, w http.ResponseWriter, r *http.Request, requireHost bool) (control.GuestAccess, bool) {
	capability := "ssh"
	if strings.Contains(r.URL.Path, "/network") {
		capability = "network"
	}
	access, err := service.BoundGuestAccess(r.Context(), r.PathValue("id"), capability, r.Header.Get(httpaccess.HostIDHeader), requireHost)
	if err != nil {
		failure(w, err)
		return control.GuestAccess{}, false
	}
	return access, true
}

func accessBoot(w http.ResponseWriter, r *http.Request, m compute.Machine, driver compute.Driver, boot string) bool {
	if boot == "" {
		accessProblem(w, 400, "invalid_request", "The original VM bootId is required.")
		return false
	}
	health, err := compute.Health(r.Context(), m, driver)
	if err != nil {
		accessProblem(w, 503, "guest_unavailable", "The guest identity could not be verified: "+err.Error())
		return false
	}
	if health.BootID != boot {
		accessProblem(w, 409, "boot_changed", "The VM boot changed; this SSH request was not redirected.")
		return false
	}
	return true
}

type guestStatusError struct {
	status  int
	code    string
	message string
}

func (e *guestStatusError) Error() string { return e.message }

func guestJSON(w http.ResponseWriter, r *http.Request, m compute.Machine, driver compute.Driver, method, path string, body, result any) bool {
	err := compute.DoGuestJSON(r.Context(), m, driver, compute.GuestJSONOptions{
		Method:         method,
		Path:           path,
		Timeout:        15 * time.Second,
		MaxBytes:       64 << 10,
		TransportError: "The guest access service is unavailable.",
		ResponseError:  "The guest does not provide this access capability (HTTP %d).",
		DecodeError:    "The guest returned invalid access metadata.",
		MapError: func(status int, problem compute.Error) error {
			return &guestStatusError{status: status, code: problem.Code, message: problem.Message}
		},
	}, body, result)
	if err != nil {
		var statusErr *guestStatusError
		if errors.As(err, &statusErr) {
			accessProblem(w, statusErr.status, statusErr.code, statusErr.message)
		} else {
			failure(w, err)
		}
		return false
	}
	return true
}
