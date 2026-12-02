package toolcache

import (
	"crypto/sha256"
	"debug/elf"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// minimalELF64 constructs a minimal valid 64-bit little-endian ELF executable header.
func minimalELF64(machine elf.Machine, dynamic bool) []byte {
	hdrSize := 64
	phdrSize := 56
	phnum := 1
	if dynamic {
		phnum = 2
	}
	buf := make([]byte, hdrSize+phnum*phdrSize)
	copy(buf[0:4], []byte{0x7f, 'E', 'L', 'F'})
	buf[4] = byte(elf.ELFCLASS64)
	buf[5] = byte(elf.ELFDATA2LSB)
	buf[6] = byte(elf.EV_CURRENT)
	binary.LittleEndian.PutUint16(buf[16:18], uint16(elf.ET_DYN))
	binary.LittleEndian.PutUint16(buf[18:20], uint16(machine))
	binary.LittleEndian.PutUint32(buf[20:24], uint32(elf.EV_CURRENT))
	binary.LittleEndian.PutUint64(buf[32:40], uint64(hdrSize))
	binary.LittleEndian.PutUint16(buf[52:54], uint16(hdrSize))
	binary.LittleEndian.PutUint16(buf[54:56], uint16(phdrSize))
	binary.LittleEndian.PutUint16(buf[56:58], uint16(phnum))
	// PT_LOAD
	binary.LittleEndian.PutUint32(buf[hdrSize:hdrSize+4], uint32(elf.PT_LOAD))
	if dynamic {
		off := hdrSize + phdrSize
		binary.LittleEndian.PutUint32(buf[off:off+4], uint32(elf.PT_INTERP))
	}
	return buf
}

func TestVerifyStaticELF(t *testing.T) {
	dir := t.TempDir()
	staticAMD64 := filepath.Join(dir, "codex-amd64")
	if err := os.WriteFile(staticAMD64, minimalELF64(elf.EM_X86_64, false), 0755); err != nil {
		t.Fatal(err)
	}
	dynamicAMD64 := filepath.Join(dir, "codex-dyn")
	if err := os.WriteFile(dynamicAMD64, minimalELF64(elf.EM_X86_64, true), 0755); err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(dir, "codex-sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho hi\n"), 0755); err != nil {
		t.Fatal(err)
	}

	if err := VerifyStaticELF(staticAMD64, "amd64"); err != nil {
		t.Fatalf("expected valid static amd64 ELF, got %v", err)
	}
	if err := VerifyStaticELF(staticAMD64, "arm64"); err == nil {
		t.Fatalf("expected arch mismatch error for arm64")
	}
	if err := VerifyStaticELF(dynamicAMD64, "amd64"); err == nil {
		t.Fatalf("expected dynamic PT_INTERP rejection")
	}
	if err := VerifyStaticELF(script, "amd64"); err == nil {
		t.Fatalf("expected shell script rejection")
	}
}

func TestStoreResolvesExistingCache(t *testing.T) {
	// A different architecture keeps the host's installed Codex out of this test.
	arch, machine := "arm64", elf.EM_AARCH64
	if runtime.GOARCH == "arm64" {
		arch, machine = "amd64", elf.EM_X86_64
	}
	root := t.TempDir()
	store := New(root)
	if _, err := store.Resolve(t.Context(), arch); err == nil || err.Error() != "no cached host Codex binary is available" {
		t.Fatalf("empty cache: got %v", err)
	}

	dir := filepath.Join(root, arch)
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	binary := minimalELF64(machine, false)
	path := filepath.Join(dir, "codex")
	if err := os.WriteFile(path, binary, 0755); err != nil {
		t.Fatal(err)
	}
	digest := fmt.Sprintf("%x", sha256.Sum256(binary))
	manifest := fmt.Sprintf(`{"arch":%q,"path":"/previous/cache/codex","sha256":%q,"size":%d,"version":"codex-cli 1.0","source":"github"}`, arch, digest, len(binary))
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(manifest), 0644); err != nil {
		t.Fatal(err)
	}
	want := Artifact{Arch: arch, Path: path, SHA256: digest, Size: int64(len(binary)), Version: "codex-cli 1.0", Source: "github"}
	if got, ok := store.Info(t.Context(), arch); !ok || got != want {
		t.Fatalf("existing cache: got %+v, available=%t; want %+v", got, ok, want)
	}
	if err := os.WriteFile(path, make([]byte, len(binary)), 0755); err != nil {
		t.Fatal(err)
	}
	if _, ok := store.Info(t.Context(), arch); ok {
		t.Fatal("accepted a cached binary with an invalid ELF header")
	}
}

func TestStoreReusesExplicitHostBinary(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("requires a Linux host")
	}
	machine := elf.EM_X86_64
	if runtime.GOARCH == "arm64" {
		machine = elf.EM_AARCH64
	}
	hostBin := filepath.Join(t.TempDir(), "host-codex")
	binary := minimalELF64(machine, false)
	if err := os.WriteFile(hostBin, binary, 0755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("AXV_VM_CODEX_BINARY", hostBin)
	store := New(t.TempDir())
	got, err := store.Resolve(t.Context(), runtime.GOARCH)
	if err != nil {
		t.Fatal(err)
	}
	if got.Source != "host_binary" || got.SHA256 != fmt.Sprintf("%x", sha256.Sum256(binary)) {
		t.Fatalf("unexpected host binary: %+v", got)
	}
}
