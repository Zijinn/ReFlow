package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTaskImportRejectsUnauthorizedAndMaintenanceRequests(t *testing.T) {
	for _, blocked := range []string{"unauthorized", "maintenance"} {
		t.Run(blocked, func(t *testing.T) {
			server := newTestServer(t)
			events, unsubscribe := server.events.Subscribe()
			defer unsubscribe()
			status := http.StatusUnauthorized
			if blocked == "unauthorized" {
				server.ConfigureSecurity(true, nil, nil)
			} else {
				status = http.StatusServiceUnavailable
				if err := server.jobs.EnterMaintenance(context.Background(), ""); err != nil {
					t.Fatal(err)
				}
				defer func() {
					if server.jobs.InMaintenance() {
						server.jobs.ExitMaintenance()
					}
				}()
			}
			request := httptest.NewRequest(http.MethodPost, "/api/v1/tasks/import", strings.NewReader(taskImportRequestFixture))
			request.RemoteAddr = "192.0.2.1:4321"
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if response.Code != status {
				t.Fatalf("blocked request=%d want=%d body=%s", response.Code, status, response.Body.String())
			}
			if blocked == "maintenance" && (problemCode(t, response) != "restore_in_progress" || response.Header().Get("Retry-After") != "5") {
				t.Fatal("missing maintenance retry contract")
			}
			for _, table := range []string{"task_threads", "task_imports"} {
				var count int
				if err := server.db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
					t.Fatalf("blocked request wrote %s: count=%d err=%v", table, count, err)
				}
			}
			select {
			case event := <-events:
				t.Fatalf("blocked request emitted event: %+v", event)
			default:
			}
			if blocked == "unauthorized" {
				server.ConfigureSecurity(false, nil, nil)
			} else {
				server.jobs.ExitMaintenance()
			}
			response = httptest.NewRecorder()
			server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/tasks/import", strings.NewReader(taskImportRequestFixture)))
			if response.Code != http.StatusCreated {
				t.Fatalf("retry after unblock=%d body=%s", response.Code, response.Body.String())
			}
		})
	}
}
