package publish

import (
	"context"
	"encoding/hex"
	"errors"
	"net"
	"strconv"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/cloudflare/access"
	"github.com/cofy-x/axv/apps/server/internal/cloudflare/policy"
	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func allocatedHostname(name, generation, domain string) (string, error) {
	if !policy.ValidPublicationName(name) || len(generation) != 32 || strings.ToLower(generation) != generation {
		return "", errors.New("invalid publication name or generation")
	}
	if _, err := hex.DecodeString(generation); err != nil {
		return "", errors.New("invalid publication generation")
	}
	if err := policy.ValidateAllocationDomain(domain); err != nil {
		return "", err
	}
	hostname := name + "-" + generation + "." + domain
	if !policy.ValidOrigin("https://" + hostname) {
		return "", errors.New("generated publication hostname exceeds DNS limits")
	}
	return hostname, nil
}

func projected(item record) Publication {
	value := item.Publication
	value.URL = ""
	if value.State == "published" {
		value.URL = "https://" + value.Hostname
	}
	return value
}

func (m *Manager) projectedLocked(item record) Publication {
	view := projected(item)
	if view.State == "published" {
		entry := m.live[view.Hostname]
		if m.closed || entry == nil || entry.closed || entry.ctx.Err() != nil {
			view.State = "unavailable"
			view.Phase = "origin-closed"
			view.Error = "The original publishing origin is closed. Explicitly retry the retained publication to check its original target."
			view.URL = ""
		}
	}
	if m.withdrawn[item.Publication.ID] && !item.Remove {
		view.State = "unavailable"
		view.Phase = "withdrawn"
		view.Error = "Access was withdrawn in this AXV process. Save the original removal before cloud cleanup."
		view.URL = ""
	}
	if message := m.runtimeErrors[item.Publication.ID]; message != "" {
		view.State = "error"
		view.Phase = "persistence"
		view.Error = message
		view.URL = ""
	}
	return view
}

func validateRegistration(input Registration) error {
	if compute.ValidateRequestID(input.RequestID) != nil || input.InstanceID == "" || input.Port < 1024 || input.Port > 65535 || !policy.ValidPublicationName(input.Name) || policy.ValidateAllocationDomain(input.Domain) != nil || input.Visibility != "owner" && input.Visibility != "public" {
		return problem(400, "invalid_publication_request", "Provide an original request identity, a lowercase name of 1 to 24 letters, digits or internal hyphens without the reserved xn-- prefix, visibility and a guest TCP port from 1024 to 65535.")
	}
	b := input.Binding
	for _, value := range []string{b.HostID, b.ProjectID, b.VolumeID, b.MachineID, b.BootID, b.InstanceID} {
		if value == "" || len(value) > 128 || strings.ContainsAny(value, "\r\n\x00") {
			return problem(400, "invalid_publication_request", "A complete bounded original project binding is required.")
		}
	}
	if b.ProjectRevision < 1 || b.VolumeRevision < 1 {
		return problem(400, "invalid_publication_request", "Positive original project and volume revisions are required.")
	}
	return nil
}

func validateManagement(s Settings) error {
	host, port, err := net.SplitHostPort(s.Listen)
	ip := net.ParseIP(host)
	n, portErr := strconv.Atoi(port)
	if s.APIToken == "" || s.AccountID == "" || s.ZoneID == "" || s.TunnelID == "" || policy.ValidateAllocationDomain(s.Domain) != nil || policy.ValidateIsolation(s.DesktopOrigin, s.Domain) != nil || err != nil || ip == nil || !ip.IsLoopback() || portErr != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
		return problem(409, "publication_not_configured", "Complete Cloudflare management settings on the AXV computer before publishing.")
	}
	return nil
}

func validateSettings(s Settings, input Registration) error {
	if input.Domain != s.Domain {
		return problem(409, "publication_configuration_changed", "The reviewed publishing domain changed. Refresh Setup and review the original request before publishing.")
	}
	if err := validateManagement(s); err != nil {
		return err
	}
	if input.Visibility == "owner" {
		v, e := access.New(context.Background(), access.Options{Issuer: s.Issuer, Audience: s.Audience, OwnerSubject: s.OwnerSubject})
		if e != nil {
			return problem(409, "publication_access_not_configured", "Owner publishing requires the Access issuer, publishing application audience and explicit owner subject.")
		}
		v.Close()
	}
	return nil
}
