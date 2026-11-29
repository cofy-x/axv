package toolcache

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"debug/elf"
	"encoding/binary"
	"net/http"
	"net/http/httptest"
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

func makeTarGz(t *testing.T, name string, data []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	if err := tw.WriteHeader(&tar.Header{
		Name: name,
		Mode: 0755,
		Size: int64(len(data)),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := tw.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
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

func TestStoreDownloadsCachesAndReusesHostBinary(t *testing.T) {
	arm64Binary := minimalELF64(elf.EM_AARCH64, false)
	archive := makeTarGz(t, "codex-aarch64-unknown-linux-musl", arm64Binary)

	hits := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.URL.Path != "/codex-aarch64-unknown-linux-musl.tar.gz" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write(archive)
	}))
	defer server.Close()

	t.Setenv("AXV_VM_CODEX_RELEASE_URL", server.URL)
	t.Setenv("AXV_VM_CODEX_BINARY", "")
	t.Setenv("CODEX_REAL", "")

	store := New(filepath.Join(t.TempDir(), "codex-tools"))
	if _, ok := store.Info(context.Background(), "arm64"); ok {
		t.Fatalf("expected empty cache before download")
	}

	art, err := store.Resolve(context.Background(), "arm64", true)
	if err != nil {
		t.Fatalf("Resolve(download): %v", err)
	}
	if art.Source != "github" || art.Arch != "arm64" || art.Size != int64(len(arm64Binary)) || hits != 1 {
		t.Fatalf("unexpected downloaded artifact: %+v (hits=%d)", art, hits)
	}

	// Second resolve uses local cache without hitting upstream again.
	cached, err := store.Resolve(context.Background(), "arm64", true)
	if err != nil {
		t.Fatalf("Resolve(cached): %v", err)
	}
	if cached.SHA256 != art.SHA256 || hits != 1 {
		t.Fatalf("expected cache hit without re-download, hits=%d", hits)
	}

	// On Linux, explicit host static binary is reused directly.
	if runtime.GOOS == "linux" {
		machine := elf.EM_X86_64
		if runtime.GOARCH == "arm64" {
			machine = elf.EM_AARCH64
		}
		hostBin := filepath.Join(t.TempDir(), "host-codex")
		if err := os.WriteFile(hostBin, minimalELF64(machine, false), 0755); err != nil {
			t.Fatal(err)
		}
		t.Setenv("AXV_VM_CODEX_BINARY", hostBin)
		reused, err := store.Resolve(context.Background(), runtime.GOARCH, false)
		if err != nil {
			t.Fatalf("Resolve(host binary): %v", err)
		}
		if reused.Source != "host_binary" || reused.SHA256 == "" {
			t.Fatalf("expected host_binary reuse, got %+v", reused)
		}
	}
}
