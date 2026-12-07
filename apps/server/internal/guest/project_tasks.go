package guest

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"

	"github.com/cofy-x/axv/apps/server/internal/guest/image"
	"github.com/cofy-x/axv/apps/server/internal/guest/internal/projectfs"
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
	return h.service.files.Open(scope, inspect)
}
func (h taskHostAdapter) VerifyProjectFiles(scope protocol.ProjectFileScope, original fs.FileInfo) error {
	return h.service.files.Verify(scope, original)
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

func (s *service) projectTaskRequest(w http.ResponseWriter, r *http.Request, action string) {
	if s.tasks == nil {
		reason := "Project tasks require a compatible image, durable guest state and delegated cgroup v2 controllers."
		if s.taskError != nil {
			reason = s.taskError.Error()
		}
		projectfs.WriteFailure(w, projectfs.Problem(501, "unsupported", reason))
		return
	}
	var result any
	var err error
	switch action {
	case "submit":
		var in protocol.TaskSubmit
		if err = projectfs.DecodeJSON(w, r, &in, 256<<10, false); err == nil {
			result, err = s.tasks.Submit(in)
		}
	case "inspect":
		var in protocol.TaskIdentity
		if err = projectfs.DecodeFile(w, r, &in, false); err == nil {
			result, err = s.tasks.Inspect(in)
		}
	case "cancel":
		var in protocol.TaskIdentity
		if err = projectfs.DecodeFile(w, r, &in, false); err == nil {
			result, err = s.tasks.Cancel(in)
		}
	case "logs":
		var in protocol.TaskLogRequest
		if err = projectfs.DecodeFile(w, r, &in, false); err == nil {
			result, err = s.tasks.Logs(in)
		}
	}
	if err != nil {
		projectfs.WriteFailure(w, err)
		return
	}
	respond(w, 200, result)
}
