package vmtest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/cofy-x/axv/apps/server/internal/compute"
	computeclient "github.com/cofy-x/axv/apps/server/internal/compute/client"
	"github.com/cofy-x/axv/apps/server/internal/githubreview/internal/reviewmodel"
	"github.com/cofy-x/axv/apps/server/internal/platform/jsonunicode"
)

const (
	ReviewVMRegistryLimit = 64 << 10
	ReviewVMRegistryCount = 100
)

type ReviewVMInspector interface {
	Machine(context.Context, string) (compute.Machine, error)
	ProjectBinding(context.Context, string) (computeclient.ProjectBindingResult, error)
}

func CheckReadiness(ctx context.Context, runner VMTestRunner) reviewmodel.ReviewVMReadiness {
	vm, ok := runner.(ComputeVMTests)
	if !ok || !vm.ComparisonReady() {
		return reviewmodel.ReviewVMReadiness{Status: "unconfigured", Message: "Configure a dedicated review VM and project on this workstation."}
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	client, err := vm.Gateway.ConnectHost(ctx, vm.HostID)
	if err != nil {
		return reviewmodel.ReviewVMReadiness{Status: "host_unavailable", Message: "Connect AXV to the Compute host registered for this repository."}
	}
	defer client.Close()
	return vm.InspectReadiness(ctx, client)
}

func (v ComputeVMTests) InspectReadiness(ctx context.Context, client ReviewVMInspector) reviewmodel.ReviewVMReadiness {
	machine, err := client.Machine(ctx, v.MachineID)
	if err != nil || machine.ID != v.MachineID || machine.HostID != v.HostID {
		return reviewmodel.ReviewVMReadiness{Status: "machine_unavailable", Message: "Check that the registered review VM exists on the selected Compute host."}
	}
	if machine.Status != "running" || !machine.Ready {
		return reviewmodel.ReviewVMReadiness{Status: "guest_unready", Message: "Start the registered review VM and wait for its guest to become ready."}
	}
	if !slices.Contains(machine.GuestCapabilities, "project-tasks") {
		return reviewmodel.ReviewVMReadiness{Status: "tasks_unsupported", Message: "Use an AXV guest image with working VM Project Tasks."}
	}
	if machine.Spec.Resources.MemoryMiB < ReviewTaskLimits.MemoryMiB || machine.Spec.Resources.CPUs < ReviewTaskLimits.CPUs {
		return reviewmodel.ReviewVMReadiness{Status: "limits_unavailable", Message: fmt.Sprintf("Allocate at least %d CPU and %d MiB to the review VM, plus memory for its guest.", ReviewTaskLimits.CPUs, ReviewTaskLimits.MemoryMiB)}
	}
	if _, err := v.ReadProjectBinding(ctx, client); err != nil {
		return reviewmodel.ReviewVMReadiness{Status: "project_unavailable", Message: "Check that the registered review project is accessible on this exact VM."}
	}
	return reviewmodel.ReviewVMReadiness{Status: "reachable", Message: "The review VM and project are reachable. The test will check its commit and dependencies when it runs."}
}

func (v ComputeVMTests) ReadProjectBinding(ctx context.Context, client ReviewVMInspector) (compute.ProjectBinding, error) {
	project, err := client.ProjectBinding(ctx, v.ProjectID)
	if err != nil {
		return compute.ProjectBinding{}, err
	}
	b := project.Binding
	if !reviewmodel.CompleteComparisonBinding(&b) || b.HostID != v.HostID || b.MachineID != v.MachineID || b.ProjectID != v.ProjectID ||
		b.ProjectRevision < 1 || b.VolumeRevision < 1 || b.VolumeID == "" {
		return compute.ProjectBinding{}, reviewmodel.ErrComparisonVM
	}
	return b, nil
}

// LoadReviewVMConfig reads a local operator-owned repository-to-VM registry.
// It does not read anything from the checkout or change the default binding.
func LoadReviewVMConfig(filename string) (map[string]reviewmodel.ReviewVMTarget, error) {
	if filename == "" {
		return nil, nil
	}
	info, err := os.Stat(filename)
	if err != nil {
		return nil, fmt.Errorf("read AXV_REVIEW_VM_CONFIG: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() > ReviewVMRegistryLimit {
		return nil, errors.New("AXV_REVIEW_VM_CONFIG must be a regular file of at most 64 KiB")
	}
	file, err := os.Open(filename)
	if err != nil {
		return nil, fmt.Errorf("open AXV_REVIEW_VM_CONFIG: %w", err)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, ReviewVMRegistryLimit+1))
	if err != nil {
		return nil, fmt.Errorf("read AXV_REVIEW_VM_CONFIG: %w", err)
	}
	if len(data) > ReviewVMRegistryLimit || !jsonunicode.Valid(data) {
		return nil, errors.New("AXV_REVIEW_VM_CONFIG requires valid UTF-8 JSON of at most 64 KiB")
	}
	targets, err := ParseReviewVMConfig(data)
	if err != nil {
		return nil, fmt.Errorf("invalid AXV_REVIEW_VM_CONFIG: %w", err)
	}
	return targets, nil
}

func ParseReviewVMConfig(data []byte) (map[string]reviewmodel.ReviewVMTarget, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return nil, errors.New("expected an object keyed by owner/repository")
	}
	targets := make(map[string]reviewmodel.ReviewVMTarget)
	for d.More() {
		token, err := d.Token()
		repository, ok := token.(string)
		if err != nil || !ok || !reviewmodel.ValidRepository(repository) {
			return nil, errors.New("each review VM key must be an exact owner/repository")
		}
		key := strings.ToLower(repository)
		if _, exists := targets[key]; exists || len(targets) == ReviewVMRegistryCount {
			return nil, errors.New("expected at most 100 case-insensitively unique review VM repository keys")
		}
		var target reviewmodel.ReviewVMTarget
		if err := d.Decode(&target); err != nil || !target.Valid() {
			return nil, fmt.Errorf("repository %s requires a name and full hostId, machineId and projectId", repository)
		}
		targets[key] = target
	}
	if end, err := d.Token(); err != nil || end != json.Delim('}') {
		return nil, errors.New("expected the end of the repository object")
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, errors.New("expected only one repository object")
	}
	return targets, nil
}

