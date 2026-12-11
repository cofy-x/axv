package vmcmd

import (
	"bytes"
	"testing"

	"github.com/cofy-x/axv/apps/server/internal/compute"
)

func TestSelectImage(t *testing.T) {
	info := compute.Info{
		HostArch: "arm64",
		Providers: []compute.Capability{
			{Provider: "lima", Available: true},
			{Provider: "firecracker", Available: false},
		},
		Defaults: compute.CreationDefaults{
			Spec: compute.Spec{ImageID: "img-official"},
		},
		Images: []compute.ImageInfo{
			{ID: "img-official", Provider: "lima", Arch: "arm64", Status: "ready", GuestVersion: "0.1.0-guest.1"},
			{ID: "img-ubuntu", Provider: "lima", Arch: "arm64", Status: "ready"},
			{ID: "img-amd64", Provider: "lima", Arch: "amd64", Status: "ready"},
		},
	}

	got, err := selectImage(info, "img-ubuntu")
	if err != nil || got.ID != "img-ubuntu" {
		t.Fatalf("explicit selectImage = %+v, err=%v", got, err)
	}
	got, err = selectImage(info, "")
	if err != nil || got.ID != "img-official" {
		t.Fatalf("default official selectImage = %+v, err=%v", got, err)
	}
	if _, err := selectImage(info, "img-amd64"); err == nil {
		t.Fatal("incompatible arch image must fail")
	}
	if _, err := selectImage(compute.Info{HostArch: "arm64"}, ""); err == nil {
		t.Fatal("missing images must fail")
	}
}

func TestNewVMValidationErrors(t *testing.T) {
	cases := [][]string{
		{"create", "dev", "--timeout", "0s"},
		{"create", "dev", "--ttl", "10m"},
		{"create", "bad name!"},
	}
	for _, args := range cases {
		cmd := NewVM()
		cmd.SetOut(&bytes.Buffer{})
		cmd.SetErr(&bytes.Buffer{})
		cmd.SetArgs(args)
		if err := cmd.Execute(); err == nil {
			t.Fatalf("expected error for args %v", args)
		}
	}
}
