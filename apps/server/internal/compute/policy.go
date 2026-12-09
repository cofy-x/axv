package compute

import (
	"encoding/binary"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"runtime"
	"strings"

	guestimage "github.com/cofy-x/axv/apps/server/internal/guest/image"
)

var machineID = regexp.MustCompile(`^vm-[0-9a-f]{32}$`)

// IsMachineID distinguishes immutable machine references from human names.
func IsMachineID(value string) bool { return machineID.MatchString(value) }

// NormalizeMachineName preserves case and Unicode while removing surrounding space.
func NormalizeMachineName(value string) string { return strings.TrimSpace(value) }

// ValidateMachineName validates a normalized human label, never an immutable ID.
func ValidateMachineName(name string) error {
	if err := ValidateResourceName(name); err != nil {
		return err
	}
	if IsMachineID(name) {
		return Problem("invalid_request", "VM names cannot use the reserved machine ID format vm- followed by 32 lowercase hexadecimal characters.")
	}
	return nil
}

// ValidateSpec checks allocation and workload policy without assuming the
// caller's architecture is the deployment host's architecture.
func ValidateSpec(s Spec, capacity Capacity, imageMinimum int64) error {
	if err := ValidateMachineName(s.Name); err != nil {
		return err
	}
	if s.Kind != "development" && s.Kind != "task" {
		return Problem("invalid_request", "Machine kind must be development or task.")
	}
	if s.Resources.CPUs < 1 || s.Resources.CPUs > capacity.CPUs || s.Resources.MemoryMiB < 128 || s.Resources.MemoryMiB > capacity.MemoryMiB || s.Resources.DiskGiB < 2 || s.Resources.DiskGiB > capacity.DiskGiB || s.ProjectGiB < 1 || s.ProjectGiB > capacity.DiskGiB {
		return Problem("invalid_request", "Machine resources must fit the configured host capacity; root disk >=2 GiB and project disk >=1 GiB.")
	}
	if s.Kind == "task" && (s.TTLSeconds < 60 || s.TTLSeconds > 30*24*3600) {
		return Problem("invalid_request", "Task machines require an explicit TTL between one minute and 30 days.")
	}
	if s.Kind == "development" && s.TTLSeconds != 0 {
		return Problem("invalid_request", "Development machines do not expire automatically.")
	}
	if s.Kind == "development" && !s.RetainVolume {
		return Problem("invalid_request", "Development project volumes must be retained.")
	}
	if s.Resources.DiskGiB < imageMinimum {
		return Problem("invalid_request", "This image requires a root disk of at least %d GiB.", imageMinimum)
	}
	return nil
}

// ValidateResourceName checks a normalized machine, image, or volume label.
func ValidateResourceName(name string) error {
	if strings.TrimSpace(name) != name || len(name) < 1 || len(name) > 80 || strings.ContainsAny(name, "\r\n\x00") {
		return Problem("invalid_request", "Use a name of 1–80 bytes without control characters.")
	}
	return nil
}

// ValidateRequestID checks a durable command replay key.
func ValidateRequestID(id string) error {
	if len(id) < 8 || len(id) > 128 || strings.ContainsAny(id, "\x00\r\n") {
		return Problem("invalid_request", "requestId must contain 8–128 bytes.")
	}
	return nil
}

// IsPublicIPv4 matches the guest image's public-resolver requirement and rejects
// multicast destinations blocked by provider isolation. Go's IsGlobalUnicast
// alone also accepts shared, documentation and other special-purpose networks.
func IsPublicIPv4(address netip.Addr) bool {
	if !address.Is4() || !address.IsGlobalUnicast() {
		return false
	}
	// These globally reachable anycast addresses are the exceptions within the
	// IANA IPv4 protocol-assignment block, also recognized by Python ipaddress.
	for _, exception := range publicIPv4Exceptions {
		if address == exception {
			return true
		}
	}
	for _, prefix := range nonPublicIPv4 {
		if prefix.Contains(address) {
			return false
		}
	}
	return true
}

// NonPublicIPv4Prefixes returns independent policy data for provider firewalls.
func NonPublicIPv4Prefixes() []netip.Prefix {
	return append([]netip.Prefix(nil), nonPublicIPv4[:]...)
}

// PublicIPv4Exceptions returns globally reachable addresses inside denied blocks.
func PublicIPv4Exceptions() []netip.Addr {
	return append([]netip.Addr(nil), publicIPv4Exceptions[:]...)
}

var publicIPv4Exceptions = [...]netip.Addr{
	netip.AddrFrom4([4]byte{192, 0, 0, 9}),
	netip.AddrFrom4([4]byte{192, 0, 0, 10}),
}

var nonPublicIPv4 = [...]netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
}

const MaxImageBytes = guestimage.MaxRootfsBytes

// InspectImage rejects backing-file references before Lima can open an imported
// image. Architecture remains an explicit catalog property, verified at boot.
func InspectImage(file *os.File) (minimumGiB int64, err error) {
	info, err := file.Stat()
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, fmt.Errorf("image must be a regular file")
	}
	header := make([]byte, 1024)
	if _, err = file.ReadAt(header, 0); err != nil {
		return 0, fmt.Errorf("image header is incomplete")
	}
	var virtualSize uint64
	if string(header[:4]) == "QFI\xfb" {
		version := binary.BigEndian.Uint32(header[4:8])
		if version != 2 && version != 3 {
			return 0, fmt.Errorf("unsupported qcow2 version")
		}
		if binary.BigEndian.Uint64(header[8:16]) != 0 || binary.BigEndian.Uint32(header[16:20]) != 0 {
			return 0, fmt.Errorf("qcow2 backing-file references are not accepted")
		}
		if version == 3 && binary.BigEndian.Uint64(header[72:80])&(1<<2) != 0 {
			return 0, fmt.Errorf("qcow2 external data files are not accepted")
		}
		virtualSize = binary.BigEndian.Uint64(header[24:32])
	} else {
		if header[510] != 0x55 || header[511] != 0xaa {
			return 0, fmt.Errorf("select a bootable Linux raw or qcow2 cloud image")
		}
		virtualSize = uint64(info.Size())
	}
	if virtualSize < 1<<20 || virtualSize > 1<<60 {
		return 0, fmt.Errorf("invalid image virtual size")
	}
	return int64((virtualSize + (1 << 30) - 1) >> 30), nil
}

func ValidateImageRequest(req ImageRequest, upload bool) error {
	if err := ValidateRequestID(req.RequestID); err != nil {
		return err
	}
	if req.GuestVersion != "" {
		if _, ok := guestimage.ParseReleaseVersion(req.GuestVersion); !ok {
			return Problem("invalid_request", "Select a published Guest version.")
		}
		if upload || req.Name != "" || req.Arch != "" || req.URL != "" || req.SHA256 != "" || req.Guest != nil {
			return Problem("invalid_request", "A Guest release install accepts its version and requestId.")
		}
		return nil
	}
	if err := ValidateResourceName(req.Name); err != nil {
		return err
	}
	if req.Arch != runtime.GOARCH {
		return Problem("unsupported", "Choose an image for this Mac's native %s architecture.", runtime.GOARCH)
	}
	if !digest(req.SHA256) {
		return Problem("invalid_request", "Supply the image's complete SHA-256 checksum.")
	}
	if upload {
		if req.URL != "" {
			return Problem("invalid_request", "Choose a file upload or an HTTPS URL.")
		}
	} else {
		parsed, err := url.Parse(req.URL)
		if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
			return Problem("invalid_request", "Use an HTTPS image URL without embedded credentials.")
		}
	}
	return nil
}