func (v ComputeVMTests) ForRepositoryWithSettings(repository string, saved map[string]reviewmodel.ReviewVMTarget) (ComputeVMTests, reviewmodel.ReviewVMEnvironment) {
	key := strings.ToLower(repository)
	if target, exists := v.RepositoryTargets[key]; exists {
		v.RepositoryTargets = nil
		v.HostID, v.MachineID, v.ProjectID = target.HostID, target.MachineID, target.ProjectID
		return v, reviewmodel.ReviewVMEnvironment{
			Name:       target.Name,
			Configured: v.ComparisonReady(),
			Source:     "env",
			HostID:     target.HostID,
			MachineID:  target.MachineID,
			ProjectID:  target.ProjectID,
		}
	}
	if target, exists := saved[key]; exists {
		v.RepositoryTargets = nil
		v.HostID, v.MachineID, v.ProjectID = target.HostID, target.MachineID, target.ProjectID
		return v, reviewmodel.ReviewVMEnvironment{
			Name:       target.Name,
			Configured: v.ComparisonReady(),
			Source:     "settings",
			HostID:     target.HostID,
			MachineID:  target.MachineID,
			ProjectID:  target.ProjectID,
		}
	}
	v.RepositoryTargets = nil
	configured := v.ComparisonReady()
	env := reviewmodel.ReviewVMEnvironment{Name: reviewmodel.DefaultReviewVMName, Configured: configured, Source: "default"}
	if configured {
		env.HostID, env.MachineID, env.ProjectID = v.HostID, v.MachineID, v.ProjectID
	}
	return v, env
}

func Configured(vm VMTestRunner) bool {
	if v, ok := vm.(interface{ ComparisonReady() bool }); ok {
		return v.ComparisonReady()
	}
	return vm != nil
}

func RepositoryEnvironments(runner VMTestRunner, repositories []string, saved map[string]reviewmodel.ReviewVMTarget) map[string]reviewmodel.ReviewVMEnvironment {
	vm, ok := runner.(ComputeVMTests)
	if !ok || (len(repositories) == 0 && len(vm.RepositoryTargets) == 0 && len(saved) == 0) {
		return nil
	}
	result := make(map[string]reviewmodel.ReviewVMEnvironment, len(repositories)+len(vm.RepositoryTargets)+len(saved))
	watched := make(map[string]bool, len(repositories))
	for _, repository := range repositories {
		_, env := vm.ForRepositoryWithSettings(repository, saved)
		result[repository] = env
		watched[strings.ToLower(repository)] = true
	}
	for repository := range vm.RepositoryTargets {
		if !watched[repository] {
			_, env := vm.ForRepositoryWithSettings(repository, saved)
			result[repository] = env
			watched[repository] = true
		}
	}
	for repository := range saved {
		if !watched[repository] {
			_, env := vm.ForRepositoryWithSettings(repository, saved)
			result[repository] = env
		}
	}
	return result
}
