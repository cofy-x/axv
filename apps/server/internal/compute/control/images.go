package control

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/cofy-x/axv/apps/server/internal/artifactcache"
	"github.com/cofy-x/axv/apps/server/internal/compute"
	"github.com/cofy-x/axv/apps/server/internal/compute/artifacts"
	controlstore "github.com/cofy-x/axv/apps/server/internal/compute/control/internal/store"
	"github.com/cofy-x/axv/apps/server/internal/platform/atomicfile"
	"github.com/cofy-x/axv/apps/server/internal/platform/diskspace"
	"github.com/cofy-x/axv/apps/server/internal/platform/filedigest"
	"github.com/cofy-x/axv/apps/server/internal/platform/owneddir"
)

func (s *Service) CreateImage(ctx context.Context, req compute.ImageRequest, upload string) (result compute.ImageResult, err error) {
	if err = compute.ValidateImageRequest(req, upload != ""); err != nil {
		return
	}
	if s.drivers["lima"] == nil {
		return result, compute.Problem("unsupported", "Image management requires the Lima provider.")
	}
	hash := controlstore.ImageRequestHash(req, upload != "")
	var expectedBytes int64
	if req.GuestVersion != "" {
		op, exists, replayErr := controlstore.Replay(ctx, s.store.DB(), req.RequestID, hash)
		if replayErr != nil {
			return result, replayErr
		}
		if exists {
			record, recordErr := s.store.Image(ctx, op.ResourceID)
			return compute.ImageResult{Image: record.Info(), Operation: op.Operation}, recordErr
		}
		publishedGuests := s.publishedGuests
		if publishedGuests == nil {
			publishedGuests = artifacts.PublishedLimaReleases
		}
		releases, resolveErr := publishedGuests(ctx, runtime.GOARCH, req.GuestVersion)
		if resolveErr != nil {
			return result, compute.Problem("unavailable", "%s", resolveErr.Error())
		}
		release, resolveErr := artifacts.SelectGuestRelease(releases, req.GuestVersion)
		if resolveErr != nil {
			return result, compute.Problem("invalid_request", "%s", resolveErr.Error())
		}
		if err := release.Validate("lima", runtime.GOARCH); err != nil {
			return result, compute.Problem("invalid_request", "Guest release metadata is invalid: %s", err.Error())
		}
		disk, mirrorErr := artifacts.MirrorArtifact(release.Artifact, os.Getenv("AXV_ARTIFACT_MIRRORS"))
		if mirrorErr != nil {
			return result, compute.Problem("invalid_request", "%s", mirrorErr.Error())
		}
		req.Name, req.Arch, req.URL, req.SHA256, req.Guest = release.Bundle.Name, runtime.GOARCH, disk.URL, disk.SHA256, release.Bundle.Guest
		expectedBytes = disk.Bytes
	}
	return s.store.CreateImage(ctx, s.config.Capacity, s.config.DataDir, req, upload, hash, expectedBytes)
}

