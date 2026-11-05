package httpapi

import (
	"errors"
	"net/http"

	"github.com/Zijinn/ReFlow/internal/domain"
	"github.com/Zijinn/ReFlow/internal/storage"
)

// Pointer fields distinguish required values (including done:false and empty
// steps) from missing or null fields before any storage writes are attempted.
type taskImportRequest struct {
	ImportID    *string                   `json:"import_id"`
	Outline     *taskImportOutlineRequest `json:"outline"`
	MapMarkdown *string                   `json:"map_markdown"`
}

type taskImportOutlineRequest struct {
	Thread *string                  `json:"thread"`
	Layers []taskImportLayerRequest `json:"layers"`
}

type taskImportLayerRequest struct {
	Title *string                 `json:"title"`
	Tasks []taskImportTaskRequest `json:"tasks"`
}

type taskImportTaskRequest struct {
	Title *string                 `json:"title"`
	Steps []taskImportStepRequest `json:"steps"`
}

type taskImportStepRequest struct {
	Name *string `json:"name"`
	Done *bool   `json:"done"`
}

func (request *taskImportRequest) input() (storage.TaskImportInput, error) {
	invalid := errors.New("import_id, outline, map_markdown and every outline field are required and must not be null")
	if request == nil || request.ImportID == nil || request.Outline == nil || request.MapMarkdown == nil || request.Outline.Thread == nil || request.Outline.Layers == nil {
		return storage.TaskImportInput{}, invalid
	}
	input := storage.TaskImportInput{ImportID: *request.ImportID, MapMarkdown: *request.MapMarkdown,
		Outline: storage.TaskImportOutline{Thread: *request.Outline.Thread, Layers: make([]storage.TaskImportLayer, 0, len(request.Outline.Layers))}}
	for _, layer := range request.Outline.Layers {
		if layer.Title == nil || layer.Tasks == nil {
			return storage.TaskImportInput{}, invalid
		}
		convertedLayer := storage.TaskImportLayer{Title: *layer.Title, Tasks: make([]storage.TaskImportTask, 0, len(layer.Tasks))}
		for _, task := range layer.Tasks {
			if task.Title == nil || task.Steps == nil {
				return storage.TaskImportInput{}, invalid
			}
			convertedTask := storage.TaskImportTask{Title: *task.Title, Steps: make([]storage.TaskImportStep, 0, len(task.Steps))}
			for _, step := range task.Steps {
				if step.Name == nil || step.Done == nil {
					return storage.TaskImportInput{}, invalid
				}
				convertedTask.Steps = append(convertedTask.Steps, storage.TaskImportStep{Name: *step.Name, Done: *step.Done})
			}
			convertedLayer.Tasks = append(convertedLayer.Tasks, convertedTask)
		}
		input.Outline.Layers = append(input.Outline.Layers, convertedLayer)
	}
	return input, nil
}

func (s *Server) importTasks(w http.ResponseWriter, r *http.Request) {
	var request *taskImportRequest
	if err := decodeJSON(w, r, &request); err != nil {
		writeJSONDecodeError(w, r, err, "invalid_task_import", "Invalid task import")
		return
	}
	input, err := request.input()
	if err != nil {
		writeProblem(w, r, http.StatusBadRequest, "invalid_task_import", "Invalid task import", err.Error())
		return
	}
	thread, created, err := storage.ImportTasks(r.Context(), s.db, domain.DefaultProfileID, input)
	if errors.Is(err, storage.ErrTaskImportConflict) {
		writeProblem(w, r, http.StatusConflict, "import_id_conflict", "Import ID already used",
			"This import ID committed a different payload. Use a new ID for a different outline or source.")
		return
	}
	if err != nil {
		s.storageError(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		s.publishTasksUpdated(thread.ID, nil)
		status = http.StatusCreated
	}
	writeJSON(w, status, thread)
}
