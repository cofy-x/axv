package guest

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/internal/tasks"
	"github.com/cofy-x/axv/apps/server/internal/guest/protocol"
)

type taskHostAdapter struct {
	service *service
}

func (h taskHostAdapter) Context() context.Context { return h.service.ctx }
func (h taskHostAdapter) MachineID() string        { return h.service.config.MachineID }
func (h taskHostAdapter) BootID() string           { return h.service.bootID }
func (h taskHostAdapter) InstanceID() string       { return h.service.instanceID }
func (h taskHostAdapter) HasCapability(name string) bool {
	return image.Has(h.service.capabilities, name)
}
func (h taskHostAdapter) OpenProjectFiles(scope protocol.ProjectFileScope, inspect bool) (*os.Root, fs.FileInfo, string, error) {
	return h.service.openProjectFiles(scope, inspect)
}
func (h taskHostAdapter) VerifyProjectFiles(scope protocol.ProjectFileScope, original fs.FileInfo) error {
	return h.service.verifyProjectFiles(scope, original)
}

func (s *service) taskHost() tasks.Host { return taskHostAdapter{service: s} }

func (s *service) initializeTasks() {
	groups, err := tasks.SystemGroups()
	if err == nil {
		s.tasks, err = tasks.Open(s.taskHost(), "/var/lib/axv/tasks", groups, 0)
		if err != nil {
			if closer, ok := groups.(io.Closer); ok {
				closer.Close()
			}
		}
	}
	s.taskError = err
}

func (s *service) taskAvailabilityError() error {
	if s.tasks == nil {
		if s.taskError != nil {
			return s.taskError
		}
		return errors.New("durable guest task state and delegated cgroup v2 are unavailable")
	}
	return s.tasks.HealthError()
}