func (s *Service) performImage(ctx context.Context, op operationRecord) (compute.Observation, error) {
	record, err := s.store.Image(ctx, op.ResourceID)
	if err != nil {
		return compute.Observation{}, err
	}
	dir := filepath.Join(s.config.DataDir, "images", record.Image.ID)
	owner := s.store.HostID + ":" + record.Image.ID
	if op.Action == "delete-image" {
		if record.Managed {
			if err = owneddir.Check(dir, owner); err == nil {
				err = os.RemoveAll(dir)
			} else if os.IsNotExist(err) {
				err = nil
			}
			if err != nil {
				return compute.Observation{}, err
			}
		}
		if record.UploadPath != "" {
			if err = s.RemoveUpload(record.UploadPath); err != nil {
				return compute.Observation{}, err
			}
		}
		return compute.Observation{}, nil
	}
	if op.Action != "import-image" {
		return compute.Observation{}, compute.Problem("invalid_request", "Unknown image operation.")
	}
	var change controlstore.ImageChange
	if err = json.Unmarshal(op.Payload, &change); err != nil {
		return compute.Observation{}, err
	}
	if err = owneddir.Ensure(dir, owner); err != nil {
		return compute.Observation{}, err
	}
	if err = s.phase(ctx, op, "preparing-image"); err != nil {
		return compute.Observation{}, err
	}
	if _, err = os.Stat(record.Image.Rootfs); os.IsNotExist(err) {
		if err = diskspace.Require(dir, record.ReservedGiB<<30); err != nil {
			return compute.Observation{}, err
		}
		temporary := filepath.Join(dir, "download.partial")
		if change.Upload != "" {
			if err = s.validUpload(change.Upload); err != nil {
				return compute.Observation{}, err
			}
			if _, err = os.Stat(temporary); os.IsNotExist(err) {
				if err = atomicfile.Commit(change.Upload, temporary); err != nil {
					return compute.Observation{}, err
				}
			} else if err != nil {
				return compute.Observation{}, err
			}
		} else {
			if err = s.phase(ctx, op, "downloading-image"); err != nil {
				return compute.Observation{}, err
			}
			if change.Bytes > 0 {
				err = copyOfficialImage(ctx, record.Image, change, temporary)
			} else {
				err = downloadImage(ctx, change.URL, temporary)
			}
			if err != nil {
				return compute.Observation{}, err
			}
		}
		if err = atomicfile.Commit(temporary, record.Image.Rootfs); err != nil {
			return compute.Observation{}, err
		}
	} else if err != nil {
		return compute.Observation{}, err
	}
	if err = s.phase(ctx, op, "verifying-image"); err != nil {
		return compute.Observation{}, err
	}
	file, err := os.Open(record.Image.Rootfs)
	if err != nil {
		return compute.Observation{}, err
	}
	defer file.Close()
	checksum, err := filedigest.Sum(ctx, file)
	if err != nil {
		return compute.Observation{}, err
	}
	if checksum != strings.ToLower(record.Image.RootfsSHA256) {
		return compute.Observation{}, compute.Problem("invalid_request", "Image SHA-256 does not match. Remove the failed import before retrying with a verified source.")
	}
	minimum, err := compute.InspectImage(file)
	if err != nil {
		return compute.Observation{}, compute.Problem("invalid_request", "%v", err)
	}
	if minimum > s.config.Capacity.DiskGiB {
		return compute.Observation{}, compute.Problem("capacity_exceeded", "The image's virtual root disk exceeds host disk capacity.")
	}
	record.Image.MinRootGiB = minimum
	info, err := file.Stat()
	if err != nil {
		return compute.Observation{}, err
	}
	record.SizeBytes = info.Size()
	record.ReservedGiB = (record.SizeBytes + (1 << 30) - 1) >> 30
	record.UploadPath = ""
	return compute.Observation{Image: &record}, nil
}

func copyOfficialImage(ctx context.Context, image compute.Image, change controlstore.ImageChange, destination string) error {
	home, err := artifactcache.Home()
	if err != nil {
		return err
	}
	cache, err := artifactcache.New(home)
	if err != nil {
		return err
	}
	disk := artifactcache.Artifact{ID: image.ID, Name: image.Name, URL: change.URL, SHA256: image.RootfsSHA256, Bytes: change.Bytes, MaxBytes: change.Bytes}
	_, err = cache.CopyTo(ctx, artifactcache.DownloadClient(), disk, destination, destination+".part", "", nil)
	return err
}

func downloadImage(ctx context.Context, source, destination string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source, nil)
	if err != nil {
		return compute.Problem("invalid_request", "Invalid image URL.")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, CheckRedirect: func(req *http.Request, previous []*http.Request) error {
		if req.URL.Scheme != "https" || req.URL.User != nil || len(previous) > 5 {
			return fmt.Errorf("unsupported image redirect")
		}
		return nil
	}}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("image download could not reach its HTTPS source; check the URL, proxy and connection")
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("image source returned HTTP %d", response.StatusCode)
	}
	if response.ContentLength > compute.MaxImageBytes {
		return compute.Problem("invalid_request", "Image download exceeds the 8 GiB limit.")
	}
	f, err := os.OpenFile(destination, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	n, err := io.Copy(f, io.LimitReader(response.Body, compute.MaxImageBytes+1))
	if err != nil {
		return fmt.Errorf("image download was interrupted")
	}
	if n > compute.MaxImageBytes {
		return compute.Problem("invalid_request", "Image download exceeds the 8 GiB limit.")
	}
	return f.Sync()
}

func (s *Service) NewUpload() (*os.File, error) {
	dir := filepath.Join(s.config.DataDir, "image-uploads")
	if err := owneddir.Ensure(dir, s.store.HostID+":image-uploads"); err != nil {
		return nil, err
	}
	if err := diskspace.Require(dir, 0); err != nil {
		return nil, err
	}
	return os.CreateTemp(dir, "upload-*.blob")
}

func (s *Service) validUpload(path string) error {
	dir := filepath.Join(s.config.DataDir, "image-uploads")
	if filepath.Dir(path) != dir || !strings.HasPrefix(filepath.Base(path), "upload-") {
		return fmt.Errorf("image upload is outside its owned staging directory")
	}
	return owneddir.Check(dir, s.store.HostID+":image-uploads")
}

func (s *Service) RemoveUpload(path string) error {
	if err := s.validUpload(path); err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}
